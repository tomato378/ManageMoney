import {
  deleteTransaction,
  importTransactions,
  saveAccount,
  saveTransaction,
  seedData,
  type AppData,
} from '@/data/state';
import { DEFAULT_CATEGORIES } from '@/lib/defaults';
import type { Account, TransactionInput } from '@/types';
import { advanceGroups, advanceSummary, allocateReimbursement, exactAdvanceRun, openAdvances } from '../advance';
import { summarizeTransactions } from '../calc';
import {
  detectColumns,
  groupReimbursement,
  matchStatement,
  parseCsv,
  readStatement,
  recordFixes,
  rowMemo,
  storeRule,
  suggestTransaction,
} from '../csvImport';
import { buildTasks } from '../tasks';

const acc = (id: string, name: string, type: Account['type'], balance = 0): Account => ({
  id,
  name,
  type,
  balance,
  sortOrder: 0,
  archived: false,
});
const sbi = acc('sbi', 'SBI新生銀行', 'bank', 100000);
const pp = acc('pp', 'PayPay', 'other', 0);
const ctx = { accounts: [sbi, pp], categories: DEFAULT_CATEGORIES };

const read = (text: string, account: Account) => {
  const rows = parseCsv(text);
  return readStatement(rows, detectColumns(rows), account.type);
};

function breakfasts(): AppData {
  let data = saveAccount(saveAccount(seedData(), sbi), pp);
  const csv = [
    '"取引日","摘要","出金金額","入金金額","残高","メモ"',
    '"2026/12/11","ｷﾞﾝｻﾞｽｴﾋﾛ TCUﾖｺﾊﾏ","500","","98400",""',
    '"2026/12/10","銀座スエヒロ　ＴＣＵ横浜キャンパス","400","","98900",""',
    '"2026/12/09","GINZA SUEHIRO TCU","600","","99300",""',
    '"2026/12/08","銀座スエヒロ TCU横浜キャンパス","100","","99900",""',
  ].join('\n');
  const rows = read(csv, sbi);
  const inputs = rows.map((r) => suggestTransaction(r, sbi, ctx));
  return importTransactions(data, 'sbi', inputs, { balance: null }, 1);
}

describe('大学朝食（銀座スエヒロ TCU横浜キャンパス）', () => {
  it('明細の書き方が違っても「大学朝食」・食費・立替にする', () => {
    for (const text of ['銀座スエヒロ TCU横浜キャンパス', 'ｷﾞﾝｻﾞｽｴﾋﾛ TCUﾖｺﾊﾏ', 'GINZA SUEHIRO', 'QP/ｷﾞﾝｻﾞ ｽｴﾋﾛ']) {
      expect(storeRule(text)?.memo).toBe('大学朝食');
      expect(rowMemo({ description: text, counterparty: undefined })).toBe('大学朝食');
    }
    expect(storeRule('すき家')).toBeNull();
    const data = breakfasts();
    const list = data.transactions;
    expect(list).toHaveLength(4);
    for (const t of list) {
      expect(t).toMatchObject({ kind: 'expense', memo: '大学朝食', categoryId: 'food' });
      expect(t.advance).toEqual({ people: [], settled: false, ownAmount: null });
    }
  });

  it('やること：大学朝食の立替は 1 つにまとめて出す', () => {
    const tasks = buildTasks(breakfasts(), '2026-12-11').filter((t) => t.kind === 'advance');
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe('立替の回収待ち：大学朝食 4 件 ¥1,600');
  });

  it('PayPay でまとめて受け取った額と合計が同じなら、自動で回収につなぎ精算済みにする', () => {
    let data = breakfasts();
    const csv = [
      '取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号',
      '2026/12/12 21:00:00,-,"1,500",-,-,-,JP,受け取った金額,たろう,PayPay残高,-,-,101',
      '2026/12/12 22:00:00,-,999,-,-,-,JP,受け取った金額,じろう,PayPay残高,-,-,102',
    ].join('\n');
    const rows = read(csv, pp);
    const used = new Set<string>();
    const inputs = rows.map((r) => {
      const s = suggestTransaction(r, pp, ctx);
      return groupReimbursement(r, s, data.transactions, used) ?? s;
    });
    // 12/9〜12/11（600+400+500）が ¥1,500。¥999 はどれとも合わない
    expect(inputs[0].reimbursement?.split?.map((s) => s.amount)).toEqual([600, 400, 500]);
    expect(inputs[0].memo).toBe('立替の回収：大学朝食 3 件（たろう）');
    expect(inputs[1].reimbursement).toBeFalsy();
    data = importTransactions(data, 'pp', inputs, { balance: null }, 2);
    const advances = data.transactions.filter((t) => t.memo === '大学朝食');
    const settled = advances.filter((t) => t.advance?.settled);
    expect(settled.map((t) => t.amount).sort()).toEqual([400, 500, 600]);
    expect(settled.every((t) => t.advance?.ownAmount === 0)).toBe(true);
    // 12/8 の ¥100 は回収待ちのまま
    expect(openAdvances(data.transactions).map((t) => t.amount)).toEqual([100]);
    for (const t of settled) expect(advanceSummary(t, data.transactions).reimbursed).toBe(t.amount);
    // 家計簿：回収した 3 件は自分の分 0 円、回収は収入に入れない（999 円の収入だけ）
    const sum = summarizeTransactions(data.transactions);
    expect(sum.expense).toBe(100);
    expect(sum.income).toBe(999);
    expect(data.accounts.find((a) => a.id === 'pp')?.balance).toBe(2499);
  });

  it('あとで記入から：古い順に受け取った額まで割り当て、足りない分は回収待ちのまま', () => {
    let data = breakfasts();
    const groups = advanceGroups(data.transactions, '2026-12-12');
    expect(groups.map((g) => [g.memo, g.advances.length])).toEqual([['大学朝食', 4]]);
    const split = allocateReimbursement(groups[0].advances, 1000, data.transactions);
    expect(split.map((s) => s.amount)).toEqual([100, 600, 300]);
    const income: TransactionInput = {
      kind: 'income',
      amount: 1000,
      categoryId: null,
      accountId: 'pp',
      toAccountId: null,
      date: '2026-12-12',
      memo: '立替の回収：大学朝食',
      reimbursement: { advanceId: split[0].advanceId, person: null, split },
    };
    data = saveTransaction(data, null, income, 5);
    const byAmount = (n: number) => data.transactions.find((t) => t.memo === '大学朝食' && t.amount === n)!;
    expect(byAmount(100).advance?.settled).toBe(true);
    expect(byAmount(600).advance?.settled).toBe(true);
    expect(byAmount(400).advance?.settled).toBe(false);
    expect(advanceSummary(byAmount(400), data.transactions).reimbursed).toBe(300);
    // 次の回収は、残りの ¥100 から
    expect(exactAdvanceRun(data.transactions, '大学朝食', '2026-12-19', 600)).toBeNull();
    const next = allocateReimbursement(openAdvances(data.transactions), 600, data.transactions);
    expect(next.map((s) => s.amount)).toEqual([100, 500]);
    // 回収の記録を消すと、つながりが外れて自分の分は全額に戻る
    const record = data.transactions.find((t) => t.kind === 'income')!;
    data = deleteTransaction(data, record);
    expect(advanceSummary(byAmount(600), data.transactions).reimbursed).toBe(0);
    expect(byAmount(600).advance?.ownAmount).toBe(600);
  });

  it('前に取り込んだ・手で入れたスエヒロの記録は、大学朝食の立替にそろえる案', () => {
    let data = saveAccount(seedData(), sbi);
    data = saveTransaction(data, null, {
      kind: 'expense',
      amount: 500,
      categoryId: 'unknown',
      accountId: 'sbi',
      toAccountId: null,
      date: '2026-12-11',
      memo: '銀座スエヒロ TCU横浜キャンパス',
    });
    data = saveTransaction(data, null, {
      kind: 'expense',
      amount: 400,
      categoryId: 'food',
      accountId: 'sbi',
      toAccountId: null,
      date: '2026-12-10',
      memo: '大学朝食',
    });
    const rows = read(
      [
        '"取引日","摘要","出金金額","入金金額","残高","メモ"',
        '"2026/12/11","銀座スエヒロ TCU横浜キャンパス","500","","98400",""',
        '"2026/12/10","ｷﾞﾝｻﾞｽｴﾋﾛ","400","","98900",""',
      ].join('\n'),
      sbi,
    );
    const matched = matchStatement(rows, 'sbi', data.transactions);
    const fixes = recordFixes(rows, sbi, matched, data.transactions, ctx);
    expect(
      fixes.map((f) => [f.action, f.patch.memo ?? f.tx.memo, f.patch.categoryId ?? f.tx.categoryId, !!f.patch.advance]),
    ).toEqual([
      ['rule', '大学朝食', 'food', true],
      ['rule', '大学朝食', 'food', true],
    ]);
  });
});

describe('大学ランチ（セゾンカードの「トウキヨウトシダイガク ヨコハ」）', () => {
  const saison = acc('saison', 'セゾンカード', 'credit');
  const sctx = { accounts: [sbi, saison], categories: DEFAULT_CATEGORIES };
  const csv = [
    'カード名称,セゾンパール・アメリカン・エキスプレス・カード　デジタル',
    'お支払日,2026/12/04',
    '今回ご請求額,0000000940',
    '',
    '利用日,ご利用店名及び商品名,本人・家族区分,支払区分名称,締前入金区分,利用金額,備考',
    '2026/10/08,ﾄｳｷﾖｳﾄｼﾀﾞｲｶﾞｸ ﾖｺﾊ,,1回,,340,',
    '2026/10/13,ﾄｳｷﾖｳﾄｼﾀﾞｲｶﾞｸ ﾖｺﾊ,,1回,,340,',
    '2026/10/15,ﾄｳｷﾖｳﾄｼﾀﾞｲｶﾞｸ ﾖｺﾊ,,1回,,260,',
  ].join('\n');

  it('店の名前で当て、メモ「大学ランチ」・食費にする（立替にはしない）', () => {
    for (const text of ['トウキヨウトシダイガク ヨコハ', 'ﾄｳｷﾖｳﾄｼﾀﾞｲｶﾞｸ ﾖｺﾊ', 'トウキョウトシダイガク']) {
      expect(storeRule(text)).toMatchObject({ memo: '大学ランチ', categoryId: 'food', advance: false });
    }
    expect(storeRule('東京都市大学 横浜キャンパス カフ')).toBeNull();
    const rows = read(csv, saison);
    expect(rows).toHaveLength(3);
    const t = suggestTransaction(rows[0], saison, sctx);
    expect([t.kind, t.categoryId, t.memo, t.advance ?? null]).toEqual(['expense', 'food', '大学ランチ', null]);
    expect(rowMemo(rows[0], 'credit')).toBe('大学ランチ');
  });

  it('前に「あとで記入」で入った記録を、取り込み直すと「大学ランチ」・食費にそろえる', () => {
    let data = saveAccount(saveAccount(seedData(), sbi), saison);
    for (const [date, amount] of [
      ['2026-10-08', 340],
      ['2026-10-13', 340],
    ] as const) {
      data = saveTransaction(data, null, {
        kind: 'expense',
        amount,
        categoryId: 'unfilled',
        accountId: 'saison',
        toAccountId: null,
        date,
        memo: 'トウキヨウトシダイガク ヨコハ',
      });
    }
    const rows = read(csv, saison);
    const fixes = recordFixes(rows, saison, matchStatement(rows, 'saison', data.transactions), data.transactions, sctx);
    expect(fixes.map((f) => [f.action, f.patch.memo, f.patch.categoryId, f.patch.advance ?? null])).toEqual([
      ['rule', '大学ランチ', 'food', null],
      ['rule', '大学ランチ', 'food', null],
    ]);
  });
});

describe('ファミリーマート（セゾンカードの「ﾌｱﾐﾘｰﾏｰﾄ」）', () => {
  const saison = acc('saison', 'セゾンカード', 'credit');
  const sctx = { accounts: [sbi, saison], categories: DEFAULT_CATEGORIES };
  const csv = [
    'カード名称,セゾンパール・アメリカン・エキスプレス・カード　デジタル',
    'お支払日,2026/12/04',
    '今回ご請求額,0000000853',
    '',
    '利用日,ご利用店名及び商品名,本人・家族区分,支払区分名称,締前入金区分,利用金額,備考',
    '2026/10/13,ﾌｱﾐﾘｰﾏｰﾄ,,1回,,150,',
    '2026/10/20,ﾌｱﾐﾘｰﾏｰﾄ,,1回,,532,',
    '2026/11/05,ﾌｱﾐﾘｰﾏｰﾄﾂﾂﾞｷﾅｶｶﾞﾜ,,1回,,171,',
  ].join('\n');

  it('半角カナ・店舗名つき・英字でも当て、メモ「ファミリーマート」・食費にする', () => {
    for (const text of ['ﾌｱﾐﾘｰﾏｰﾄ', 'ﾌｱﾐﾘｰﾏｰﾄﾂﾂﾞｷﾅｶｶﾞﾜ', 'ファミリーマート', 'FamilyMart', 'ファミマ']) {
      expect(storeRule(text)).toMatchObject({ memo: 'ファミリーマート', categoryId: 'food', advance: false });
    }
    expect(storeRule('ファミリー食堂')).toBeNull();
    const rows = read(csv, saison);
    expect(rows).toHaveLength(3);
    const t = suggestTransaction(rows[2], saison, sctx);
    expect([t.kind, t.categoryId, t.memo]).toEqual(['expense', 'food', 'ファミリーマート']);
    expect(rowMemo(rows[2], 'credit')).toBe('ファミリーマート');
  });

  it('前に「あとで記入」で入った記録は食費にそろえる。手で書いたメモは変えない', () => {
    let data = saveAccount(saveAccount(seedData(), sbi), saison);
    const memos = ['フアミリーマート', 'ファミリーマート：アイスと飲み物とメロンパン', ''];
    ['2026-10-13', '2026-10-20', '2026-11-05'].forEach((date, i) => {
      data = saveTransaction(data, null, {
        kind: 'expense',
        amount: [150, 532, 171][i],
        categoryId: 'unfilled',
        accountId: 'saison',
        toAccountId: null,
        date,
        memo: memos[i],
      });
    });
    const rows = read(csv, saison);
    const fixes = recordFixes(rows, saison, matchStatement(rows, 'saison', data.transactions), data.transactions, sctx);
    const byAmount = (n: number) => fixes.find((f) => f.tx.amount === n)!;
    expect(fixes.every((f) => f.patch.categoryId === 'food')).toBe(true);
    // 明細の文字そのままのメモ・空のメモは「ファミリーマート」にそろう
    expect(byAmount(150).patch.memo).toBe('ファミリーマート');
    expect(byAmount(171).patch.memo).toBe('ファミリーマート');
    // 手で書いたメモは残す
    expect(byAmount(532).patch.memo).toBeUndefined();
  });
});

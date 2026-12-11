import { importTransactions, saveAccount, saveTransaction, seedData } from '@/data/state';
import { DEFAULT_CATEGORIES } from '@/lib/defaults';
import type { Account } from '@/types';
import { cardPaymentTotals, summarizeTransactions } from '../calc';
import {
  cardCompanyOf,
  checkCardPayment,
  detectColumns,
  matchStatement,
  missingCardAccounts,
  parseCsv,
  readStatement,
  recordFixes,
  statementTotal,
  suggestTransaction,
} from '../csvImport';

const acc = (id: string, name: string, type: Account['type'], balance = 0): Account => ({
  id,
  name,
  type,
  balance,
  sortOrder: 0,
  archived: false,
});
const sbi = acc('sbi', 'SBI新生銀行', 'bank', 100000);
const bankCsv = [
  '"取引日","摘要","出金金額","入金金額","残高","メモ"',
  '"2026/12/10","ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ","3200","","50000",""',
  '"2026/12/04","ｾｿﾞﾝ","28038","","53200",""',
  '"2026/12/01","ｾｿﾞﾝ投信","10000","","81238",""',
  '"2026/11/27","ｱﾌﾟﾗｽ","1500","","91238",""',
].join('\n');
const read = (text: string, account: Account) => {
  const rows = parseCsv(text);
  const mapping = detectColumns(rows);
  return { rows, mapping, statement: readStatement(rows, mapping, account.type) };
};

describe('クレジット支払い（銀行の明細のカードの引き落とし）', () => {
  it('カード会社の書き方を見分ける（セゾン投信は違う）', () => {
    expect(cardCompanyOf('ｾｿﾞﾝ')?.name).toBe('セゾンカード');
    expect(cardCompanyOf('ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ')?.name).toBe('楽天カード');
    expect(cardCompanyOf('ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ')?.name).toBe('三井住友カード');
    expect(cardCompanyOf('PAYPAYｶ-ﾄﾞ')?.name).toBe('PayPayカード');
    expect(cardCompanyOf('JCB')?.name).toBe('JCBカード');
    expect(cardCompanyOf('ｲｵﾝｸﾚｼﾞｯﾄ')?.name).toBe('イオンカード');
    expect(cardCompanyOf('ｴﾎﾟｽｶ-ﾄﾞ')?.name).toBe('エポスカード');
    expect(cardCompanyOf('ﾋﾞﾕ-ｶ-ﾄﾞ')?.name).toBe('ビューカード');
    expect(cardCompanyOf('ｾｿﾞﾝ投信')).toBeNull();
    expect(cardCompanyOf('ﾐﾅﾜ ﾄｳﾏ')).toBeNull();
  });

  it('カードの口座が無ければ作る案にして、資金移動（収支に入れない）にする', () => {
    const saison = acc('saison', 'セゾンカード', 'credit');
    const { statement } = read(bankCsv, sbi);
    const missing = missingCardAccounts(statement, sbi, [sbi, saison]);
    expect(missing.map((a) => [a.id, a.name, a.type])).toEqual([
      ['new-card:楽天カード', '楽天カード', 'credit'],
      ['new-card:アプラス', 'アプラス', 'credit'],
    ]);
    const ctx = { accounts: [sbi, saison, ...missing], categories: DEFAULT_CATEGORIES };
    const plans = statement.map((r) => {
      const t = suggestTransaction(r, sbi, ctx);
      return [t.kind, t.toAccountId];
    });
    expect(plans).toEqual([
      ['transfer', 'new-card:楽天カード'],
      ['transfer', 'saison'],
      ['expense', null],
      ['transfer', 'new-card:アプラス'],
    ]);
    // 取り込む：口座を作って、収支には入れず、その月のクレジット支払いとして残る
    const rakuten = { ...missing[0], id: 'rakuten' };
    let data = saveAccount(saveAccount(seedData(), sbi), saison);
    data = importTransactions(
      data,
      'sbi',
      statement.slice(0, 2).map((r) => {
        const t = suggestTransaction(r, sbi, ctx);
        return { ...t, toAccountId: t.toAccountId === missing[0].id ? 'rakuten' : t.toAccountId };
      }),
      { balance: null, newAccounts: [rakuten] },
    );
    expect(data.accounts.find((a) => a.id === 'rakuten')).toMatchObject({
      name: '楽天カード',
      type: 'credit',
      balance: 3200,
    });
    const summary = summarizeTransactions(data.transactions);
    expect(summary.expense).toBe(0);
    expect(cardPaymentTotals(data.transactions, data.accounts)).toEqual([
      { cardAccountId: 'saison', amount: 28038, count: 1 },
      { cardAccountId: 'rakuten', amount: 3200, count: 1 },
    ]);
  });

  it('カードの明細を取り込むとき、銀行からのクレジット支払いと照らし合わせる', () => {
    const saison = acc('saison', 'セゾンカード', 'credit');
    const accounts = [sbi, saison];
    const payment = {
      id: 'p1',
      kind: 'transfer' as const,
      amount: 1576,
      categoryId: null,
      accountId: 'sbi',
      toAccountId: 'saison',
      date: '2026-11-04',
      memo: 'セゾン',
      createdAt: 1,
    };
    const csv = [
      'カード名称,セゾンパール・アメリカン・エキスプレス・カード　デジタル',
      'お支払日,2026/11/04',
      '今回ご請求額,0000001576',
      '',
      '利用日,ご利用店名及び商品名,本人・家族区分,支払区分名称,締前入金区分,利用金額,備考',
      '2026/09/16,QP/ﾄﾞﾄ-ﾙｺ-ﾋ-,,1回,,570,',
      '2026/09/18,QP/ローソン,,1回,,406,',
      '2026/09/20,ﾌｧﾐﾘｰﾏｰﾄ,,1回,,600,',
    ].join('\n');
    const { rows, mapping, statement } = read(csv, saison);
    const total = statementTotal(rows, mapping);
    expect(checkCardPayment(statement, total, saison, [payment], accounts)).toMatchObject({
      total: 1576,
      matched: true,
      payment: { id: 'p1' },
    });
    // 額が違う
    const other = { ...payment, amount: 2000 };
    expect(checkCardPayment(statement, total, saison, [other], accounts)).toMatchObject({
      matched: false,
      payment: { id: 'p1' },
    });
    // まだ支払いが無い・明細の期間より前の支払いは見ない
    expect(checkCardPayment(statement, total, saison, [], accounts)).toMatchObject({ matched: false, payment: null });
    expect(
      checkCardPayment(statement, total, saison, [{ ...payment, date: '2026-08-04' }], accounts)?.payment,
    ).toBeNull();
  });

  it('前に支出として入ったカードの請求を、取り込み直すとクレジット支払いに直す', () => {
    const smbc = acc('smbc', '三井住友銀行', 'bank', 50000);
    const olive = acc('olive', 'Oliveクレジット', 'credit');
    const csv = [
      '"取引日","摘要","出金金額","入金金額","残高","メモ"',
      '"2026/12/10","ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ","12000","","50000",""',
      '"2026/12/05","ｾｿﾞﾝ投信","10000","","62000",""',
      '"2026/12/01","ｺﾝﾋﾞﾆ","500","","72000",""',
    ].join('\n');
    const { statement } = read(csv, smbc);
    const base = (data: ReturnType<typeof seedData>) =>
      statement.reduce(
        (d, r) =>
          saveTransaction(d, null, {
            kind: 'expense',
            amount: r.amount,
            categoryId: 'food',
            accountId: 'smbc',
            toAccountId: null,
            date: r.date,
            memo: r.description,
          }),
        data,
      );
    // Olive の口座があるとき：その口座へのクレジット支払いにする（投信・ふつうの支出は直さない）
    let data = base(saveAccount(saveAccount(seedData(), smbc), olive));
    const ctx = { accounts: [smbc, olive], categories: DEFAULT_CATEGORIES };
    const matched = matchStatement(statement, 'smbc', data.transactions);
    const fixes = recordFixes(statement, smbc, matched, data.transactions, ctx);
    expect(fixes.map((f) => [f.action, f.tx.memo, f.patch.kind, f.patch.toAccountId])).toEqual([
      ['card', 'ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ', 'transfer', 'olive'],
      ['memo', 'ｾｿﾞﾝ投信', undefined, undefined],
      ['memo', 'ｺﾝﾋﾞﾆ', undefined, undefined],
    ]);
    const smbcBefore = data.accounts.find((a) => a.id === 'smbc')!.balance;
    const expenseBefore = summarizeTransactions(data.transactions).expense;
    data = importTransactions(data, 'smbc', [], {
      balance: null,
      fixes: fixes.map((f) => ({ id: f.tx.id, patch: f.patch })),
    });
    const fixed = data.transactions.find((t) => t.id === fixes[0].tx.id)!;
    expect([fixed.kind, fixed.toAccountId, fixed.categoryId, fixed.memo]).toEqual([
      'transfer',
      'olive',
      null,
      fixes[0].patch.memo,
    ]);
    expect(fixes[0].patch.memo).not.toBe('ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ');
    expect(summarizeTransactions(data.transactions).expense).toBe(expenseBefore - 12000);
    expect(cardPaymentTotals(data.transactions, data.accounts)).toEqual([
      { cardAccountId: 'olive', amount: 12000, count: 1 },
    ]);
    // 銀行の残高は変わらず、カードの未払いが減る
    expect(data.accounts.find((a) => a.id === 'smbc')!.balance).toBe(smbcBefore);
    expect(data.accounts.find((a) => a.id === 'olive')!.balance).toBe(12000);
    // Olive の口座が無いとき：取り込み画面で作るカードの口座を指す
    const noCard = base(saveAccount(seedData(), smbc));
    const missing = missingCardAccounts(statement, smbc, [smbc]);
    const fixes2 = recordFixes(
      statement,
      smbc,
      matchStatement(statement, 'smbc', noCard.transactions),
      noCard.transactions,
      { accounts: [smbc, ...missing], categories: DEFAULT_CATEGORIES },
    );
    expect(fixes2.map((f) => [f.action, f.patch.toAccountId])).toEqual([
      ['card', 'new-card:三井住友カード'],
      ['memo', undefined],
      ['memo', undefined],
    ]);
  });
});

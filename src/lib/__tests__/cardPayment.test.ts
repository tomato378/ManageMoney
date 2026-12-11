import { importTransactions, saveAccount, seedData } from '@/data/state';
import { DEFAULT_CATEGORIES } from '@/lib/defaults';
import type { Account } from '@/types';
import { cardPaymentTotals, summarizeTransactions } from '../calc';
import {
  cardCompanyOf,
  checkCardPayment,
  detectColumns,
  missingCardAccounts,
  parseCsv,
  readStatement,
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
});

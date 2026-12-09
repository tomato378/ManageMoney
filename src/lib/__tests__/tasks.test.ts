import {
  confirmBalance,
  dismissTask,
  saveAccount,
  savePaymentMethod,
  saveTransaction,
  seedData,
  settleAdvance,
  type AppData,
} from '@/data/state';
import type { Account } from '@/types';
import { buildTasks, nextMonthlyCheck } from '../tasks';

const ids = (data: AppData, today = '2026-12-06') => buildTasks(data, today).map((t) => t.id);

const bank: Account = {
  id: 'bank',
  name: '三井住友銀行',
  type: 'bank',
  balance: 100000,
  sortOrder: 1,
  archived: false,
  balanceCheckedAt: '2026-12-06',
};
const card: Account = {
  id: 'card',
  name: '楽天カード',
  type: 'credit',
  balance: -5000,
  sortOrder: 2,
  archived: false,
  balanceCheckedAt: '2026-12-06',
  // 15日締め・翌月10日払い
  billing: {
    closingDay: 15,
    paymentDay: 10,
    paymentMonthOffset: 1,
    fromAccountId: 'bank',
    settledThrough: '2026-11-10',
  },
};

/** 銀行・カード・支払い方法がそろい、残高も今日確認したデータ */
function ready(): AppData {
  let data = seedData();
  data = confirmBalance(data, 'cash', 3000, '2026-12-06');
  data = saveAccount(data, bank);
  data = saveAccount(data, card);
  data = savePaymentMethod(data, {
    id: 'quic',
    name: 'QUICPay',
    kind: 'touch',
    brand: 'QUICPay',
    accountId: 'card',
    cardLast4: null,
    sortOrder: 1,
    archived: false,
  });
  return data;
}

describe('登録の警告', () => {
  it('初めて開いたとき：財布の残高・銀行・カード・支払い方法', () => {
    expect(ids(seedData())).toEqual(['balance:cash', 'setup:no-bank', 'setup:no-credit', 'setup:no-method']);
  });

  it('そろっていれば何も出ない', () => {
    expect(ids(ready())).toEqual([]);
  });

  it('「不要」にした警告は出ない', () => {
    const data = dismissTask(dismissTask(seedData(), 'setup:no-credit'), 'setup:no-credit');
    expect(data.settings.dismissedTaskIds).toEqual(['setup:no-credit']);
    expect(ids(data)).not.toContain('setup:no-credit');
  });

  it('支払い方法の引き落とし口座が未設定・削除済み', () => {
    let data = ready();
    data = savePaymentMethod(data, { ...data.paymentMethods[1], accountId: null });
    expect(ids(data)).toEqual(['setup:method-account:quic']);
    data = savePaymentMethod(data, { ...data.paymentMethods[1], accountId: 'gone' });
    expect(ids(data)).toEqual(['setup:method-account:quic']);
  });

  it('カードの引き落とし日が未設定、引き落とし口座が削除済み', () => {
    let data = saveAccount(ready(), { ...card, billing: null });
    expect(ids(data)).toEqual(['setup:billing:card']);
    data = saveAccount(ready(), { ...card, billing: { ...card.billing!, fromAccountId: 'gone' } });
    expect(ids(data)).toEqual(['setup:billing-from:card']);
  });
});

describe('残高の確認', () => {
  it('1 か月後の同じ日（無ければ月末）', () => {
    expect(nextMonthlyCheck('2026-12-06')).toBe('2027-01-06');
    expect(nextMonthlyCheck('2027-01-31')).toBe('2027-02-28');
  });

  it('前回の確認から 1 か月たったら出る', () => {
    const data = saveAccount(ready(), { ...card, billing: { ...card.billing!, paymentDay: 28 } });
    // 12/28 の引き落としの翌日より前
    expect(ids(data, '2026-12-28')).toEqual([]);
    // カードの引き落としとは関係なく（自動振替なし）
    const noBilling = dismissTask(saveAccount(ready(), { ...card, billing: null }), 'setup:billing:card');
    const tasks = buildTasks(saveAccount(noBilling, { ...bank, balanceCheckedAt: '2026-11-06' }), '2026-12-06');
    expect(tasks.map((t) => [t.id, t.detail])).toEqual([['balance:bank', '前回の確認（11/6）から 1 か月たちました']]);
    expect(ids(saveAccount(noBilling, { ...bank, balanceCheckedAt: '2026-11-07' }))).toEqual([]);
  });

  it('カードの支払日の翌日に、引き落とし口座とカードの確認が出る', () => {
    expect(ids(ready(), '2026-12-10')).toEqual([]);
    const tasks = buildTasks(ready(), '2026-12-11');
    expect(tasks.map((t) => t.id)).toEqual(['balance:bank', 'balance:card']);
    expect(tasks[0].detail).toBe('楽天カードの引き落とし（12/10）が終わりました');
    expect(tasks[1].title).toBe('楽天カードの未払い額（ご利用残高）を確認してください');
  });

  it('確認すると消える（取引は作らない）', () => {
    let data = ready();
    data = confirmBalance(data, 'bank', 95000, '2026-12-11');
    data = confirmBalance(data, 'card', -999, '2026-12-11');
    expect(ids(data, '2026-12-11')).toEqual([]);
    expect(data.accounts.find((a) => a.id === 'bank')).toMatchObject({
      balance: 95000,
      balanceCheckedAt: '2026-12-11',
    });
    expect(data.transactions).toEqual([]);
  });

  it('証券・暗号資産・アーカイブした口座は対象外', () => {
    let data = ready();
    data = saveAccount(data, { ...bank, id: 'sec', type: 'securities', balanceCheckedAt: null });
    data = saveAccount(data, { ...bank, id: 'btc', type: 'crypto', balanceCheckedAt: null });
    data = saveAccount(data, { ...bank, id: 'old', archived: true, balanceCheckedAt: null });
    expect(ids(data)).toEqual([]);
  });
});

describe('立替の回収待ち', () => {
  it('精算していない立替がやることに出て、精算すると消える', () => {
    let data = ready();
    data = saveTransaction(data, null, {
      kind: 'expense',
      amount: 10000,
      categoryId: 'food',
      accountId: 'bank',
      toAccountId: null,
      date: '2026-11-20',
      memo: '飲み会',
      advance: { people: [{ name: '田中', expected: 5000 }], settled: false, ownAmount: null },
    });
    const id = data.transactions[0].id;
    const tasks = buildTasks(data, '2026-12-06');
    expect(tasks).toEqual([
      expect.objectContaining({
        id: `advance:${id}`,
        kind: 'advance',
        title: '立替の回収待ち：11/20 飲み会 ¥10,000',
        detail: '田中から・回収済み ¥0・予定 ¥5,000',
        href: `/advance/${id}`,
      }),
    ]);
    expect(ids(settleAdvance(data, id, null))).toEqual([]);
  });
});

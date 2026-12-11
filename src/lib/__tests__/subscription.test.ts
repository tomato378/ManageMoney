import {
  deleteSubscription,
  importTransactions,
  saveAccount,
  savePaymentMethod,
  saveSubscription,
  saveTransaction,
  seedData,
  settleCardPayments,
  settleSubscriptions,
  subscribeFromTransaction,
  withSubscriptionStart,
  type AppData,
} from '@/data/state';
import { normalizeData } from '@/lib/backup';
import { detectColumns, findLinked, parseCsv, readStatement } from '@/lib/csvImport';
import { mergeAppData } from '@/lib/merge';
import type { Account, Subscription } from '@/types';
import {
  cycleLabel,
  dueDatesBetween,
  lastDueDateOnOrBefore,
  monthlyCost,
  nextDueDate,
  suggestSubscriptions,
} from '../subscription';

const monthly = (day: number) => ({ cycle: 'monthly' as const, day, month: null });

const card: Account = {
  id: 'card',
  name: '楽天カード',
  type: 'credit',
  balance: 0,
  sortOrder: 1,
  archived: false,
  billing: {
    closingDay: 31,
    paymentDay: 27,
    paymentMonthOffset: 1,
    fromAccountId: 'cash',
    settledThrough: '2026-11-27',
  },
};

function setup(sub: Partial<Subscription> = {}): AppData {
  let data = saveAccount(seedData(), card);
  data = savePaymentMethod(data, {
    id: 'rakuten',
    name: '楽天カード',
    kind: 'credit',
    brand: null,
    accountId: 'card',
    cardLast4: null,
    sortOrder: 1,
    archived: false,
  });
  return saveSubscription(data, {
    id: 'netflix',
    name: 'Netflix',
    amount: 1490,
    categoryId: 'hobby',
    paymentMethodId: 'rakuten',
    accountId: 'card',
    cycle: 'monthly',
    day: 15,
    month: null,
    settledThrough: '2026-11-15',
    active: true,
    sortOrder: 0,
    ...sub,
  });
}

const records = (data: AppData) => data.transactions.filter((t) => t.recurring);

describe('支払日', () => {
  it('毎月：31 日は月末、2 月も月末', () => {
    expect(dueDatesBetween(monthly(31), '2027-01-31', '2027-04-30')).toEqual([
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
  });

  it('毎年：その月だけ', () => {
    const yearly = { cycle: 'yearly' as const, day: 1, month: 4 };
    expect(dueDatesBetween(yearly, '2026-01-01', '2028-12-31')).toEqual(['2026-04-01', '2027-04-01', '2028-04-01']);
    expect(lastDueDateOnOrBefore(yearly, '2026-12-11')).toBe('2026-04-01');
    expect(cycleLabel(yearly)).toBe('毎年 4 月 1 日');
    expect(monthlyCost({ cycle: 'yearly', amount: 5900 })).toBe(492);
  });

  it('次の記録日：記録済みの日より後', () => {
    expect(nextDueDate({ ...monthly(15), settledThrough: '2026-11-15' }, '2026-12-11')).toBe('2026-12-15');
    expect(nextDueDate({ ...monthly(15), settledThrough: '2026-12-15' }, '2026-12-15')).toBe('2027-01-15');
    expect(nextDueDate({ ...monthly(15), settledThrough: '2026-11-15' }, '2026-12-15')).toBe('2026-12-15');
  });

  it('登録したときは過去の分をさかのぼらない。「この分も」は 1 回分だけ', () => {
    expect(withSubscriptionStart(monthly(5), '2026-12-11')).toBe('2026-12-05');
    expect(withSubscriptionStart(monthly(5), '2026-12-11', true)).toBe('2026-12-04');
    expect(withSubscriptionStart(monthly(20), '2026-12-11')).toBe('2026-11-20');
  });
});

describe('自動の記録', () => {
  it('支払日を過ぎたら支出を作る。何回呼んでも 1 回分だけ', () => {
    let data = setup();
    expect(settleSubscriptions(data, '2026-12-14').created).toEqual([]);
    const first = settleSubscriptions(data, '2026-12-15', 100);
    data = first.data;
    expect(first.created).toMatchObject([
      { name: 'Netflix', amount: 1490, date: '2026-12-15', paidWith: '楽天カード' },
    ]);
    expect(records(data)).toMatchObject([
      {
        kind: 'expense',
        amount: 1490,
        categoryId: 'hobby',
        accountId: 'card',
        paymentMethodId: 'rakuten',
        date: '2026-12-15',
        memo: 'Netflix',
        recurring: { subscriptionId: 'netflix', dueDate: '2026-12-15' },
      },
    ]);
    expect(data.subscriptions[0].settledThrough).toBe('2026-12-15');
    // カードの未払いに入る
    expect(data.accounts.find((a) => a.id === 'card')!.balance).toBe(-1490);
    expect(settleSubscriptions(data, '2026-12-20').data).toBe(data);
  });

  it('しばらく開かなかったら、その間の分をまとめて作る', () => {
    const { data, created } = settleSubscriptions(setup(), '2027-02-20');
    expect(created.map((c) => c.date)).toEqual(['2026-12-15', '2027-01-15', '2027-02-15']);
    expect(records(data)).toHaveLength(3);
  });

  it('止めたものは作らない', () => {
    expect(settleSubscriptions(setup({ active: false }), '2027-02-20').created).toEqual([]);
  });

  it('同じ支払日の記録がもうあれば作らない（settledThrough が戻っていても）', () => {
    let data = settleSubscriptions(setup(), '2026-12-15').data;
    data = { ...data, subscriptions: data.subscriptions.map((s) => ({ ...s, settledThrough: '2026-11-15' })) };
    expect(records(settleSubscriptions(data, '2026-12-15').data)).toHaveLength(1);
  });

  it('カード払いなら、その月の引き落とし額に入る', () => {
    let data = settleSubscriptions(setup(), '2026-12-31').data;
    const result = settleCardPayments(data, '2027-01-27');
    data = result.data;
    expect(result.created).toMatchObject([{ amount: 1490 }]);
  });

  it('消しても記録は残り、定期の印だけ外れる', () => {
    let data = settleSubscriptions(setup(), '2026-12-15').data;
    data = deleteSubscription(data, 'netflix');
    expect(data.subscriptions).toEqual([]);
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0].recurring).toBeNull();
  });
});

describe('今ある支出から登録', () => {
  it('その支出を最初の記録にして、同じ月の分は作らない', () => {
    let data = saveAccount(seedData(), card);
    data = saveTransaction(data, null, {
      kind: 'expense',
      amount: 980,
      categoryId: 'hobby',
      accountId: 'card',
      toAccountId: null,
      paymentMethodId: null,
      date: '2026-12-14',
      memo: 'Spotify',
    });
    const txId = data.transactions[0].id;
    const { id: _id, settledThrough: _s, ...sub } = setup().subscriptions[0];
    data = subscribeFromTransaction(data, txId, { ...sub, id: 'spotify', name: 'Spotify', amount: 980 }, '2026-12-14');
    expect(data.transactions[0].recurring).toEqual({ subscriptionId: 'spotify', dueDate: '2026-12-15' });
    expect(data.subscriptions[0].settledThrough).toBe('2026-12-15');
    const next = settleSubscriptions(data, '2027-01-15');
    expect(next.created.map((c) => c.date)).toEqual(['2027-01-15']);
  });

  it('古い支出から登録しても、記録の無い月はさかのぼらない', () => {
    let data = saveAccount(seedData(), card);
    data = saveTransaction(data, null, {
      kind: 'expense',
      amount: 1280,
      categoryId: 'hobby',
      accountId: 'card',
      toAccountId: null,
      paymentMethodId: null,
      date: '2026-10-15',
      memo: 'YouTube Premium',
    });
    const { id: _id, settledThrough: _s, ...sub } = setup().subscriptions[0];
    data = subscribeFromTransaction(data, data.transactions[0].id, { ...sub, id: 'yt' }, '2026-12-20');
    expect(data.subscriptions[0].settledThrough).toBe('2026-12-15');
    expect(settleSubscriptions(data, '2026-12-20').created).toEqual([]);
  });
});

describe('候補', () => {
  const tx = (id: string, date: string, memo: string, amount: number, extra = {}) => ({
    id,
    kind: 'expense' as const,
    amount,
    categoryId: 'hobby',
    accountId: 'card',
    toAccountId: null,
    paymentMethodId: null,
    date,
    memo,
    createdAt: 1,
    ...extra,
  });

  it('2 つの月に同じ内容・同じ金額があれば候補。1 か月だけ・同じ月に何回も・登録済みは出ない', () => {
    const list = suggestSubscriptions(
      [
        tx('a', '2026-10-15', 'YouTube Premium', 1280),
        tx('b', '2026-11-15', 'YouTube Premium', 1280),
        tx('c', '2026-11-03', 'セブンイレブン', 500),
        tx('d', '2026-11-20', 'セブンイレブン', 500),
        tx('e', '2026-12-03', 'セブンイレブン', 500),
        tx('f', '2026-12-01', '映画', 1900),
        tx('g', '2026-10-10', 'Netflix', 1490),
        tx('h', '2026-11-10', 'Netflix', 1490),
      ],
      [{ name: 'Netflix' }],
      '2026-12-11',
    );
    expect(list.map((s) => [s.name, s.amount, s.day, s.transactions[0].id])).toEqual([
      ['YouTube Premium', 1280, 15, 'b'],
    ]);
  });
});

describe('同期・バックアップ', () => {
  it('2 台で同じ日の分を作っても 1 件にする。記録済みの日は進んだ方', () => {
    const base = setup();
    const local = settleSubscriptions(base, '2026-12-15', 100).data;
    const remote = settleSubscriptions(base, '2026-12-15', 200).data;
    const merged = mergeAppData(base, local, remote);
    expect(records(merged)).toHaveLength(1);
    expect(merged.accounts.find((a) => a.id === 'card')!.balance).toBe(-1490);
    expect(merged.subscriptions[0].settledThrough).toBe('2026-12-15');
  });

  it('定期の支払いの無い古いデータも読める', () => {
    const { subscriptions: _s, ...old } = seedData();
    expect(normalizeData(old)?.subscriptions).toEqual([]);
  });
});

describe('明細の取り込み', () => {
  it('値上げした金額の行は、定期の記録に当てて金額を直す（二重にしない）', () => {
    let data = settleSubscriptions(setup(), '2026-12-15').data;
    const rows = parseCsv('利用日,利用店名・商品名,利用金額\n2026/12/16,NETFLIX.COM,1590');
    const statement = readStatement(rows, detectColumns(rows), 'credit');
    const link = findLinked(statement[0], card, data.transactions, data.accounts, new Set());
    expect(link).toMatchObject({ mode: 'recurring', tx: { memo: 'Netflix', amount: 1490 } });
    data = importTransactions(data, 'card', [], {
      balance: null,
      fixes: [{ id: link!.tx.id, patch: { amount: 1590 } }],
      subscriptionUpdates: [{ id: 'netflix', amount: 1590 }],
    });
    expect(records(data)).toMatchObject([{ amount: 1590 }]);
    expect(data.accounts.find((a) => a.id === 'card')!.balance).toBe(-1590);
    expect(data.subscriptions[0].amount).toBe(1590);
  });
});

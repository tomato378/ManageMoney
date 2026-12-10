import {
  deleteTransaction,
  recordReimbursement,
  reopenAdvance,
  saveAccount,
  saveTransaction,
  seedData,
  settleAdvance,
  type AppData,
} from '@/data/state';
import type { TransactionInput } from '@/types';
import { advanceSummary, openAdvances, personFromMemo, reimbursableExpenses, splitEvenly } from '../advance';
import { budgetStatuses, expenseByCategory, summarizeTransactions } from '../calc';

// 11/20 の飲み会 ¥10,000 を銀行のカードで立て替え（田中・佐藤 各 ¥3,333 の予定）
const dinner: TransactionInput = {
  kind: 'expense',
  amount: 10000,
  categoryId: 'food',
  accountId: 'bank',
  toAccountId: null,
  date: '2026-11-20',
  memo: '飲み会',
  advance: {
    people: [
      { name: '田中', expected: 3333 },
      { name: '佐藤', expected: 3333 },
    ],
    settled: false,
    ownAmount: null,
  },
};

function setup(): { data: AppData; id: string } {
  let data = saveAccount(seedData(), {
    id: 'bank',
    name: '銀行',
    type: 'bank',
    balance: 100000,
    sortOrder: 1,
    archived: false,
  });
  data = saveTransaction(data, null, dinner, 1);
  return { data, id: data.transactions[0].id };
}

const bank = (data: AppData) => data.accounts.find((a) => a.id === 'bank')?.balance;
const advanceOf = (data: AppData, id: string) => data.transactions.find((t) => t.id === id)!;

describe('割り勘', () => {
  it('自分を含めて頭割り、端数は自分', () => {
    expect(splitEvenly(10000, 2)).toBe(3333);
    expect(splitEvenly(9000, 2)).toBe(3000);
    expect(splitEvenly(5000, 1)).toBe(2500);
  });
});

describe('立替と回収', () => {
  it('回収を記録すると、口座に入金され、立替につながる', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 3333, accountId: 'bank', date: '2026-11-25', person: '田中' }, 2);
    expect(bank(data)).toBe(100000 - 10000 + 3333);
    const record = data.transactions.find((t) => t.reimbursement)!;
    expect(record).toMatchObject({
      kind: 'income',
      categoryId: null,
      memo: '立替の回収：飲み会（田中）',
      reimbursement: { advanceId: id, person: '田中' },
    });
    const summary = advanceSummary(advanceOf(data, id), data.transactions);
    expect(summary).toMatchObject({ reimbursed: 3333, ownAmount: 6667, expected: 6666, unassigned: 0 });
    expect(summary.people).toEqual([
      { name: '田中', expected: 3333, received: 3333, remaining: 0 },
      { name: '佐藤', expected: 3333, received: 0, remaining: 3333 },
    ]);
  });

  it('精算前：家計簿の支出は全額、回収は収入に入らない', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 3333, accountId: 'bank', date: '2026-11-25', person: '田中' });
    expect(summarizeTransactions(data.transactions)).toEqual({ income: 0, expense: 10000, net: -10000 });
    expect(openAdvances(data.transactions).map((t) => t.id)).toEqual([id]);
  });

  it('精算：自分の分だけを選んだカテゴリで支出にする（残高は全額で動いたまま）', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 3333, accountId: 'bank', date: '2026-11-25', person: '田中' });
    data = recordReimbursement(data, id, { amount: 4167, accountId: 'bank', date: '2026-12-01', person: '佐藤' });
    data = settleAdvance(data, id, 'hobby');
    expect(advanceOf(data, id)).toMatchObject({
      categoryId: 'hobby',
      date: '2026-11-20',
      advance: { settled: true, ownAmount: 2500 },
    });
    expect(summarizeTransactions(data.transactions)).toEqual({ income: 0, expense: 2500, net: -2500 });
    expect(expenseByCategory(data.transactions)).toEqual([{ categoryId: 'hobby', amount: 2500 }]);
    expect(
      budgetStatuses([{ id: 'hobby', categoryId: 'hobby', monthlyAmount: 5000 }], data.transactions)[0].spent,
    ).toBe(2500);
    expect(bank(data)).toBe(100000 - 10000 + 7500);
    expect(openAdvances(data.transactions)).toEqual([]);
  });

  it('精算後に回収を消す・直す・立替額を直すと、自分の分が変わる', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 3333, accountId: 'bank', date: '2026-11-25', person: '田中' });
    data = recordReimbursement(data, id, { amount: 4167, accountId: 'bank', date: '2026-12-01', person: '佐藤' });
    data = settleAdvance(data, id, null);
    const sato = data.transactions.find((t) => t.reimbursement?.person === '佐藤')!;
    data = saveTransaction(data, sato, { ...sato, amount: 3000 });
    expect(advanceOf(data, id).advance?.ownAmount).toBe(3667);
    data = deleteTransaction(data, data.transactions.find((t) => t.reimbursement?.person === '佐藤')!);
    expect(advanceOf(data, id).advance?.ownAmount).toBe(6667);
    data = saveTransaction(data, advanceOf(data, id), { ...advanceOf(data, id), amount: 12000 });
    expect(advanceOf(data, id).advance?.ownAmount).toBe(8667);
    expect(bank(data)).toBe(100000 - 12000 + 3333);
  });

  it('返してもらいすぎても自分の分は 0', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 12000, accountId: 'bank', date: '2026-11-25', person: null });
    data = settleAdvance(data, id, null);
    expect(advanceOf(data, id).advance?.ownAmount).toBe(0);
    expect(expenseByCategory(data.transactions)).toEqual([]);
  });

  it('精算を取り消すと全額に戻る', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 3333, accountId: 'bank', date: '2026-11-25', person: '田中' });
    data = reopenAdvance(settleAdvance(data, id, null), id);
    expect(advanceOf(data, id).advance).toMatchObject({ settled: false, ownAmount: null });
    expect(summarizeTransactions(data.transactions).expense).toBe(10000);
  });

  it('立替を消すと、回収は普通の収入に戻る', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 3333, accountId: 'bank', date: '2026-11-25', person: '田中' });
    data = deleteTransaction(data, advanceOf(data, id));
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0].reimbursement).toBeNull();
    expect(summarizeTransactions(data.transactions)).toEqual({ income: 3333, expense: 0, net: 3333 });
    expect(bank(data)).toBe(100000 + 3333);
  });

  it('相手を指定しない回収・知らない相手の回収は「その他」', () => {
    let { data, id } = setup();
    data = recordReimbursement(data, id, { amount: 1000, accountId: 'bank', date: '2026-11-25', person: null });
    data = recordReimbursement(data, id, { amount: 500, accountId: 'bank', date: '2026-11-25', person: '鈴木' });
    expect(advanceSummary(advanceOf(data, id), data.transactions).unassigned).toBe(1500);
  });
});

describe('立替にしていない支出に回収をつなぐ', () => {
  function plain(): { data: AppData; id: string } {
    let data = saveAccount(seedData(), {
      id: 'bank',
      name: '銀行',
      type: 'bank',
      balance: 100000,
      sortOrder: 1,
      archived: false,
    });
    data = saveTransaction(data, null, { ...dinner, advance: null, memo: 'ランチ', amount: 2000 }, 1);
    return { data, id: data.transactions[0].id };
  }
  const income = (id: string, person: string | null): TransactionInput => ({
    kind: 'income',
    amount: 1000,
    categoryId: null,
    accountId: 'bank',
    toAccountId: null,
    date: '2026-11-22',
    memo: '受け取った：たろう',
    reimbursement: { advanceId: id, person },
  });

  it('つなぐと、その支出が立替になり、相手が足される（残高は入金の分だけ動く）', () => {
    const { data, id } = plain();
    const next = saveTransaction(data, null, income(id, 'たろう'), 2);
    const expense = next.transactions.find((t) => t.id === id)!;
    expect(expense.advance).toEqual({ people: [{ name: 'たろう', expected: null }], settled: false, ownAmount: null });
    expect(expense.amount).toBe(2000);
    expect(next.accounts.find((a) => a.id === 'bank')!.balance).toBe(100000 - 2000 + 1000);
    expect(openAdvances(next.transactions).map((t) => t.id)).toEqual([id]);
    expect(advanceSummary(expense, next.transactions)).toMatchObject({ reimbursed: 1000, ownAmount: 1000 });
    // 家計簿の収入には入らない
    expect(summarizeTransactions(next.transactions).income).toBe(0);
  });

  it('相手を指定しなければ相手なしの立替。2 回目からは立替を変えない', () => {
    const { data, id } = plain();
    let next = saveTransaction(data, null, income(id, null), 2);
    expect(next.transactions.find((t) => t.id === id)!.advance?.people).toEqual([]);
    next = saveTransaction(next, null, income(id, 'はなこ'), 3);
    expect(next.transactions.find((t) => t.id === id)!.advance?.people).toEqual([]);
    expect(advanceSummary(next.transactions.find((t) => t.id === id)!, next.transactions).reimbursed).toBe(2000);
  });
});

describe('回収をつなげる支出・メモの相手', () => {
  it('入金の日までの 60 日間の、立替にしていない支出（新しい順）', () => {
    const tx = (id: string, date: string, extra = {}) => ({
      ...dinner,
      id,
      date,
      createdAt: 1,
      advance: null,
      ...extra,
    });
    const list = reimbursableExpenses(
      [
        tx('a', '2026-09-01'),
        tx('b', '2026-10-01'),
        tx('c', '2026-11-20'),
        tx('d', '2026-11-25'),
        tx('e', '2026-11-10', { advance: dinner.advance }),
        tx('f', '2026-11-11', { kind: 'income' }),
      ],
      '2026-11-22',
    );
    expect(list.map((t) => t.id)).toEqual(['c', 'b']);
  });

  it('「受け取った：たろう」から相手の名前', () => {
    expect(personFromMemo('受け取った：たろう')).toBe('たろう');
    expect(personFromMemo('給与')).toBeNull();
  });
});

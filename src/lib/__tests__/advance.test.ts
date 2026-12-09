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
import { advanceSummary, openAdvances, splitEvenly } from '../advance';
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

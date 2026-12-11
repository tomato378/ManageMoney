import { assetTrend, saveAccount, saveTransaction, seedData, type AppData } from '@/data/state';
import type { TransactionInput } from '@/types';
import { budgetStatuses, expenseByCategory, specialTotals, summarizeTransactions } from '../calc';

const tx = (input: Partial<TransactionInput>): TransactionInput => ({
  kind: 'expense',
  amount: 1000,
  categoryId: 'food',
  accountId: 'bank',
  toAccountId: null,
  date: '2026-12-05',
  memo: '',
  ...input,
});

function setup(): AppData {
  let data = saveAccount(seedData(), {
    id: 'bank',
    name: '銀行',
    type: 'bank',
    balance: 500000,
    sortOrder: 1,
    archived: false,
  });
  data = saveAccount(data, { id: 'sec', name: '証券', type: 'securities', balance: 0, sortOrder: 2, archived: false });
  data = saveTransaction(data, null, tx({ amount: 3000, date: '2026-12-02' }), 1);
  data = saveTransaction(
    data,
    null,
    tx({ kind: 'income', categoryId: 'salary', amount: 17654, date: '2026-12-10' }),
    2,
  );
  data = saveTransaction(
    data,
    null,
    tx({ amount: 50000, categoryId: 'other-expense', memo: '講座', date: '2026-12-10', special: true }),
    3,
  );
  data = saveTransaction(
    data,
    null,
    tx({
      kind: 'income',
      amount: 100000,
      categoryId: 'other-income',
      memo: 'お祝い',
      date: '2026-11-03',
      special: true,
    }),
    4,
  );
  // 証券口座への入金は資金移動（総資産は変わらない）
  data = saveTransaction(
    data,
    null,
    tx({ kind: 'transfer', amount: 20000, categoryId: null, toAccountId: 'sec', date: '2026-11-20' }),
    5,
  );
  return data;
}

describe('特別な支出・収入', () => {
  it('普段の収支・カテゴリの内訳・予算には入れず、別に数える', () => {
    const data = setup();
    const dec = data.transactions.filter((t) => t.date.startsWith('2026-12'));
    expect(summarizeTransactions(dec)).toEqual({ income: 17654, expense: 3000, net: 14654 });
    expect(expenseByCategory(dec)).toEqual([{ categoryId: 'food', amount: 3000 }]);
    const [total] = budgetStatuses([{ id: 'total', categoryId: null, monthlyAmount: 10000 }], dec);
    expect(total.spent).toBe(3000);
    const special = specialTotals(dec);
    expect(special.expense).toBe(50000);
    expect(special.income).toBe(0);
    expect(special.items.map((t) => t.memo)).toEqual(['講座']);
    expect(specialTotals(data.transactions.filter((t) => t.date.startsWith('2026-11'))).income).toBe(100000);
  });

  it('口座の残高には入る', () => {
    const data = setup();
    // 500000 − 3000 + 17654 − 50000 + 100000 − 20000（証券へ）
    expect(data.accounts.find((a) => a.id === 'bank')?.balance).toBe(544654);
  });
});

describe('総資産の推移', () => {
  it('月の終わりごとの総資産（今月は今日）。資金移動では変わらない', () => {
    const data = setup();
    const trend = assetTrend(data, '2026-12-11', 3);
    expect(trend).toEqual([
      { month: '2026-10', total: 500000 },
      { month: '2026-11', total: 600000 },
      { month: '2026-12', total: 564654 },
    ]);
  });
});

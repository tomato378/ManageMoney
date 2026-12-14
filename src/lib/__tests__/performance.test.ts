import { saveAccount, saveTransaction, seedData, type AppData } from '@/data/state';
import type { TransactionInput } from '@/types';
import { accountPerformance } from '../performance';

const transfer = (from: string, to: string, amount: number, date: string, memo = ''): TransactionInput => ({
  kind: 'transfer',
  amount,
  categoryId: null,
  accountId: from,
  toAccountId: to,
  date,
  memo,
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
  // ハネウマ：今の評価額 ¥200,000（今日の時点の残高）
  data = saveAccount(data, {
    id: 'fx',
    name: 'ハネウマ',
    type: 'securities',
    balance: 200000,
    sortOrder: 2,
    archived: false,
  });
  return data;
}

describe('運用成績（証券の口座）', () => {
  it('入金計・出金計・損益（評価額＋出金計−入金計）', () => {
    let data = setup();
    data = saveTransaction(data, null, transfer('bank', 'fx', 100000, '2026-09-01', 'AXIARY'));
    data = saveTransaction(data, null, transfer('bank', 'fx', 50000, '2026-12-04', 'XM'));
    data = saveTransaction(data, null, transfer('fx', 'bank', 45000, '2026-10-14', 'XM'));
    const fx = data.accounts.find((a) => a.id === 'fx')!;
    const p = accountPerformance(fx, data.transactions);
    expect(p.deposits).toBe(150000);
    expect(p.withdrawals).toBe(45000);
    expect(p.value).toBe(fx.balance);
    expect(p.profit).toBe(fx.balance + 45000 - 150000);
    expect(p.count).toBe(3);
  });

  it('基準日より前の資金移動（残高は動かない）も数える', () => {
    let data = setup();
    const before = data.accounts.find((a) => a.id === 'fx')!.balance;
    data = saveAccount(data, { ...data.accounts.find((a) => a.id === 'fx')!, balanceCheckedAt: '2026-12-01' });
    data = saveTransaction(data, null, transfer('bank', 'fx', 30000, '2026-10-13', 'XM'));
    const fx = data.accounts.find((a) => a.id === 'fx')!;
    expect(fx.balance).toBe(before);
    expect(accountPerformance(fx, data.transactions).deposits).toBe(30000);
  });

  it('月ごとの入出金（古い月から）。ほかの口座どうしの移動・収支は数えない', () => {
    let data = setup();
    data = saveTransaction(data, null, transfer('bank', 'fx', 45000, '2026-09-11'));
    data = saveTransaction(data, null, transfer('bank', 'fx', 50000, '2026-09-03'));
    data = saveTransaction(data, null, transfer('fx', 'bank', 153500, '2026-11-10'));
    data = saveTransaction(data, null, transfer('bank', 'cash', 1000, '2026-11-11'));
    data = saveTransaction(data, null, {
      kind: 'expense',
      amount: 500,
      categoryId: 'food',
      accountId: 'bank',
      toAccountId: null,
      date: '2026-11-12',
      memo: '',
    });
    const p = accountPerformance(data.accounts.find((a) => a.id === 'fx')!, data.transactions);
    expect(p.months).toEqual([
      { month: '2026-09', deposit: 95000, withdrawal: 0 },
      { month: '2026-11', deposit: 0, withdrawal: 153500 },
    ]);
  });

  it('記録がなければ 0 件', () => {
    const data = setup();
    const p = accountPerformance(data.accounts.find((a) => a.id === 'fx')!, data.transactions);
    expect(p).toMatchObject({ deposits: 0, withdrawals: 0, count: 0, months: [] });
    expect(p.profit).toBe(200000);
  });
});

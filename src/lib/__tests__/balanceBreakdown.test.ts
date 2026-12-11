import {
  confirmBalance,
  expectedBalanceAt,
  importTransactions,
  saveAccount,
  saveTransaction,
  seedData,
} from '@/data/state';
import type { Account, TransactionInput } from '@/types';
import { balanceBreakdown } from '../balanceEffect';

const smbc: Account = { id: 'smbc', name: '三井住友銀行', type: 'bank', balance: 0, sortOrder: 1, archived: false };
const tx = (date: string, kind: TransactionInput['kind'], amount: number, extra: Partial<TransactionInput> = {}) =>
  ({
    kind,
    amount,
    categoryId: kind === 'transfer' ? null : 'food',
    accountId: 'smbc',
    toAccountId: null,
    date,
    memo: '',
    ...extra,
  }) as TransactionInput;

describe('残高の内訳と、古い CSV の残高に合わせ直す', () => {
  // 12/1 に CSV の残高 ¥24,948 で合わせた → 12/10 に残高を手で ¥33,477 と入力（基準日が 12/10 になる）
  // そのあとで、12/5 の財布からの入金 ¥30,000・12/8 の XM への出金 ¥50,000 を記録 → 基準日より前なので記録のみ
  const build = () => {
    let data = saveAccount(seedData(), smbc);
    data = confirmBalance(data, 'smbc', 24948, '2026-12-01');
    data = saveAccount(data, {
      ...data.accounts.find((a) => a.id === 'smbc')!,
      balance: 33477,
      balanceCheckedAt: '2026-12-10',
      balanceCheckedTime: 1000,
    });
    data = saveTransaction(
      data,
      null,
      tx('2026-12-05', 'transfer', 30000, { accountId: 'wallet', toAccountId: 'smbc' }),
      2000,
    );
    data = saveTransaction(data, null, tx('2026-12-08', 'expense', 50000), 3000);
    data = saveTransaction(data, null, tx('2026-12-11', 'expense', 529), 4000);
    return data;
  };

  it('基準日の額 ＋ 基準日より後の取引 ＝ 今の残高。基準日以前の取引は「記録のみ」に出る', () => {
    const data = build();
    const b = balanceBreakdown(data, 'smbc');
    expect(b.asOf).toBe('2026-12-10');
    expect(b.base).toBe(33477);
    expect(b.moved.map((i) => i.amount)).toEqual([-529]);
    expect(data.accounts.find((a) => a.id === 'smbc')!.balance).toBe(32948);
    expect(b.recordOnly.map((i) => [i.tx.date, i.amount])).toEqual([
      ['2026-12-08', -50000],
      ['2026-12-05', 30000],
    ]);
  });

  it('古い CSV の残高（12/1）に合わせ直すと、それより後の記録を足し直して実際の残高になる', () => {
    const data = build();
    // CSV（12/1 時点 ¥24,948）と、12/10 の残高から逆算した 12/1 の残高の差
    const diff = 24948 - expectedBalanceAt(data, 'smbc', '2026-12-01', null);
    expect(diff).not.toBe(0);
    const next = importTransactions(data, 'smbc', [], { balance: { amount: 24948, date: '2026-12-01' } });
    const smbcAfter = next.accounts.find((a) => a.id === 'smbc')!;
    expect(smbcAfter.balanceCheckedAt).toBe('2026-12-01');
    expect(smbcAfter.balance).toBe(24948 + 30000 - 50000 - 529);
    expect(balanceBreakdown(next, 'smbc').recordOnly).toEqual([]);
  });
});

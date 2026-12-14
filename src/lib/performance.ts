import type { Account, Transaction } from '@/types';
import { monthOf } from './date';

/**
 * 証券・暗号資産の口座の運用成績（FX など）。
 * 入金計・出金計は、その口座との資金移動を日付に関係なく全部数える（残高の基準日より前の記録も入れる）。
 * 損益 ＝ 今の評価額（残高）＋ 出金計 − 入金計。
 */
export interface Performance {
  deposits: number;
  withdrawals: number;
  /** 今の評価額（残高） */
  value: number;
  profit: number;
  /** 入出金のある月（古い順） */
  months: { month: string; deposit: number; withdrawal: number }[];
  /** 入出金の記録の数 */
  count: number;
}

export function accountPerformance(account: Pick<Account, 'id' | 'balance'>, transactions: Transaction[]): Performance {
  const byMonth = new Map<string, { deposit: number; withdrawal: number }>();
  let deposits = 0;
  let withdrawals = 0;
  let count = 0;
  for (const t of transactions) {
    if (t.kind !== 'transfer') continue;
    const into = t.toAccountId === account.id;
    const out = t.accountId === account.id;
    if (into === out) continue;
    const row = byMonth.get(monthOf(t.date)) ?? { deposit: 0, withdrawal: 0 };
    if (into) {
      deposits += t.amount;
      row.deposit += t.amount;
    } else {
      withdrawals += t.amount;
      row.withdrawal += t.amount;
    }
    byMonth.set(monthOf(t.date), row);
    count++;
  }
  return {
    deposits,
    withdrawals,
    value: account.balance,
    profit: account.balance + withdrawals - deposits,
    months: [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, ...v })),
    count,
  };
}

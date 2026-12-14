import type { Loan, LoanMonth } from '@/types';

/** その月の返済の目安：利益（プラスのときだけ）× 返す割合 ＋ 利子（決まっていなければ 0） */
export function monthDue(month: Pick<LoanMonth, 'profit' | 'interest'>, shareRatio: number) {
  const share = Math.floor(Math.max(0, month.profit) * shareRatio);
  const interest = Math.max(0, month.interest ?? 0);
  return { share, interest, total: share + interest };
}

export interface LoanSummary {
  /** 返した合計（利子込み） */
  repaid: number;
  /** そのうち利子 */
  interestPaid: number;
  /** 返した元金 */
  principalPaid: number;
  /** 元金の残り */
  remaining: number;
  /** 月ごとの目安の合計（利益の分＋利子） */
  due: number;
  /** 目安に対して、まだ返していない額（返しすぎなら 0） */
  shortfall: number;
}

export function loanSummary(loan: Loan): LoanSummary {
  const repaid = loan.repayments.reduce((sum, r) => sum + r.amount, 0);
  const interestPaid = loan.repayments.reduce((sum, r) => sum + Math.min(r.interest, r.amount), 0);
  const principalPaid = repaid - interestPaid;
  const due = loan.months.reduce((sum, m) => sum + monthDue(m, loan.shareRatio).total, 0);
  return {
    repaid,
    interestPaid,
    principalPaid,
    remaining: Math.max(0, loan.principal - principalPaid),
    due,
    shortfall: Math.max(0, due - repaid),
  };
}

/** 月ごとの行（新しい月が上）。同じ月は 1 行 */
export function sortedMonths(loan: Loan): LoanMonth[] {
  return [...loan.months].sort((a, b) => b.month.localeCompare(a.month));
}

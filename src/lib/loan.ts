import type { Loan, LoanMonth, Transaction } from '@/types';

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

/** その借金につないだ収入（借りたお金の入金。日付の新しい順） */
export function borrowings(loanId: string, transactions: Transaction[]): Transaction[] {
  return transactions
    .filter((t) => t.kind === 'income' && t.borrowing?.loanId === loanId)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

export function borrowedTotal(loanId: string, transactions: Transaction[]): number {
  return borrowings(loanId, transactions).reduce((sum, t) => sum + t.amount, 0);
}

/**
 * 借金につなげる収入の候補：まだどれにもつないでいない、ふつうの収入（立替の回収・特別な収入は除く）。
 * 借りた額と同じ額のものを先頭に、あとは日付の新しい順
 */
export function borrowingCandidates(principal: number, transactions: Transaction[], limit = 20): Transaction[] {
  return transactions
    .filter((t) => t.kind === 'income' && !t.borrowing && !t.reimbursement && !t.special)
    .sort(
      (a, b) =>
        Number(b.amount === principal) - Number(a.amount === principal) ||
        b.date.localeCompare(a.date) ||
        b.createdAt - a.createdAt,
    )
    .slice(0, limit);
}

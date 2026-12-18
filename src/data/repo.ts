import type { Account, AppSettings, Category, Goal, PaymentMethod, Transaction, TransactionInput } from '@/types';
import * as state from './state';
import { update } from './store';

// 画面から呼ぶ書き込み操作。中身は state.ts の純粋関数で、保存は store.ts が行う

type WithOptionalId<T extends { id: string }> = Omit<T, 'id'> & { id?: string };

export function saveAccount(account: WithOptionalId<Account>) {
  update((d) => state.saveAccount(d, account));
}

export function archiveAccount(id: string) {
  update((d) => state.archiveAccount(d, id));
}

export function restoreAccount(id: string, todayDate: string) {
  update((d) => state.restoreAccount(d, id, todayDate));
}

export function savePaymentMethod(method: WithOptionalId<PaymentMethod>) {
  update((d) => state.savePaymentMethod(d, method));
}

export function archivePaymentMethod(id: string) {
  update((d) => state.archivePaymentMethod(d, id));
}

export function saveCategory(category: WithOptionalId<Category>) {
  update((d) => state.saveCategory(d, category));
}

export function deleteCategory(id: string) {
  update((d) => state.deleteCategory(d, id));
}

export function saveTransaction(before: Transaction | null, input: TransactionInput) {
  update((d) => state.saveTransaction(d, before, input));
}

export function deleteTransaction(tx: Transaction) {
  update((d) => state.deleteTransaction(d, tx));
}

export function saveBudget(categoryId: string | null, monthlyAmount: number) {
  update((d) => state.saveBudget(d, categoryId, monthlyAmount));
}

export function deleteBudget(id: string) {
  update((d) => state.deleteBudget(d, id));
}

export function saveGoal(goal: WithOptionalId<Goal>) {
  update((d) => state.saveGoal(d, goal));
}

export function deleteGoal(id: string) {
  update((d) => state.deleteGoal(d, id));
}

export function updateSettings(patch: Partial<AppSettings>) {
  update((d) => state.updateSettings(d, patch));
}

export function confirmBalance(
  accountId: string,
  balance: number,
  date: string,
  options: state.ConfirmBalanceOptions = {},
) {
  update((d) => state.confirmBalance(d, accountId, balance, date, options));
}

export function dismissTask(taskId: string) {
  update((d) => state.dismissTask(d, taskId));
}

export function recordReimbursement(advanceId: string, input: state.ReimbursementInput) {
  update((d) => state.recordReimbursement(d, advanceId, input));
}

export function settleAdvance(advanceId: string, categoryId: string | null) {
  update((d) => state.settleAdvance(d, advanceId, categoryId));
}

export function reopenAdvance(advanceId: string) {
  update((d) => state.reopenAdvance(d, advanceId));
}

export function importTransactions(accountId: string, inputs: TransactionInput[], options: state.ImportOptions) {
  update((d) => state.importTransactions(d, accountId, inputs, options));
}

export function saveSubscription(sub: Parameters<typeof state.saveSubscription>[1]) {
  update((d) => state.saveSubscription(d, sub));
}

export function deleteSubscription(id: string) {
  update((d) => state.deleteSubscription(d, id));
}

export function saveReserve(reserve: Parameters<typeof state.saveReserve>[1]) {
  update((d) => state.saveReserve(d, reserve));
}

export function deleteReserve(id: string) {
  update((d) => state.deleteReserve(d, id));
}

export function saveLoan(loan: Parameters<typeof state.saveLoan>[1]) {
  update((d) => state.saveLoan(d, loan));
}

export function deleteLoan(id: string) {
  update((d) => state.deleteLoan(d, id));
}

export function saveLoanMonth(loanId: string, month: Parameters<typeof state.saveLoanMonth>[2], removeMonth?: string) {
  update((d) => state.saveLoanMonth(d, loanId, month, removeMonth));
}

export function setBorrowing(txId: string, loanId: string | null) {
  update((d) => state.setBorrowing(d, txId, loanId));
}

export function recordLoanRepayment(loanId: string, input: state.LoanRepaymentInput) {
  update((d) => state.recordLoanRepayment(d, loanId, input));
}

export function deleteLoanRepayment(loanId: string, repaymentId: string) {
  update((d) => state.deleteLoanRepayment(d, loanId, repaymentId));
}

export function subscribeFromTransaction(
  txId: string,
  sub: Parameters<typeof state.subscribeFromTransaction>[2],
  today: string,
) {
  update((d) => state.subscribeFromTransaction(d, txId, sub, today));
}

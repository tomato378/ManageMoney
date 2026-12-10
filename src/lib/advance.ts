import type { Transaction } from '@/types';

/**
 * 立替（あとで返してもらう支出）と、その回収（収入）のつながりの計算（純粋関数）。
 * 回収は収入の取引に reimbursement.advanceId で立替の ID を持たせてつなぐ。
 */

/** その立替の回収の記録（日付の古い順） */
export function reimbursementsOf(transactions: Transaction[], advanceId: string): Transaction[] {
  return transactions
    .filter((t) => t.kind === 'income' && t.reimbursement?.advanceId === advanceId)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
}

/** 自分の分（立替額 − 回収額。返してもらいすぎても 0 未満にはしない） */
export function ownShare(amount: number, reimbursed: number): number {
  return Math.max(0, amount - reimbursed);
}

export interface AdvancePersonStatus {
  name: string;
  expected: number | null;
  received: number;
  /** 回収予定の残り（予定がなければ null） */
  remaining: number | null;
}

export interface AdvanceSummary {
  reimbursed: number;
  /** 今の時点の自分の分 */
  ownAmount: number;
  /** 回収予定の合計（予定を入れた人の分だけ） */
  expected: number;
  people: AdvancePersonStatus[];
  /** 相手を指定しなかった回収 */
  unassigned: number;
}

export function advanceSummary(tx: Transaction, transactions: Transaction[]): AdvanceSummary {
  const records = reimbursementsOf(transactions, tx.id);
  const reimbursed = records.reduce((sum, r) => sum + r.amount, 0);
  const people = (tx.advance?.people ?? []).map((p) => {
    const received = records.filter((r) => r.reimbursement?.person === p.name).reduce((sum, r) => sum + r.amount, 0);
    return {
      name: p.name,
      expected: p.expected,
      received,
      remaining: p.expected === null ? null : Math.max(0, p.expected - received),
    };
  });
  const named = new Set(people.map((p) => p.name));
  const unassigned = records
    .filter((r) => !r.reimbursement?.person || !named.has(r.reimbursement.person))
    .reduce((sum, r) => sum + r.amount, 0);
  return {
    reimbursed,
    ownAmount: ownShare(tx.amount, reimbursed),
    expected: people.reduce((sum, p) => sum + (p.expected ?? 0), 0),
    people,
    unassigned,
  };
}

/** 精算していない立替（日付の古い順） */
export function openAdvances(transactions: Transaction[]): Transaction[] {
  return transactions
    .filter((t) => t.kind === 'expense' && t.advance && !t.advance.settled)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
}

/** 回収としてつなげる、ふつうの支出（立替にしていないもの）を探す期間（日） */
export const REIMBURSABLE_DAYS = 60;

/**
 * 回収としてつなげられる、ふつうの支出（入金の日までの 60 日。新しい順）。
 * 立替として記録し忘れた支出に、あとから回収をつなぐため。つなぐとその支出は立替になる。
 */
export function reimbursableExpenses(transactions: Transaction[], date: string, limit = 15): Transaction[] {
  const from = new Date(`${date}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - REIMBURSABLE_DAYS);
  const start = from.toISOString().slice(0, 10);
  return transactions
    .filter((t) => t.kind === 'expense' && !t.advance && !t.auto && t.date <= date && t.date >= start)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)
    .slice(0, limit);
}

/** PayPay の「受け取った：たろう」のようなメモから、お金をくれた人の名前 */
export function personFromMemo(memo: string): string | null {
  return memo.match(/^受け取った[:：]\s*(.+)$/)?.[1]?.trim() || null;
}

/** 割り勘：自分を含めた人数で割った 1 人分（端数は切り捨て、余りは自分の分になる） */
export function splitEvenly(amount: number, peopleCount: number): number {
  return Math.floor(amount / (peopleCount + 1));
}

/** 「田中・佐藤」 */
export function peopleLabel(tx: Transaction): string {
  return (tx.advance?.people ?? []).map((p) => p.name).join('・');
}

/** 「11/20 飲み会 ¥10,000（田中・佐藤）」の「11/20 飲み会」部分 */
export function advanceTitle(tx: Transaction, categoryName?: string): string {
  const date = `${Number(tx.date.slice(5, 7))}/${Number(tx.date.slice(8, 10))}`;
  return `${date} ${tx.memo || categoryName || '立替'}`;
}

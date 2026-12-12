import type { Transaction } from '@/types';

/**
 * 立替（あとで返してもらう支出）と、その回収（収入）のつながりの計算（純粋関数）。
 * 回収は収入の取引に reimbursement.advanceId で立替の ID を持たせてつなぐ。
 */

/** 回収の記録がつながっている立替の ID（まとめて回収したときは全部） */
export function reimbursedAdvanceIds(tx: Pick<Transaction, 'reimbursement'>): string[] {
  const link = tx.reimbursement;
  if (!link) return [];
  return link.split?.length ? [...new Set(link.split.map((s) => s.advanceId))] : [link.advanceId];
}

/** 回収の記録のうち、その立替の分（まとめて回収したときは立替ごとの額） */
export function reimbursedAmount(record: Transaction, advanceId: string): number {
  const link = record.reimbursement;
  if (!link) return 0;
  if (link.split?.length)
    return link.split.filter((s) => s.advanceId === advanceId).reduce((sum, s) => sum + s.amount, 0);
  return link.advanceId === advanceId ? record.amount : 0;
}

/** その立替の回収の記録（日付の古い順） */
export function reimbursementsOf(transactions: Transaction[], advanceId: string): Transaction[] {
  return transactions
    .filter((t) => t.kind === 'income' && reimbursedAdvanceIds(t).includes(advanceId))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
}

/** 回収の合計 */
export function reimbursedTotal(transactions: Transaction[], advanceId: string): number {
  return reimbursementsOf(transactions, advanceId).reduce((sum, r) => sum + reimbursedAmount(r, advanceId), 0);
}

/**
 * まとめて回収：受け取った額を、古い立替から順に残りの額まで割り当てる。
 * 足りなければ、割り当てられなかった立替は回収待ちのまま。多すぎた分は最後の立替に足す。
 */
export function allocateReimbursement(
  advances: Transaction[],
  amount: number,
  transactions: Transaction[],
): { advanceId: string; amount: number }[] {
  const sorted = [...advances].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  const split: { advanceId: string; amount: number }[] = [];
  let left = amount;
  for (const tx of sorted) {
    if (left <= 0) break;
    const remaining = remainingOf(tx, transactions);
    const part = Math.min(left, remaining);
    if (part <= 0) continue;
    split.push({ advanceId: tx.id, amount: part });
    left -= part;
  }
  if (left > 0 && split.length > 0) split[split.length - 1].amount += left;
  return split;
}

/** 立替の残り（立替額 − 回収済み。0 未満にはしない） */
export function remainingOf(tx: Transaction, transactions: Transaction[]): number {
  return Math.max(0, tx.amount - reimbursedTotal(transactions, tx.id));
}

/**
 * 選んだ立替（いくつでも）への回収のつながり。
 * 1 件ならその立替だけ。2 件以上なら、受け取った額を古い順に残りの額まで割り当てる（split）。
 * 選んだ立替がどれも回収し終わっていて割り当てられないときは null。
 */
export function reimbursementLink(
  selected: Transaction[],
  amount: number,
  person: string | null,
  transactions: Transaction[],
): NonNullable<Transaction['reimbursement']> | null {
  if (selected.length === 0) return null;
  if (selected.length === 1) return { advanceId: selected[0].id, person };
  const split = allocateReimbursement(selected, amount, transactions);
  if (split.length === 0) return null;
  return { advanceId: split[0].advanceId, person, split };
}

/** 回収の記録のメモ：「立替の回収：飲み会（佐藤）」「立替の回収：大学朝食 5 件」「立替の回収：ランチ、映画 2 件」 */
export function reimbursementMemo(advances: Transaction[], person: string | null): string {
  const memos = [...new Set(advances.map((t) => t.memo || '立替'))];
  const what =
    advances.length <= 1
      ? (memos[0] ?? '立替')
      : `${memos.slice(0, 2).join('、')}${memos.length > 2 ? ' ほか' : ''} ${advances.length} 件`;
  return `立替の回収：${what}${person ? `（${person}）` : ''}`;
}

/**
 * 同じ内容（メモ）の、まだ回収していない立替（入金の日までの 14 日。古い順）。
 * 大学朝食のように、毎日の立替を 1 週間分まとめて返してもらうときの候補。
 */
export const GROUP_REIMBURSE_DAYS = 14;

export function groupableAdvances(transactions: Transaction[], memo: string, date: string): Transaction[] {
  const from = new Date(`${date}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - GROUP_REIMBURSE_DAYS);
  const start = from.toISOString().slice(0, 10);
  return openAdvances(transactions).filter(
    (t) => t.memo === memo && t.date <= date && t.date >= start && reimbursementsOf(transactions, t.id).length === 0,
  );
}

/** まとめて回収できる立替のグループ（同じメモの、まだ回収していない立替が 2 件以上。件数の多い順） */
export function advanceGroups(transactions: Transaction[], date: string): { memo: string; advances: Transaction[] }[] {
  const memos = [
    ...new Set(
      openAdvances(transactions)
        .map((t) => t.memo)
        .filter(Boolean),
    ),
  ];
  return memos
    .map((memo) => ({ memo, advances: groupableAdvances(transactions, memo, date) }))
    .filter((g) => g.advances.length >= 2)
    .sort((a, b) => b.advances.length - a.advances.length);
}

/**
 * 受け取った額とちょうど同じになる、続いた日付の立替（同じメモ・まだ回収していないもの）。
 * 1 週間分の大学朝食を PayPay でまとめて返してもらったときに、明細の入金を自動でつなぐ。無ければ null。
 */
export function exactAdvanceRun(
  transactions: Transaction[],
  memo: string,
  date: string,
  amount: number,
  exclude: Set<string> = new Set(),
): Transaction[] | null {
  const list = groupableAdvances(transactions, memo, date).filter((t) => !exclude.has(t.id));
  for (let i = 0; i < list.length; i++) {
    let sum = 0;
    for (let j = i; j < list.length; j++) {
      sum += list[j].amount;
      if (sum === amount) return list.slice(i, j + 1);
      if (sum > amount) break;
    }
  }
  return null;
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
  const reimbursed = records.reduce((sum, r) => sum + reimbursedAmount(r, tx.id), 0);
  const people = (tx.advance?.people ?? []).map((p) => {
    const received = records
      .filter((r) => r.reimbursement?.person === p.name)
      .reduce((sum, r) => sum + reimbursedAmount(r, tx.id), 0);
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
    .reduce((sum, r) => sum + reimbursedAmount(r, tx.id), 0);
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

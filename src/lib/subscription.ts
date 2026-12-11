import type { Subscription, Transaction } from '@/types';

import { dayOf } from './cardBilling';
import { addMonths, monthOf } from './date';

/**
 * 定期の支払い（サブスク）の支払日と、今までの記録からの候補（純粋関数）。
 * 支払日は「毎月 day 日」か「毎年 month 月 day 日」（その月に無い日・31 日は月末）。
 */

type DueRule = Pick<Subscription, 'cycle' | 'day' | 'month'>;

/** その月の支払日（年払いで支払いの月でなければ null） */
export function dueDateInMonth(rule: DueRule, month: string): string | null {
  if (rule.cycle === 'yearly' && Number(month.slice(5, 7)) !== (rule.month ?? 1)) return null;
  return dayOf(month, rule.day);
}

/** after より後〜until 以前の支払日（何か月分でも、古い順） */
export function dueDatesBetween(rule: DueRule, after: string, until: string): string[] {
  const dates: string[] = [];
  for (let month = monthOf(after); month <= monthOf(until); month = addMonths(month, 1)) {
    const date = dueDateInMonth(rule, month);
    if (date && date > after && date <= until) dates.push(date);
  }
  return dates;
}

/** date 以前で最後の支払日 */
export function lastDueDateOnOrBefore(rule: DueRule, date: string): string {
  for (let month = monthOf(date), i = 0; i < 24; month = addMonths(month, -1), i++) {
    const due = dueDateInMonth(rule, month);
    if (due && due <= date) return due;
  }
  return date;
}

/** today より後で最初の支払日（今日が支払日で、まだ記録していなければ今日） */
export function nextDueDate(
  sub: Pick<Subscription, 'cycle' | 'day' | 'month' | 'settledThrough'>,
  today: string,
): string {
  const from = sub.settledThrough > today ? sub.settledThrough : today;
  for (let month = monthOf(from), i = 0; i < 25; month = addMonths(month, 1), i++) {
    const due = dueDateInMonth(sub, month);
    if (due && due > sub.settledThrough && due >= today) return due;
  }
  return from;
}

/** 月あたりの額（年払いは 12 で割る） */
export function monthlyCost(sub: Pick<Subscription, 'cycle' | 'amount'>): number {
  return sub.cycle === 'yearly' ? Math.round(sub.amount / 12) : sub.amount;
}

/** 「毎月 15 日」「毎年 4 月 1 日」「毎月 月末」 */
export function cycleLabel(rule: DueRule): string {
  const day = rule.day >= 31 ? '月末' : `${rule.day} 日`;
  return rule.cycle === 'yearly' ? `毎年 ${rule.month ?? 1} 月 ${day}` : `毎月 ${day}`;
}

/** 名前の比べ方をそろえる（全角・半角、大文字・小文字、空白） */
function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

/** 記録の内容が、その定期の支払いの名前を含むか（明細の「NETFLIX.COM」と「Netflix」など） */
export function mentionsSubscription(text: string, sub: Pick<Subscription, 'name'>): boolean {
  const name = normalize(sub.name);
  return name.length >= 2 && normalize(text).includes(name);
}

export interface SubscriptionSuggestion {
  name: string;
  amount: number;
  categoryId: string | null;
  paymentMethodId: string | null;
  accountId: string | null;
  day: number;
  /** 見つかった記録（新しい順） */
  transactions: Transaction[];
}

/**
 * 今までの記録から、定期の支払いらしいもの（直近 4 か月に、同じメモ・同じ金額の支出が 2 つ以上の月にある）。
 * すでに定期の支払いとして記録したもの・登録済みの名前のもの・立替は除く。
 */
export function suggestSubscriptions(
  transactions: Transaction[],
  subscriptions: Pick<Subscription, 'name'>[],
  today: string,
): SubscriptionSuggestion[] {
  const start = `${addMonths(monthOf(today), -3)}-01`;
  const groups = new Map<string, Transaction[]>();
  for (const t of transactions) {
    if (t.kind !== 'expense' || t.recurring || t.advance || t.auto || !t.memo.trim()) continue;
    if (t.date < start || t.date > today) continue;
    if (subscriptions.some((s) => mentionsSubscription(t.memo, s) || normalize(s.name) === normalize(t.memo))) continue;
    const key = `${normalize(t.memo)}|${t.amount}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const result: SubscriptionSuggestion[] = [];
  for (const list of groups.values()) {
    const months = new Set(list.map((t) => monthOf(t.date)));
    // 同じ月に何回もあるもの（コンビニなど）は定期の支払いではない
    if (months.size < 2 || list.length > months.size) continue;
    const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
    const latest = sorted[0];
    result.push({
      name: latest.memo.trim(),
      amount: latest.amount,
      categoryId: latest.categoryId,
      paymentMethodId: latest.paymentMethodId ?? null,
      accountId: latest.accountId,
      day: Number(latest.date.slice(8, 10)),
      transactions: sorted,
    });
  }
  return result.sort((a, b) => b.transactions[0].date.localeCompare(a.transactions[0].date));
}

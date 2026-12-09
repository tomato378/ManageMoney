import type { CardBilling, Transaction } from '@/types';
import { addDays, addMonths, monthOf } from './date';

/**
 * クレジットカードの締め日・支払日の計算（純粋関数）。
 * 例「15日締め・翌月10日払い」：11/16〜12/15 に使った分を 1/10 に引き落とす。
 * 締め日・支払日の 31 は「月末」で、その月に無い日（2/30 など）も月末にする。
 */

type BillingDates = Pick<CardBilling, 'closingDay' | 'paymentDay' | 'paymentMonthOffset'>;

export interface StatementPeriod {
  /** 対象期間の最初の日（前回の締め日の翌日） */
  start: string;
  /** 対象期間の最後の日（締め日） */
  end: string;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** その月の day 日（無ければ月末）を YYYY-MM-DD で */
export function dayOf(month: string, day: number): string {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${month}-${pad(Math.min(day, last))}`;
}

/** after より後〜until 以前の支払日（何か月分でも） */
export function paymentDatesBetween(billing: BillingDates, after: string, until: string): string[] {
  const dates: string[] = [];
  for (let month = monthOf(after); month <= monthOf(until); month = addMonths(month, 1)) {
    const date = dayOf(month, billing.paymentDay);
    if (date > after && date <= until) dates.push(date);
  }
  return dates;
}

/** 今日以前で最後の支払日（自動振替を設定したとき、ここまでは処理済みにする） */
export function lastPaymentDateOnOrBefore(billing: BillingDates, today: string): string {
  const thisMonth = dayOf(monthOf(today), billing.paymentDay);
  return thisMonth <= today ? thisMonth : dayOf(addMonths(monthOf(today), -1), billing.paymentDay);
}

/** その支払日に引き落とす分の対象期間（前回の締め日の翌日〜今回の締め日） */
export function statementPeriod(billing: BillingDates, paymentDate: string): StatementPeriod {
  const closingMonth = addMonths(monthOf(paymentDate), -billing.paymentMonthOffset);
  const end = dayOf(closingMonth, billing.closingDay);
  const previousEnd = dayOf(addMonths(closingMonth, -1), billing.closingDay);
  return { start: addDays(previousEnd, 1), end };
}

/**
 * 対象期間にそのカードで使った額（引き落とす額）。
 * 支出とカードからの振替は足し、カードへの収入（返金など）は引く。カードへの振替（支払い）は含めない。
 */
export function statementAmount(transactions: Transaction[], cardAccountId: string, period: StatementPeriod): number {
  let total = 0;
  for (const tx of transactions) {
    if (tx.date < period.start || tx.date > period.end || tx.accountId !== cardAccountId) continue;
    if (tx.kind === 'expense' || tx.kind === 'transfer') total += tx.amount;
    else if (tx.kind === 'income') total -= tx.amount;
  }
  return total;
}

/** その日に使った分を引き落とす支払日（その日を含む締め日の、翌月・翌々月の支払日） */
export function paymentDateFor(billing: BillingDates, date: string): string {
  const month = monthOf(date);
  const closingMonth = date <= dayOf(month, billing.closingDay) ? month : addMonths(month, 1);
  return dayOf(addMonths(closingMonth, billing.paymentMonthOffset), billing.paymentDay);
}

/** 「11/16〜12/15」 */
export function formatPeriod(period: StatementPeriod): string {
  const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
  return `${short(period.start)}〜${short(period.end)}`;
}

export interface UpcomingPayment {
  date: string;
  period: StatementPeriod;
  /** 今の時点の金額（締め日前なら、まだ増えることがある） */
  amount: number;
}

/** 次の引き落とし（まだ処理していない、今日以降で最初の支払日） */
export function nextPayment(
  billing: CardBilling,
  today: string,
  transactions: Transaction[],
  cardAccountId: string,
): UpcomingPayment {
  const after = billing.settledThrough >= today ? billing.settledThrough : addDays(today, -1);
  const [date] = paymentDatesBetween(billing, after, dayOf(addMonths(monthOf(after), 2), 31));
  const period = statementPeriod(billing, date);
  return { date, period, amount: statementAmount(transactions, cardAccountId, period) };
}

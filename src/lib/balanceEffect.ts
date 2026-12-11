import type { Account, Transaction } from '@/types';
import { balanceDeltas, type BalanceDeltas } from './calc';
import { paymentDateFor } from './cardBilling';
import { addDays } from './date';

/**
 * 取引が「今」口座の残高をどう動かすか（純粋関数）。
 *
 * 口座の残高は「基準日（balanceCheckedAt）に確かめた実際の額 ＋ 基準日より後の取引」。
 * - 基準日より前の取引は、確かめた額にもう含まれているので残高を動かさない（記録とレポートには残る）
 * - 基準日と同じ日付の取引は、残高を入れたあとに記録したもの（または「残高を入力したあとの支払い」にしたもの）だけ動かす
 * - カードで使った分は、利用日にカードの未払いが増え、支払日の自動引き落としで銀行から引かれる。
 *   引き落とし済みの期間の利用を後から入れたときは、その引き落としの額を直す（resyncCardPayments）。
 *   自動引き落としの記録が無い期間（引き落としを設定する前）なら、もう支払い済みなのでカードの残高は動かさない
 */

type EffectData = { accounts: Account[]; transactions: Transaction[] };
type EffectTx = Pick<
  Transaction,
  'kind' | 'amount' | 'accountId' | 'toAccountId' | 'date' | 'auto' | 'afterBalanceCheck'
> & { createdAt?: number };

/** 口座の基準日に対して、その日付の取引が残高を動かすか */
export function movesBalance(
  account: Account | undefined,
  tx: Pick<EffectTx, 'date' | 'createdAt' | 'afterBalanceCheck'>,
) {
  const asOf = account?.balanceCheckedAt;
  if (!asOf || tx.date > asOf) return true;
  if (tx.date < asOf) return false;
  // 基準日と同じ日付
  if (typeof tx.afterBalanceCheck === 'boolean') return tx.afterBalanceCheck;
  const time = account?.balanceCheckedTime;
  // 時刻を記録していなかった頃の確認（前のバージョン）は、今までどおり同じ日の取引も動かす
  if (time === undefined) return true;
  // 時刻が無い（CSV の残高など）なら、その日の取引はすべて含まれている
  if (time === null) return false;
  // まだ保存していない新しい取引は、これから記録する＝残高を入れたあと
  return tx.createdAt === undefined || tx.createdAt >= time;
}

/** カードの利用分（カードの未払いが増える側）か */
function isCardUse(tx: EffectTx, account: Account | undefined): boolean {
  return !!account?.billing && tx.accountId === account.id && !tx.auto;
}

/** そのカードの利用が、もう処理した支払日の分か。処理した支払日と、その自動引き落としの有無 */
export function settledPayment(
  tx: Pick<EffectTx, 'date'>,
  card: Account,
  transactions: Transaction[],
): { paymentDate: string; auto: Transaction | null } | null {
  const billing = card.billing;
  if (!billing) return null;
  const paymentDate = paymentDateFor(billing, tx.date);
  if (paymentDate > billing.settledThrough) return null;
  const auto =
    transactions.find(
      (t) => t.auto?.type === 'cardPayment' && t.auto.cardAccountId === card.id && t.auto.paymentDate === paymentDate,
    ) ?? null;
  return { paymentDate, auto };
}

/** 取引が 1 つの口座の残高をどう動かすか（入力欄の説明・一覧の「記録のみ」用） */
export interface LegEffect {
  account: Account | undefined;
  accountId: string;
  amount: number;
  /** 今の時点で残高を動かすか */
  moves: boolean;
  /** 口座の残高の基準日（無ければ null） */
  asOf: string | null;
  /** 基準日と同じ日付か（「残高を入力したあとの支払い」を選べる） */
  sameDay: boolean;
  /** カードの利用：引き落とす支払日・引き落とし口座・引き落とし済みか・その自動引き落としの記録があるか */
  card: { paymentDate: string; fromAccountId: string; settled: boolean; hasAuto: boolean } | null;
}

export function legEffects(data: EffectData, tx: EffectTx): LegEffect[] {
  return Object.entries(balanceDeltas(tx)).map(([accountId, amount]) => {
    const account = data.accounts.find((a) => a.id === accountId);
    const asOf = account?.balanceCheckedAt ?? null;
    let card: LegEffect['card'] = null;
    if (account?.billing && isCardUse(tx, account)) {
      const settled = settledPayment(tx, account, data.transactions);
      card = {
        paymentDate: settled?.paymentDate ?? paymentDateFor(account.billing, tx.date),
        fromAccountId: account.billing.fromAccountId,
        settled: !!settled,
        hasAuto: !!settled?.auto,
      };
    }
    const paidOutside = !!card?.settled && !card.hasAuto;
    return {
      account,
      accountId,
      amount,
      moves: !paidOutside && movesBalance(account, tx),
      asOf,
      sameDay: asOf === tx.date,
      card,
    };
  });
}

/** 取引が今の時点で口座の残高に与える増減（動かさない口座は含めない） */
export function effectiveDeltas(data: EffectData, tx: EffectTx): BalanceDeltas {
  const result: BalanceDeltas = {};
  for (const leg of legEffects(data, tx)) if (leg.moves) result[leg.accountId] = leg.amount;
  return result;
}

/** 残高を動かさない（記録だけの）口座の ID。動かす口座がすべてなら空 */
export function recordOnlyAccountIds(data: EffectData, tx: EffectTx): string[] {
  return legEffects(data, tx)
    .filter((leg) => !leg.moves)
    .map((leg) => leg.accountId);
}

export interface BreakdownItem {
  tx: Transaction;
  /** その口座の増減（＋入金・−出金） */
  amount: number;
}

export interface BalanceBreakdown {
  /** 残高の基準日（確かめた日。無ければ null） */
  asOf: string | null;
  /** 基準日に確かめた残高（今の残高から、基準日より後の取引の分を戻した額） */
  base: number;
  /** 今の残高を動かしている取引（基準日より後。新しい順） */
  moved: BreakdownItem[];
  /** 基準日以前なので記録だけの取引（基準日の recentDays 日前まで。新しい順） */
  recordOnly: BreakdownItem[];
}

/**
 * 口座の残高の内訳：「基準日に確かめた残高 ＋ 基準日より後の取引 ＝ 今の残高」と、
 * 基準日以前なので残高を動かしていない記録（実際とずれたとき、確かめた額に入っていなかった入出金を探す）
 */
export function balanceBreakdown(
  data: { accounts: Account[]; transactions: Transaction[] },
  accountId: string,
  recentDays = 45,
): BalanceBreakdown {
  const account = data.accounts.find((a) => a.id === accountId);
  const asOf = account?.balanceCheckedAt ?? null;
  const from = asOf ? addDays(asOf, -recentDays) : null;
  const moved: BreakdownItem[] = [];
  const recordOnly: BreakdownItem[] = [];
  for (const tx of data.transactions) {
    const amount = balanceDeltas(tx)[accountId];
    if (!amount) continue;
    if (effectiveDeltas(data, tx)[accountId] !== undefined) moved.push({ tx, amount });
    else if (from && tx.date >= from) recordOnly.push({ tx, amount });
  }
  const newest = (a: BreakdownItem, b: BreakdownItem) =>
    b.tx.date.localeCompare(a.tx.date) || b.tx.createdAt - a.tx.createdAt;
  moved.sort(newest);
  recordOnly.sort(newest);
  const base = (account?.balance ?? 0) - moved.reduce((sum, i) => sum + i.amount, 0);
  return { asOf, base, moved, recordOnly };
}

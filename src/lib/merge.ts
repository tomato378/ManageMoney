import { deleteTransaction, type AppData } from '@/data/state';
import type { AppSettings } from '@/types';

/**
 * 2 つの端末の変更を合わせる（3-way マージ。純粋関数）。
 * base は最後に同期した時点のデータ、local はこの端末、remote は相手（サーバーの最新）。
 * - レコードは ID ごとに比べ、片方だけ変えたものはその側を採る（削除も含む）
 * - 両方が変えたものは、この端末の方を採る（片方が消して、もう片方が直していたら直した方を残す）
 * - 口座の残高は差分で合わせる：相手の残高 ＋（この端末の残高 − base の残高）
 *   （残高は取引ごとに増減しているので、両方の端末で入れた取引の分がどちらも反映される）
 */

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function mergeList<T extends { id: string }>(
  base: T[],
  local: T[],
  remote: T[],
  onBoth: (b: T | undefined, l: T, r: T) => T = (_b, l) => l,
): T[] {
  const byId = (list: T[]) => new Map(list.map((item) => [item.id, item]));
  const [b, l, r] = [byId(base), byId(local), byId(remote)];
  // 並びは相手の順、そのあとにこの端末だけにあるもの
  const ids = [...new Set([...remote.map((x) => x.id), ...local.map((x) => x.id)])];
  const result: T[] = [];
  for (const id of ids) {
    const [bi, li, ri] = [b.get(id), l.get(id), r.get(id)];
    const localChanged = !same(bi, li);
    const remoteChanged = !same(bi, ri);
    let merged: T | undefined;
    if (!localChanged) merged = ri;
    else if (!remoteChanged) merged = li;
    else if (!li) merged = ri;
    else if (!ri) merged = li;
    else merged = onBoth(bi, li, ri);
    if (merged) result.push(merged);
  }
  return result;
}

function mergeSettings(base: AppSettings, local: AppSettings, remote: AppSettings): AppSettings {
  const pick = <K extends keyof AppSettings>(key: K): AppSettings[K] =>
    same(base[key], local[key]) ? remote[key] : local[key];
  return {
    quickCategoryIds: pick('quickCategoryIds'),
    defaultPaymentMethodId: pick('defaultPaymentMethodId'),
    dismissedTaskIds: [...new Set([...remote.dismissedTaskIds, ...local.dismissedTaskIds])],
  };
}

/** 同じカード・同じ支払日の自動引き落としが 2 件以上あれば、最初に作ったものだけ残す（残高も戻す） */
export function removeDuplicateCardPayments(data: AppData): AppData {
  const seen = new Set<string>();
  const autos = data.transactions
    .filter((t) => t.auto?.type === 'cardPayment')
    .sort((a, b) => a.createdAt - b.createdAt);
  let next = data;
  for (const tx of autos) {
    const key = `${tx.auto!.cardAccountId}:${tx.auto!.paymentDate}`;
    if (seen.has(key)) next = deleteTransaction(next, tx);
    else seen.add(key);
  }
  return next;
}

/** 同じ定期の支払い・同じ支払日の記録が 2 件以上あれば、最初に作ったものだけ残す（2 台の端末が同じ日の分を作ったとき） */
export function removeDuplicateSubscriptionRecords(data: AppData): AppData {
  const seen = new Set<string>();
  const records = data.transactions.filter((t) => t.recurring).sort((a, b) => a.createdAt - b.createdAt);
  let next = data;
  for (const tx of records) {
    const key = `${tx.recurring!.subscriptionId}:${tx.recurring!.dueDate}`;
    if (seen.has(key)) next = deleteTransaction(next, tx);
    else seen.add(key);
  }
  return next;
}

export function mergeAppData(base: AppData, local: AppData, remote: AppData): AppData {
  const merged: AppData = {
    accounts: mergeList(base.accounts, local.accounts, remote.accounts, (b, l, r) => ({
      ...l,
      balance: r.balance + (l.balance - (b?.balance ?? 0)),
    })),
    paymentMethods: mergeList(base.paymentMethods, local.paymentMethods, remote.paymentMethods),
    categories: mergeList(base.categories, local.categories, remote.categories),
    transactions: mergeList(base.transactions, local.transactions, remote.transactions),
    budgets: mergeList(base.budgets, local.budgets, remote.budgets),
    goals: mergeList(base.goals, local.goals, remote.goals),
    // 記録済みの支払日は進んだ方を採る（もう一方の端末が作った分を作り直さない）
    subscriptions: mergeList(
      base.subscriptions ?? [],
      local.subscriptions ?? [],
      remote.subscriptions ?? [],
      (_b, l, r) => ({
        ...l,
        settledThrough: l.settledThrough > r.settledThrough ? l.settledThrough : r.settledThrough,
      }),
    ),
    loans: mergeList(base.loans ?? [], local.loans ?? [], remote.loans ?? []),
    reserves: mergeList(base.reserves ?? [], local.reserves ?? [], remote.reserves ?? []),
    settings: mergeSettings(base.settings, local.settings, remote.settings),
  };
  return removeDuplicateSubscriptionRecords(removeDuplicateCardPayments(merged));
}

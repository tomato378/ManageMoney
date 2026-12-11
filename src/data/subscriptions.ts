import { useSyncExternalStore } from 'react';

import { today } from '@/lib/date';
import { settleSubscriptions, type SubscriptionNotice } from './state';
import { update } from './store';

/**
 * 定期の支払い（サブスク）の自動の記録と、「記録しました」のお知らせ。
 * お知らせはこのタブを開いている間だけ持つ（保存しない）。記録そのものは取引として保存される。
 */
type Listener = () => void;
const listeners = new Set<Listener>();
let notices: SubscriptionNotice[] = [];

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getNotices(): SubscriptionNotice[] {
  return notices;
}

/** 支払日を過ぎた定期の支払いを記録し、作った分をお知らせに加える */
export function runSubscriptions(day = today()) {
  let created: SubscriptionNotice[] = [];
  update((current) => {
    const result = settleSubscriptions(current, day);
    created = result.created;
    return result.data;
  });
  if (created.length > 0) {
    notices = [...notices, ...created];
    emit();
  }
}

export function dismissSubscriptionNotice(transactionId: string) {
  notices = notices.filter((n) => n.transactionId !== transactionId);
  emit();
}

export function useSubscriptionNotices(): SubscriptionNotice[] {
  return useSyncExternalStore(subscribe, getNotices);
}

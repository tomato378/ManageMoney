import { useSyncExternalStore } from 'react';

import { today } from '@/lib/date';
import { settleCardPayments, type CardPaymentNotice } from './state';
import { update } from './store';

/**
 * カードの自動引き落としの実行と、「記録しました」のお知らせ。
 * お知らせはこのタブを開いている間だけ持つ（保存しない）。振替そのものは取引として保存される。
 */
type Listener = () => void;
const listeners = new Set<Listener>();
let notices: CardPaymentNotice[] = [];

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getNotices(): CardPaymentNotice[] {
  return notices;
}

/** 支払日を過ぎたカードの引き落としを記録し、作った分をお知らせに加える */
export function runCardPayments(day = today()) {
  let created: CardPaymentNotice[] = [];
  update((current) => {
    const result = settleCardPayments(current, day);
    created = result.created;
    return result.data;
  });
  if (created.length > 0) {
    notices = [...notices, ...created];
    emit();
  }
}

export function dismissCardPaymentNotice(transactionId: string) {
  notices = notices.filter((n) => n.transactionId !== transactionId);
  emit();
}

export function useCardPaymentNotices(): CardPaymentNotice[] {
  return useSyncExternalStore(subscribe, getNotices);
}

import { useSyncExternalStore } from 'react';

import { normalizeData } from '@/lib/backup';
import { mergeAppData } from '@/lib/merge';
import { decryptSyncData, encryptSyncData, generateSyncCode, syncId } from '@/lib/syncCrypto';
import type { AppData } from './state';
import { getSnapshot, replaceAll, subscribe } from './store';

/**
 * 別の端末との同期（同期コード方式）。
 * データは端末の中で暗号化してサーバー（/api/sync）に保存する。サーバーは rev が合うときだけ保存し、
 * ほかの端末が先に保存していたら最新を返すので、最後に同期した時点（base）と比べて合わせて（merge.ts）保存し直す。
 */

const CONFIG_KEY = 'managemoney:sync';
const BASE_KEY = 'managemoney:sync:base';
const API = '/api/sync';
const PUSH_DELAY = 1500;
const POLL_INTERVAL = 60_000;

interface SyncConfig {
  code: string;
  id: string;
  /** 最後に同期したサーバーの rev */
  rev: number;
  lastSyncedAt: string | null;
  /** まだ送っていないこの端末の変更がある */
  dirty: boolean;
}

export type SyncState = 'off' | 'syncing' | 'idle' | 'error' | 'conflict';

export interface SyncStatus {
  state: SyncState;
  code: string | null;
  lastSyncedAt: string | null;
  message: string | null;
}

/** 同期コードが違う・データが壊れている・保存先が無いなど、画面にそのまま出すエラー */
export class SyncError extends Error {}

// ---- 保存（この端末） ----

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function removeKey(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // 何もしない
  }
}

let config: SyncConfig | null = readJson<SyncConfig>(CONFIG_KEY);

function saveConfig(next: SyncConfig | null) {
  config = next;
  if (next) writeJson(CONFIG_KEY, next);
  else removeKey(CONFIG_KEY);
}

function readBase(): AppData | null {
  const raw = readJson<unknown>(BASE_KEY);
  return raw ? normalizeData(raw) : null;
}

/** 最後に同期した時点のデータを残す（容量が足りなければ消しておき、ぶつかったときに選んでもらう） */
function saveBase(data: AppData) {
  if (!writeJson(BASE_KEY, data)) removeKey(BASE_KEY);
}

// ---- 状態（画面に出す） ----

let status: SyncStatus = {
  state: config ? 'idle' : 'off',
  code: config?.code ?? null,
  lastSyncedAt: config?.lastSyncedAt ?? null,
  message: null,
};
const listeners = new Set<() => void>();

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, code: config?.code ?? null, lastSyncedAt: config?.lastSyncedAt ?? null, ...patch };
  for (const listener of listeners) listener();
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
  );
}

// ---- サーバー ----

interface RemoteRecord {
  rev: number;
  data: string;
}

async function request(method: string, url: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new SyncError('通信できませんでした。インターネットにつながっているか確かめてください。');
  }
  if (res.status === 503) {
    throw new SyncError('同期の保存先がまだ設定されていません（Vercel で Upstash Redis をつないでください）。');
  }
  return res;
}

async function fetchRemote(id: string): Promise<RemoteRecord | null> {
  const res = await request('GET', `${API}?id=${id}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new SyncError(`同期のデータを読めませんでした（${res.status}）。`);
  return (await res.json()) as RemoteRecord;
}

async function pushRemote(
  id: string,
  baseRev: number,
  data: string,
): Promise<{ ok: true; rev: number } | { ok: false; remote: RemoteRecord }> {
  const res = await request('PUT', API, { id, baseRev, data });
  if (res.status === 409) return { ok: false, remote: (await res.json()) as RemoteRecord };
  if (res.status === 413) throw new SyncError('データが大きすぎて同期できません。');
  if (!res.ok) throw new SyncError(`同期のデータを保存できませんでした（${res.status}）。`);
  return { ok: true, rev: ((await res.json()) as { rev: number }).rev };
}

async function decode(code: string, remote: RemoteRecord): Promise<AppData> {
  let raw: unknown;
  try {
    raw = await decryptSyncData(code, remote.data);
  } catch {
    throw new SyncError('同期のデータを開けませんでした（同期コードが違うか、データが壊れています）。');
  }
  const data = normalizeData(raw);
  if (!data) throw new SyncError('同期のデータの形が正しくありません。');
  return data;
}

// ---- この端末のデータの置き換え（送り返さない） ----

let applying = false;

function applyRemote(data: AppData) {
  applying = true;
  try {
    replaceAll(data);
  } finally {
    applying = false;
  }
}

function synced(rev: number, data: AppData) {
  saveBase(data);
  saveConfig({ ...config!, rev, dirty: false, lastSyncedAt: new Date().toISOString() });
  setStatus({ state: 'idle', message: null });
}

// ---- 同期の操作 ----

/** 1 度に 1 つずつ進める */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** この端末のデータで同期を始める（新しい同期コードを作る） */
export function startSync(): Promise<string> {
  return serial(async () => {
    setStatus({ state: 'syncing', message: null });
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const code = generateSyncCode();
        const id = await syncId(code);
        const data = getSnapshot();
        const result = await pushRemote(id, 0, await encryptSyncData(code, data));
        if (!result.ok) continue;
        saveConfig({ code, id, rev: result.rev, lastSyncedAt: null, dirty: false });
        synced(result.rev, data);
        return code;
      }
      throw new SyncError('同期コードを作れませんでした。もう一度試してください。');
    } catch (e) {
      setStatus({ state: config ? 'error' : 'off', message: messageOf(e) });
      throw e;
    }
  });
}

/** 同期コードのデータを読み込み、この端末のデータを置き換えて同期に加わる */
export function joinSync(code: string): Promise<void> {
  return serial(async () => {
    const id = await syncId(code);
    const remote = await fetchRemote(id);
    if (!remote) throw new SyncError('この同期コードのデータが見つかりません。コードを確かめてください。');
    const data = await decode(code, remote);
    applyRemote(data);
    saveConfig({ code, id, rev: remote.rev, lastSyncedAt: null, dirty: false });
    synced(remote.rev, data);
  });
}

/** この端末の同期をやめる（データはこの端末に残る。サーバーのデータもそのまま） */
export function stopSync() {
  saveConfig(null);
  removeKey(BASE_KEY);
  setStatus({ state: 'off', message: null });
}

/** サーバーの同期のデータを消して、この端末の同期もやめる（ほかの端末も同期できなくなる） */
export function deleteSyncData(): Promise<void> {
  return serial(async () => {
    if (!config) return;
    const res = await request('DELETE', `${API}?id=${config.id}`);
    if (!res.ok) throw new SyncError(`同期のデータを消せませんでした（${res.status}）。`);
    stopSync();
  });
}

function messageOf(e: unknown): string {
  return e instanceof SyncError ? e.message : '同期できませんでした。しばらくしてからもう一度試してください。';
}

/** サーバーと合わせる：新しい変更があれば取り込み（この端末の変更と合わせ）、この端末の変更を送る */
export function syncNow(): Promise<void> {
  return serial(async () => {
    if (!config) return;
    setStatus({ state: 'syncing', message: null });
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const remote = await fetchRemote(config.id);
        if (!remote) {
          setStatus({
            state: 'error',
            message: '同期のデータが消されています。この端末の同期をやめるか、もう一度始めてください。',
          });
          return;
        }
        let local = getSnapshot();
        if (remote.rev !== config.rev) {
          const remoteData = await decode(config.code, remote);
          if (!config.dirty) {
            applyRemote(remoteData);
            synced(remote.rev, remoteData);
            return;
          }
          const base = readBase();
          if (!base) {
            pendingConflict = { rev: remote.rev, data: remoteData };
            setStatus({
              state: 'conflict',
              message: 'ほかの端末とこの端末の両方で変更がありました。どちらの内容を残すか選んでください。',
            });
            return;
          }
          local = mergeAppData(base, local, remoteData);
          applyRemote(local);
        } else if (!config.dirty) {
          synced(remote.rev, local);
          return;
        }
        const result = await pushRemote(config.id, remote.rev, await encryptSyncData(config.code, local));
        if (result.ok) {
          synced(result.rev, local);
          return;
        }
        // 送る間にほかの端末が保存した：もう一度
        saveConfig({ ...config, rev: remote.rev, dirty: true });
      }
      throw new SyncError('ほかの端末の変更が続いていて同期できませんでした。しばらくしてからもう一度試してください。');
    } catch (e) {
      setStatus({ state: 'error', message: messageOf(e) });
    }
  });
}

// ---- base が無いときに、どちらを残すか ----

let pendingConflict: { rev: number; data: AppData } | null = null;

export function resolveConflict(keep: 'local' | 'remote'): Promise<void> {
  return serial(async () => {
    const conflict = pendingConflict;
    pendingConflict = null;
    if (!config || !conflict) return;
    if (keep === 'remote') {
      applyRemote(conflict.data);
      synced(conflict.rev, conflict.data);
      return;
    }
    saveConfig({ ...config, rev: conflict.rev, dirty: true });
    saveBase(getSnapshot());
  }).then(() => (keep === 'local' ? syncNow() : undefined));
}

// ---- 自動で同期する ----

let pushTimer: ReturnType<typeof setTimeout> | null = null;

function onLocalChange() {
  if (applying || !config) return;
  if (!config.dirty) saveConfig({ ...config, dirty: true });
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    void syncNow();
  }, PUSH_DELAY);
}

/** アプリを開いたときに呼ぶ。変更を送り、画面に戻ったとき・表示中は 1 分ごとに受け取る。止める関数を返す */
export function startSyncEngine(): () => void {
  const unsubscribe = subscribe(onLocalChange);
  const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
  const onVisible = () => {
    if (visible() && config) void syncNow();
  };
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(onVisible, POLL_INTERVAL);
  if (config) void syncNow();
  return () => {
    unsubscribe();
    document.removeEventListener('visibilitychange', onVisible);
    clearInterval(timer);
    if (pushTimer) clearTimeout(pushTimer);
  };
}

/** 共有用のリンク（コードは # のあとに入れて、サーバーには送らない） */
export function syncLink(code: string): string {
  return `${window.location.origin}/sync#${code}`;
}

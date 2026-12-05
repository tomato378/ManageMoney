import { useEffect, useSyncExternalStore } from 'react';

import { notify } from '@/ui/dialog';

/**
 * 「未登録のレシート」：買ってすぐ撮っておいたレシートの写真。あとで写真を見ながら入力する。
 * 写真は大きいので localStorage ではなく、このブラウザの IndexedDB に保存する（外部には送らない）。
 * JSON のバックアップには含まれない。
 */

export interface PendingReceipt {
  id: string;
  /** 撮った（追加した）日時 */
  createdAt: number;
}

interface StoredReceipt extends PendingReceipt {
  image: Blob;
}

const DB_NAME = 'managemoney';
const STORE = 'receipts';
/** 保存する写真の長辺。文字が読める大きさを残しつつ容量を抑える */
const MAX_SIDE = 2000;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const request = action(db.transaction(STORE, mode).objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
  );
}

/** 長辺 2000px の JPEG にして容量を抑える（スマホの写真は 1 枚数 MB あるため） */
async function compress(file: Blob): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    return blob ?? file;
  } catch {
    return file;
  }
}

// ---- 一覧を画面に渡すための仕組み（useSyncExternalStore） ----

type Listener = () => void;
const listeners = new Set<Listener>();
let receipts: PendingReceipt[] | null = null;

async function reload() {
  try {
    const all = await run<StoredReceipt[]>('readonly', (store) => store.getAll());
    receipts = all.map(({ id, createdAt }) => ({ id, createdAt })).sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    receipts = [];
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 未登録のレシートの一覧（古い順）。読み込み中は null */
export function useReceiptInbox(): PendingReceipt[] | null {
  const list = useSyncExternalStore(subscribe, () => receipts);
  useEffect(() => {
    if (receipts === null) reload();
  }, []);
  return list;
}

export async function addReceipt(file: Blob): Promise<string | null> {
  const id = crypto.randomUUID();
  try {
    const image = await compress(file);
    await run('readwrite', (store) => store.put({ id, createdAt: Date.now(), image } satisfies StoredReceipt));
    await reload();
    return id;
  } catch (error) {
    notify('写真を保存できませんでした', String((error as Error)?.message ?? error));
    return null;
  }
}

export async function getReceiptImage(id: string): Promise<Blob | null> {
  try {
    const stored = await run<StoredReceipt | undefined>('readonly', (store) => store.get(id));
    return stored?.image ?? null;
  } catch {
    return null;
  }
}

export async function deleteReceipt(id: string) {
  await run('readwrite', (store) => store.delete(id));
  await reload();
}

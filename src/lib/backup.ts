import { migratePaymentMethods, type AppData } from '@/data/state';
import { BUILTIN_CATEGORY_IDS, DEFAULT_CATEGORIES } from './defaults';

const APP = 'managemoney';
const VERSION = 1;

interface BackupFile {
  app: typeof APP;
  version: number;
  exportedAt: string;
  data: AppData;
}

const LIST_KEYS = ['accounts', 'categories', 'transactions', 'budgets', 'goals'] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 保存データ・バックアップの中身として形が正しければ AppData に整えて返す（足りない設定は既定値で補う） */
export function normalizeData(value: unknown): AppData | null {
  if (!isObject(value)) return null;
  if (!LIST_KEYS.every((key) => Array.isArray(value[key]))) return null;
  const settings = isObject(value.settings) ? value.settings : {};
  // 「不明」「あとで記入」カテゴリが無い（前のバージョンの）データには足す
  const categories = value.categories as AppData['categories'];
  const missing = DEFAULT_CATEGORIES.filter(
    (d) => BUILTIN_CATEGORY_IDS.includes(d.id) && !categories.some((c) => c.id === d.id),
  );
  return migratePaymentMethods({
    accounts: value.accounts as AppData['accounts'],
    paymentMethods: Array.isArray(value.paymentMethods)
      ? (value.paymentMethods as AppData['paymentMethods'])
      : undefined,
    categories: missing.length > 0 ? [...categories, ...missing.map((c) => ({ ...c }))] : categories,
    transactions: value.transactions as AppData['transactions'],
    budgets: value.budgets as AppData['budgets'],
    goals: value.goals as AppData['goals'],
    subscriptions: Array.isArray(value.subscriptions) ? (value.subscriptions as AppData['subscriptions']) : undefined,
    loans: Array.isArray(value.loans) ? (value.loans as AppData['loans']) : undefined,
    reserves: Array.isArray(value.reserves) ? (value.reserves as AppData['reserves']) : undefined,
    settings: settings as Partial<AppData['settings']>,
  });
}

export function serializeBackup(data: AppData, exportedAt = new Date()): string {
  const file: BackupFile = { app: APP, version: VERSION, exportedAt: exportedAt.toISOString(), data };
  return JSON.stringify(file, null, 2);
}

export type ParseResult = { ok: true; data: AppData; exportedAt: string | null } | { ok: false; error: string };

export function parseBackup(text: string): ParseResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON ファイルとして読み込めませんでした' };
  }
  if (!isObject(json) || json.app !== APP) {
    return { ok: false, error: 'ManageMoney のバックアップファイルではありません' };
  }
  if (typeof json.version !== 'number' || json.version > VERSION) {
    return { ok: false, error: 'このバックアップは新しいバージョンのアプリで作られています' };
  }
  const data = normalizeData(json.data);
  if (!data) return { ok: false, error: 'バックアップの中身が壊れています' };
  return { ok: true, data, exportedAt: typeof json.exportedAt === 'string' ? json.exportedAt : null };
}

export function backupFileName(date: string): string {
  return `managemoney-${date}.json`;
}

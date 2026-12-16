import type { Account, AccountType, Category, PaymentMethod, Transaction, TransactionInput } from '@/types';
import { UNFILLED_CATEGORY_ID, UNFILLED_INCOME_CATEGORY_ID, UNKNOWN_CATEGORY_ID } from './defaults';
import { exactAdvanceRun, personFromMemo } from './advance';
import { guessCategoryId } from './receipt';
import { mentionsSubscription } from './subscription';

/**
 * 銀行の入出金明細・クレジットカードの利用明細の CSV を取引にする（純粋関数）。
 * 銀行・カード会社ごとに列の並びが違うので、見出しから列を推測し、画面で選び直せるようにする。
 */

// ---- 文字コードと CSV ----

/** UTF-8 として読めなければ Shift_JIS（日本の銀行・カード会社の CSV に多い）として読む */
export function decodeCsv(bytes: ArrayBuffer | Uint8Array): string {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('shift_jis').decode(data);
  }
}

/** CSV を行と列に分ける（"" で囲んだ中のカンマ・改行・"" に対応。タブ区切りも） */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = !firstLine.includes(',') && firstLine.includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        cell += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += c;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

// ---- セルの読み取り ----

function halfWidth(s: string): string {
  return s.replace(/[０-９／．－，]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[　\s]/g, '');
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function validDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** 2026/12/09・2026-12-09・2026.12.9・20261209・2026年12月9日・26/12/09 → 2026-12-09 */
export function parseDateCell(value: string): string | null {
  const s = halfWidth(value);
  let m = s.match(/^(\d{4})[/.\-年](\d{1,2})[/.\-月](\d{1,2})日?/);
  if (m) return validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/^(\d{2})[/.\-](\d{1,2})[/.\-](\d{1,2})$/);
  if (m) return validDate(2000 + Number(m[1]), Number(m[2]), Number(m[3]));
  return null;
}

/** "1,200" "¥1,200" "1200円" "-1,200" "△1,200" "(1,200)" → 円の整数（マイナスあり）。空・数字以外は null */
export function parseMoneyCell(value: string): number | null {
  let s = halfWidth(value).replace(/[¥￥円,]/g, '');
  if (s === '' || s === '-') return null;
  let negative = false;
  if (/^[-−ー△▲]/.test(s)) {
    negative = true;
    s = s.slice(1);
  } else if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s));
  return negative ? -n : n;
}

// ---- 列の推測 ----

export interface ColumnMapping {
  /** 見出しの行（無ければ -1。その次の行から明細） */
  headerRow: number;
  date: number | null;
  description: number | null;
  /** 金額が 1 つの列（カード：利用金額、銀行：プラスが入金・マイナスが出金） */
  amount: number | null;
  /** 銀行の出金・入金が別の列のとき */
  withdrawal: number | null;
  deposit: number | null;
  /** 取引後の残高（任意） */
  balance: number | null;
  /** 相手・店名（任意。PayPay の「取引先」など、内容とは別の列にあるとき） */
  counterparty: number | null;
  /** 取引方法（任意。PayPay の「PayPay残高」「クレジット VISA」「PayPayポイント」など） */
  method: number | null;
  /** 日付が年・月・日の 3 つの列に分かれているとき（PayPay銀行など） */
  dateParts?: [number, number, number] | null;
  /** 取引ごとの番号（任意。PayPay の「取引番号」。二重に取り込まないための目印） */
  ref?: number | null;
}

const DATE_HEADERS = [/利用日/, /取引日/, /取扱日/, /年月日/, /日付/, /^日$/];
const DESCRIPTION_HEADERS = [
  /利用店名|ご利用店|利用先|店名|加盟店/,
  /摘要|取引内容|取扱内容|取り扱い内容|お取引内容|内容|明細|ご利用内容/,
];
const AMOUNT_HEADERS = [/利用金額|ご利用金額/, /入出金|^金額|金額\(円\)|金額（円）|^金額/];
const WITHDRAWAL_HEADERS = /出金|引出|引き出し|お支払金額|支払金額/;
const DEPOSIT_HEADERS = /入金|預入|預け入れ|お預かり|お預り|預り/;
const BALANCE_HEADERS = /残高/;
const COUNTERPARTY_HEADERS = [/取引先|相手|送金先|振込先|振込元|依頼人/];
const METHOD_HEADERS = [/取引方法|支払方法|支払い方法|お支払方法|お支払い方法/];
const REF_HEADERS = [/^取引番号$/];

function findHeader(cells: string[], patterns: RegExp[], exclude?: RegExp): number | null {
  for (const pattern of patterns) {
    const i = cells.findIndex((c) => pattern.test(c) && !(exclude && exclude.test(c)));
    if (i >= 0) return i;
  }
  return null;
}

export function detectColumns(rows: string[][]): ColumnMapping {
  // 見出し：最初の 10 行で、日付らしい見出しと金額らしい見出しがある行
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const cells = rows[r].map(halfWidth);
    let date = findHeader(cells, DATE_HEADERS, /支払日|引落日/);
    // 「操作日(年)」「操作日(月)」「操作日(日)」のように分かれた日付
    const part = (unit: string) => cells.findIndex((c) => new RegExp(`日[(（]${unit}[)）]$`).test(c));
    const parts = [part('年'), part('月'), part('日')] as [number, number, number];
    const dateParts = date === null && parts.every((i) => i >= 0) ? parts : null;
    if (dateParts) date = dateParts[0];
    if (date === null) continue;
    const withdrawalIndex = cells.findIndex((c) => WITHDRAWAL_HEADERS.test(c) && !/入出金/.test(c));
    const depositIndex = cells.findIndex((c) => DEPOSIT_HEADERS.test(c) && !/入出金/.test(c));
    const split = withdrawalIndex >= 0 && depositIndex >= 0;
    const amount = split ? null : findHeader(cells, AMOUNT_HEADERS, /手数料|残高/);
    if (!split && amount === null) continue;
    const balance = cells.findIndex((c) => BALANCE_HEADERS.test(c));
    const description = findHeader(cells, DESCRIPTION_HEADERS);
    const counterparty = findHeader(cells, COUNTERPARTY_HEADERS);
    const method = findHeader(cells, METHOD_HEADERS);
    return {
      headerRow: r,
      date,
      description,
      amount,
      withdrawal: split ? withdrawalIndex : null,
      deposit: split ? depositIndex : null,
      balance: balance >= 0 ? balance : null,
      counterparty: counterparty !== description ? counterparty : null,
      method: method !== description && method !== counterparty ? method : null,
      dateParts,
      ref: findHeader(cells, REF_HEADERS),
    };
  }
  return guessWithoutHeader(rows);
}

/** 見出しのない CSV：日付の列・金額の列・文字の多い列を中身から推測する */
function guessWithoutHeader(rows: string[][]): ColumnMapping {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const share = (cells: string[], test: (c: string) => boolean) =>
    cells.length === 0 ? 0 : cells.filter(test).length / cells.length;
  let date: number | null = null;
  for (let c = 0; c < width && date === null; c++) {
    if (
      share(
        rows.map((r) => r[c] ?? ''),
        (v) => parseDateCell(v) !== null,
      ) >= 0.5
    )
      date = c;
  }
  const dated = date === null ? [] : rows.filter((r) => parseDateCell(r[date!] ?? '') !== null);
  let amount: number | null = null;
  let description: number | null = null;
  let bestText = 0;
  for (let c = 0; c < width; c++) {
    if (c === date) continue;
    const cells = dated.map((r) => r[c] ?? '');
    if (amount === null && share(cells, (v) => parseMoneyCell(v) !== null) >= 0.8) amount = c;
    const text = share(cells, (v) => v !== '' && parseMoneyCell(v) === null && parseDateCell(v) === null);
    if (text > bestText) {
      bestText = text;
      description = c;
    }
  }
  return {
    headerRow: -1,
    date,
    description,
    amount,
    withdrawal: null,
    deposit: null,
    balance: null,
    counterparty: null,
    method: null,
  };
}

// ---- 明細の形式（銀行・カード会社ごと） ----

/**
 * よく使う銀行・カード会社・電子マネーの CSV の形式。見出しから見分けて、
 * 画面にどの形式として読んだかを出し、取り込む口座が選ばれていなければ合う口座を選ぶ。
 * 列はどれも detectColumns で見出しから選ぶ（形式ごとの特別な読み方は detectColumns に入れる）。
 */
export interface CsvFormat {
  id: string;
  name: string;
  /** この形式の口座の種類と、名前の手がかり */
  accountTypes: AccountType[];
  accountName: RegExp;
  /** その口座が無いときに作る口座の名前（カードの明細） */
  newAccountName?: string;
  /** 1 行目のセルと見出しの行のセル（NFKC・空白なし。見出しが無ければ空）で見分ける */
  test: (first: string[], header: string[]) => boolean;
}

const hasCell = (cells: string[], pattern: RegExp) => cells.some((c) => pattern.test(c));

export const CSV_FORMATS: CsvFormat[] = [
  {
    id: 'saison',
    name: 'セゾンカードの利用明細',
    accountTypes: ['credit'],
    newAccountName: 'セゾンカード',
    accountName: /セゾン|saison/i,
    test: (first, header) => first[0] === 'カード名称' || hasCell(header, /^ご利用店名及び商品名$/),
  },
  {
    id: 'olive',
    name: 'Olive クレジット（三井住友カード）の利用明細',
    accountTypes: ['credit'],
    newAccountName: 'Olive クレジット',
    accountName: /olive|オリーブ|三井住友カード|三井住友visa|vpass/i,
    test: (first) => hasCell(first, /olive/i),
  },
  {
    id: 'smbc',
    name: '三井住友銀行の入出金明細',
    accountTypes: ['bank'],
    accountName: /三井住友|smbc/i,
    test: (_first, header) => header[0] === '年月日' && hasCell(header, /^お引出し$/),
  },
  {
    id: 'shinsei',
    name: 'SBI新生銀行の入出金明細',
    accountTypes: ['bank'],
    accountName: /新生/,
    test: (_first, header) => header[0] === '取引日' && header[1] === '摘要' && hasCell(header, /^出金金額$/),
  },
  {
    id: 'paypay',
    name: 'PayPay の取引履歴',
    accountTypes: ['other'],
    accountName: /paypay|ペイペイ/i,
    test: (_first, header) => header[0] === '取引日' && hasCell(header, /^取引番号$/),
  },
  {
    id: 'paypay-bank',
    name: 'PayPay銀行の入出金明細',
    accountTypes: ['bank'],
    accountName: /paypay|ペイペイ|ジャパンネット/i,
    test: (_first, header) => hasCell(header, /^操作日\(年\)$/),
  },
  {
    id: 'bank',
    name: '銀行の入出金明細',
    accountTypes: ['bank'],
    accountName: /$^/,
    test: (_first, header) =>
      hasCell(header, /残高/) && (hasCell(header, /出金|引出|支払/) || hasCell(header, /入出金/)),
  },
  {
    id: 'card',
    name: 'クレジットカードの利用明細',
    accountTypes: ['credit'],
    newAccountName: 'クレジットカード',
    accountName: /$^/,
    test: (_first, header) => hasCell(header, /利用日/) && hasCell(header, /利用金額/),
  },
];

/** CSV の形式（1 行目と見出しから見分ける。わからなければ null） */
export function detectFormat(rows: string[][], mapping: ColumnMapping): CsvFormat | null {
  const cells = (row: string[] | undefined) => (row ?? []).map((c) => normalize(c));
  const header = mapping.headerRow >= 0 ? cells(rows[mapping.headerRow]).map((c) => c.replace(/\s/g, '')) : [];
  const first = cells(rows[0]);
  return CSV_FORMATS.find((f) => f.test(first, header)) ?? null;
}

/** その形式の明細を取り込む口座（名前が合う口座が 1 つ、または種類が合う口座が 1 つだけのとき） */
export function guessAccount(format: CsvFormat, accounts: Account[]): Account | null {
  const candidates = accounts.filter((a) => !a.archived && format.accountTypes.includes(a.type));
  const named = candidates.filter((a) => format.accountName.test(normalize(a.name)) || format.accountName.test(a.name));
  // PayPay と PayPay銀行のように名前が似ているときは、種類で分ける
  if (named.length === 1) return named[0];
  // 「SBI新生銀行」と「SBI新生 円定期」のようなときは、定期・積立でない口座
  const ordinary = named.filter((a) => !/定期|積立/.test(a.name));
  if (ordinary.length === 1) return ordinary[0];
  return candidates.length === 1 ? candidates[0] : null;
}

/**
 * 明細に書かれた合計・請求額（読み漏れの確認用）。
 * セゾン：見出しの前の「今回ご請求額」、Olive：最後の行（日付が空で金額だけ）。
 */
export function statementTotal(rows: string[][], mapping: ColumnMapping): number | null {
  for (const row of rows.slice(0, Math.max(0, mapping.headerRow))) {
    if (/今回ご請求額|ご請求金額/.test(normalize(row[0] ?? ''))) {
      const value = parseMoneyCell(row[1] ?? '');
      if (value !== null) return value;
    }
  }
  if (mapping.headerRow < 0 && mapping.date !== null) {
    const last = rows[rows.length - 1];
    if (last && parseDateCell(last[mapping.date] ?? '') === null) {
      const values = last.map((c) => parseMoneyCell(c)).filter((v): v is number => v !== null);
      if (values.length > 0) return values[values.length - 1];
    }
  }
  return null;
}

/** 画面に出す列の名前（見出しがなければ「列1」…と 1 行目の中身） */
export function columnLabels(rows: string[][], mapping: ColumnMapping): string[] {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const header = mapping.headerRow >= 0 ? rows[mapping.headerRow] : null;
  const sample = rows[mapping.headerRow + 1] ?? [];
  return Array.from({ length: width }, (_, i) =>
    header?.[i] ? header[i] : `列${i + 1}${sample[i] ? `（${sample[i].slice(0, 8)}）` : ''}`,
  );
}

// ---- 明細の行 ----

export interface StatementRow {
  /** CSV の何行目か（0 始まり） */
  line: number;
  date: string;
  description: string;
  /** 円（正の数） */
  amount: number;
  /** out：口座からお金が出た（出金・カードの利用）、in：入った（入金・返金） */
  direction: 'out' | 'in';
  balance: number | null;
  /** 相手・店名（PayPay の「取引先」など） */
  counterparty?: string;
  /** 取引方法（PayPay の「PayPay残高」「クレジット VISA 1234」「PayPayポイント」など） */
  method?: string;
  /**
   * 二重に取り込まないための目印。PayPay は取引番号＋向き、残高のある銀行は日付・金額・向き・内容・残高、
   * カードは日付・金額・向き・内容と、同じ組み合わせの何件目か
   */
  key?: string;
}

export function readStatement(rows: string[][], mapping: ColumnMapping, accountType: Account['type']): StatementRow[] {
  if (mapping.date === null) return [];
  const result: StatementRow[] = [];
  const seen = new Map<string, number>();
  for (let line = mapping.headerRow + 1; line < rows.length; line++) {
    const cells = rows[line];
    const date = mapping.dateParts
      ? validDate(
          Number(halfWidth(cells[mapping.dateParts[0]] ?? '')),
          Number(halfWidth(cells[mapping.dateParts[1]] ?? '')),
          Number(halfWidth(cells[mapping.dateParts[2]] ?? '')),
        )
      : parseDateCell(cells[mapping.date] ?? '');
    if (!date) continue;
    let signed: number | null = null;
    if (mapping.withdrawal !== null || mapping.deposit !== null) {
      const out = mapping.withdrawal !== null ? parseMoneyCell(cells[mapping.withdrawal] ?? '') : null;
      const inn = mapping.deposit !== null ? parseMoneyCell(cells[mapping.deposit] ?? '') : null;
      if (out) signed = -Math.abs(out);
      else if (inn) signed = Math.abs(inn);
    } else if (mapping.amount !== null) {
      const value = parseMoneyCell(cells[mapping.amount] ?? '');
      // カードは利用額がプラス（マイナスは返金）、銀行はプラスが入金
      if (value !== null) signed = accountType === 'credit' ? -value : value;
    }
    if (!signed) continue;
    const description = mapping.description !== null ? (cells[mapping.description] ?? '') : '';
    const balance = mapping.balance !== null ? parseMoneyCell(cells[mapping.balance] ?? '') : null;
    const direction = signed < 0 ? 'out' : 'in';
    const ref = mapping.ref != null ? (cells[mapping.ref] ?? '').trim() : '';
    let key: string;
    if (ref && ref !== '-') {
      key = `ref:${ref}:${direction}`;
    } else {
      const base = `${date}:${Math.abs(signed)}:${direction}:${normalize(description)}${balance !== null ? `:${balance}` : ''}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      key = `${base}#${n}`;
    }
    result.push({
      line,
      date,
      description,
      amount: Math.abs(signed),
      direction,
      balance,
      key,
      counterparty: mapping.counterparty !== null ? (cells[mapping.counterparty] ?? '') : '',
      method: mapping.method !== null ? (cells[mapping.method] ?? '') : '',
    });
  }
  return result;
}

// ---- 取引にする ----

/** 日付の差（日） */
function daysBetween(a: string, b: string): number {
  return (
    Math.abs(
      Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10)) -
        Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)),
    ) / 86_400_000
  );
}

/** その口座で、行と同じ向き・同じ金額のお金の動きか */
function sameMovement(row: StatementRow, accountId: string, t: Transaction): boolean {
  if (t.amount !== row.amount) return false;
  const out = (t.kind === 'expense' || t.kind === 'transfer') && t.accountId === accountId;
  const inn =
    (t.kind === 'income' && t.accountId === accountId) || (t.kind === 'transfer' && t.toAccountId === accountId);
  return row.direction === 'out' ? out : inn;
}

/**
 * その口座で、同じ金額・同じ向きのお金の動きがすでに記録されているか（手入力・自動の引き落とし）。
 * toleranceDays 日までの日付のずれは許し（デビットの反映遅れなど）、いちばん近い日付のものを返す。
 */
export function findDuplicate(
  row: StatementRow,
  accountId: string,
  transactions: Transaction[],
  used: Set<string> = new Set(),
  toleranceDays = 0,
): Transaction | null {
  let best: Transaction | null = null;
  let bestDays = Infinity;
  for (const t of transactions) {
    if (used.has(t.id) || !sameMovement(row, accountId, t)) continue;
    const days = daysBetween(t.date, row.date);
    if (days <= toleranceDays && days < bestDays) {
      best = t;
      bestDays = days;
    }
  }
  return best;
}

/** 照合で許す日付のずれ（日） */
export const MATCH_TOLERANCE_DAYS = 3;

/** 取り込んだ取引に付ける、二重に取り込まないための目印（口座ごと） */
export function importKeyOf(accountId: string, row: StatementRow): string | null {
  return row.key ? `${accountId}|${row.key}` : null;
}

/**
 * 明細の各行を、アプリの記録と突き合わせる（1 つの取引は 1 行にだけ当てる）。
 * まず前に取り込んだときの目印（取引番号など）、次に同じ日付どうし、最後に ±3 日までのずれで当てる。行番号 → 当たった取引。
 */
export function matchStatement(
  rows: StatementRow[],
  accountId: string,
  transactions: Transaction[],
): Map<number, Transaction> {
  const matched = new Map<number, Transaction>();
  const used = new Set<string>();
  const byKey = new Map(transactions.filter((t) => t.importKey).map((t) => [t.importKey!, t]));
  for (const row of rows) {
    const key = importKeyOf(accountId, row);
    const hit = key ? byKey.get(key) : undefined;
    if (!hit || used.has(hit.id)) continue;
    matched.set(row.line, hit);
    used.add(hit.id);
  }
  for (const tolerance of [0, MATCH_TOLERANCE_DAYS]) {
    for (const row of rows) {
      if (matched.has(row.line)) continue;
      // この口座の明細から前に取り込んだ別の行（目印が違う）には当てない。
      // ほかの口座の明細から入った記録（PayPay の明細から入れたカードの支出、まとめた資金移動など）には当てる
      const own = `${accountId}|`;
      const candidates = transactions.filter(
        (t) => !t.importKey || !t.importKey.startsWith(own) || t.importKey === importKeyOf(accountId, row),
      );
      const hit = findDuplicate(row, accountId, candidates, used, tolerance);
      if (!hit) continue;
      matched.set(row.line, hit);
      used.add(hit.id);
    }
  }
  return matched;
}

/** 明細の期間にあるのに、明細のどの行にも当たらなかったアプリの記録（その口座のお金が動く取引） */
export function unmatchedRecords(
  rows: StatementRow[],
  accountId: string,
  transactions: Transaction[],
  matched: Map<number, Transaction>,
): Transaction[] {
  if (rows.length === 0) return [];
  const dates = rows.map((r) => r.date).sort();
  const [first, last] = [dates[0], dates[dates.length - 1]];
  const ids = new Set([...matched.values()].map((t) => t.id));
  return transactions
    .filter((t) => (t.accountId === accountId || t.toAccountId === accountId) && t.date >= first && t.date <= last)
    .filter((t) => !ids.has(t.id))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const ATM = /ATM|カードシュッキン|カード出金|引出|ヒキダシ|^カード /i;
const ATM_DEPOSIT = /ATM.*入金|現金入金|カード入金/;
const SALARY = /給与|給料|賞与|キュウヨ|ショウヨ|SALARY/i;
/** 内容が「支払い」だけのときは、相手（店名）だけをメモにする */
const PAYMENT_WORDS = /^(支払い?|お支払い?|利用|ご利用|お買い?物|購入)$/;
const CARD_METHOD = /クレジット|VISA|Master|JCB|AMEX|American|Diners|カード|あと払い/i;
const POINT_METHOD = /ポイント/;
const CHARGE = /チャージ/;
const CARD_BILL = /カード請求|カードの請求|カード利用代金/;
const FEE = /手数料/;
const TAX = /^(国税|地方税|住民税|所得税)$/;
const INTEREST = /利息/;
const TIME_DEPOSIT = /満期|定期/;
/**
 * 銀行の明細に出るカード会社の引き落とし（クレジット支払い）。
 * text：明細の内容（NFKC・長音をそろえたもの）、card：カードの口座の名前、name：口座が無いときに作るカードの名前
 */
export const CARD_COMPANIES: { text: RegExp; card: RegExp; name: string }[] = [
  { text: /^セゾン$|クレデ[ィイ]セゾン|セゾンカード/, card: /セゾン|saison/i, name: 'セゾンカード' },
  {
    text: /^ミツイスミトモカード|^smbcカード|三井住友カード/i,
    card: /olive|オリーブ|三井住友カード|三井住友visa|vpass/i,
    name: '三井住友カード',
  },
  { text: /ラクテンカード|楽天カード/, card: /楽天カード|rakuten/i, name: '楽天カード' },
  { text: /ペイペイカード|paypayカード|ヤフーカード/i, card: /paypayカード|ペイペイカード/i, name: 'PayPayカード' },
  { text: /^jcb|ジエーシービー|ジェーシービー/i, card: /jcb/i, name: 'JCBカード' },
  { text: /イオンクレジツト|イオンクレジット|イオンカード/, card: /イオン|aeon/i, name: 'イオンカード' },
  { text: /エポス/, card: /エポス|epos/i, name: 'エポスカード' },
  { text: /ビユーカード|ビューカード/, card: /ビュー|view/i, name: 'ビューカード' },
  {
    text: /アメリカンエキスプレス|アメリカン・エキスプレス|amex|アメツクス|アメックス/i,
    card: /アメックス|amex|アメリカン/i,
    name: 'アメックス',
  },
  { text: /^オリコ|orico/i, card: /オリコ|orico/i, name: 'オリコカード' },
  { text: /ニコス|nicos|mufgカード/i, card: /ニコス|nicos|mufg|三菱ufj/i, name: '三菱UFJカード' },
  { text: /^ユーシーカード|^ucカード/i, card: /^uc|ucカード/i, name: 'UCカード' },
  { text: /ジヤツクス|ジャックス|jaccs/i, card: /ジャックス|jaccs/i, name: 'ジャックス' },
  { text: /アプラス|aplus/i, card: /アプラス|aplus/i, name: 'アプラス' },
  { text: /セデイナ|セディナ|cedyna/i, card: /セディナ|cedyna/i, name: 'セディナ' },
  { text: /ライフカード/, card: /ライフカード|lifeカード/i, name: 'ライフカード' },
  { text: /ドコモカード|^dカード/i, card: /dカード|ドコモ/i, name: 'dカード' },
];

/** 銀行の明細の出金の内容から、引き落としたカード会社（クレジット支払い）。わからなければ null */
export function cardCompanyOf(description: string): (typeof CARD_COMPANIES)[number] | null {
  const t = cleanText(description).replace(/[-ｰ]/g, 'ー').replace(/\s/g, '');
  return CARD_COMPANIES.find((c) => c.text.test(t)) ?? null;
}

/** カードの明細の合計と照らし合わせる、銀行からのクレジット支払いを探す期間（明細の最後の利用日から何日後まで） */
export const CARD_PAYMENT_WINDOW_DAYS = 75;

export interface CardPaymentCheck {
  /** 明細の請求額（無ければ読み取った行の合計） */
  total: number;
  /** 照らし合わせたクレジット支払い（銀行 → このカード） */
  payment: Transaction | null;
  matched: boolean;
}

/**
 * カードの明細の合計と、銀行の明細から取り込んだクレジット支払いを照らし合わせる。
 * 明細の期間〜最後の利用日の 75 日後までの支払いで、同じ額のものがあれば「合っている」。
 * 無ければ、最後の利用日より後でいちばん近い支払いと比べる（無ければ payment は null）
 */
export function checkCardPayment(
  rows: StatementRow[],
  statedTotal: number | null,
  card: Account,
  transactions: Transaction[],
  accounts: Account[],
): CardPaymentCheck | null {
  if (card.type !== 'credit' || rows.length === 0) return null;
  const total = statedTotal ?? rows.reduce((t, r) => t + (r.direction === 'out' ? r.amount : -r.amount), 0);
  const dates = rows.map((r) => r.date).sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  const typeOf = (id: string | null) => accounts.find((a) => a.id === id)?.type;
  const payments = transactions
    .filter(
      (t) =>
        t.kind === 'transfer' &&
        t.toAccountId === card.id &&
        typeOf(t.accountId) !== 'credit' &&
        t.date >= first &&
        daysBetween(t.date, last) <= CARD_PAYMENT_WINDOW_DAYS,
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const same = payments.find((t) => t.amount === total);
  if (same) return { total, payment: same, matched: true };
  const after = payments.find((t) => t.date > last) ?? null;
  return { total, payment: after, matched: false };
}

/** 新しく作るカードの口座の仮の ID（取り込むときに本当の ID にする） */
export const NEW_CARD_PREFIX = 'new-card:';

/**
 * 銀行の明細にクレジット支払いがあるのに、アプリにそのカードの口座が無いカード会社。
 * 取り込むときにカードの口座を作り、クレジット支払い（銀行 → カードの資金移動）にする。収支には入らない
 */
export function missingCardAccounts(rows: StatementRow[], account: Account, accounts: Account[]): Account[] {
  if (account.type === 'credit') return [];
  const cards = accounts.filter((a) => a.type === 'credit' && !a.archived);
  const result: Account[] = [];
  for (const row of rows) {
    if (row.direction !== 'out') continue;
    const company = cardCompanyOf(row.description);
    if (!company) continue;
    if (cards.some((a) => company.card.test(a.name) || company.card.test(normalize(a.name)))) continue;
    if (result.some((a) => a.name === company.name)) continue;
    result.push({
      id: `${NEW_CARD_PREFIX}${company.name}`,
      name: company.name,
      type: 'credit',
      balance: 0,
      sortOrder: 1000 + result.length,
      archived: false,
    });
  }
  return result;
}
/**
 * 決まった店の明細の書き方（明細ごとに書き方が違っても、店の名前で当てる）。
 * memo：メモ、categoryId：カテゴリ、advance：立替にする（あとでまとめて返してもらう）
 */
export const STORE_RULES: { test: RegExp; memo: string; categoryId: string; advance: boolean; keepMemo?: boolean }[] = [
  // 銀座スエヒロ TCU横浜キャンパス（大学の食堂の朝食。1 週間分を PayPay でまとめて返してもらう）
  { test: /スエヒロ|suehiro/i, memo: '大学朝食', categoryId: 'food', advance: true },
  // 東京都市大学 横浜キャンパスの食堂（セゾンカードの明細の「トウキヨウトシダイガク ヨコハ」。自分の昼ごはん）
  { test: /トウキ[ヨョ]ウトシダイガク/, memo: '大学ランチ', categoryId: 'food', advance: false },
  // ファミリーマート（セゾンカードの明細は半角カナの「ﾌｱﾐﾘｰﾏｰﾄ」＋店舗名で、「ファ」を「フア」と書く）。手で書いたメモは直さない
  {
    test: /フ[アァ]ミリーマート|ファミマ|familymart/,
    memo: 'ファミリーマート',
    categoryId: 'food',
    advance: false,
    keepMemo: true,
  },
];

/** 明細の内容に当てはまる、決まった店の書き方 */
export function storeRule(text: string): (typeof STORE_RULES)[number] | null {
  const t = normalize(text);
  return STORE_RULES.find((r) => r.test.test(t)) ?? null;
}

/**
 * 立替にする店（大学朝食など）の立替を、まとめて返してもらった入金（PayPay の「受け取った」など）。
 * 受け取った額とちょうど同じになる、続いた日付のまだ回収していない立替があれば、その回収にする。
 * used：同じ取り込みのほかの行でつないだ立替（二重につながない）
 */
export function groupReimbursement(
  row: StatementRow,
  input: TransactionInput,
  transactions: Transaction[],
  used: Set<string>,
): TransactionInput | null {
  if (row.direction !== 'in' || input.kind !== 'income' || input.reimbursement) return null;
  for (const rule of STORE_RULES) {
    if (!rule.advance) continue;
    const run = exactAdvanceRun(transactions, rule.memo, row.date, row.amount, used);
    if (!run) continue;
    const person = personFromMemo(input.memo);
    return {
      ...input,
      categoryId: null,
      memo: `立替の回収：${rule.memo} ${run.length} 件${person ? `（${person}）` : ''}`,
      reimbursement: {
        advanceId: run[0].id,
        person,
        split: run.map((t) => ({ advanceId: t.id, amount: t.amount })),
      },
    };
  }
  return null;
}

/** 2 つの口座の間のお金の動き（自分あての送金・チャージ・振替）らしい内容 */
const TRANSFER_HINT = /ことら|^CT |振込|振替|送金|チャージ|paypay/i;

/** 名前の比べ方をそろえる（全角・半角、大文字・小文字、空白） */
function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

/**
 * 明細の文字を読みやすくそろえる：全角英数・半角カナ（NFKC）、長音の揺れ（― ‐ → ー）、空白。
 * カード会社の明細はカタカナの後ろの長音を「-」で書くので「ー」に直す（cardStyle）。
 */
export function cleanText(text: string, cardStyle = false): string {
  let t = text
    .normalize('NFKC')
    .replace(/[―‐‑–—]/g, 'ー')
    .replace(/\s+/g, ' ')
    .trim();
  if (cardStyle) t = t.replace(/([ァ-ヶー])-/g, '$1ー');
  return t;
}

/**
 * 明細の行のメモ。
 * - 内容と相手（PayPay の「取引内容」と「取引先」）を合わせる：「送った金額」＋「山田」→「送った：山田」、「支払い」＋店名 → 店名
 * - QUICPay の「QP/」、Olive デビットの「V123456 店名／iD」（店名なしは「デビット払い」）、振込の相手先の末尾の番号を外す
 */
export function rowMemo(row: Pick<StatementRow, 'description' | 'counterparty'>, accountType?: AccountType): string {
  const rule = storeRule(`${row.description} ${row.counterparty ?? ''}`);
  if (rule) return rule.memo;
  let description = cleanText(row.description, accountType === 'credit').replace(/^QP\//i, '');
  const debit = description.match(/^V\d{4,}(?: (.+?))?(?: ?\/ ?iD)?$/i);
  if (debit) description = debit[1]?.trim() || 'デビット払い';
  description = description.replace(/^(振込 .*?\D)\d{5,}$/, '$1');
  const who = cleanText(row.counterparty ?? '');
  if (!who) return description;
  if (!description || PAYMENT_WORDS.test(description)) return who;
  return `${description.replace(/金額$/, '')}：${who}`;
}

/** 内容と相手の文字（カテゴリの推測用。そろえる前とそろえたあとの両方） */
function rowText(row: StatementRow, accountType?: AccountType): string {
  const raw = [row.description, row.counterparty ?? ''].filter(Boolean).join(' ');
  return `${raw} ${rowMemo(row, accountType)}`;
}

interface SuggestContext {
  accounts: Account[];
  categories: Category[];
  paymentMethods?: PaymentMethod[];
  /** 登録済みの取引（ことらの相手の口座を、前の資金移動から選ぶ） */
  transactions?: Transaction[];
}

/** ことら送金（自分の口座どうしのお金の移動。受け取った側の明細では「CT 名前」） */
const KOTORA = /^ことら|^CT /i;

/**
 * ことらの相手の口座：前にことらで動いた資金移動の相手（新しいものから）。
 * 無ければ、ほかの銀行口座が 1 つだけならそれ。わからなければ null（取り込む画面で選ぶ）
 */
export function kotoraPartner(account: Account, ctx: SuggestContext): Account | null {
  const live = ctx.accounts.filter((a) => !a.archived && a.id !== account.id && a.type !== 'credit');
  const past = (ctx.transactions ?? [])
    .filter(
      (t) =>
        t.kind === 'transfer' &&
        (t.accountId === account.id || t.toAccountId === account.id) &&
        KOTORA.test(cleanText(t.memo ?? '')),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  for (const t of past) {
    const partner = live.find((a) => a.id === (t.accountId === account.id ? t.toAccountId : t.accountId));
    if (partner) return partner;
  }
  const banks = live.filter((a) => a.type === 'bank');
  return banks.length === 1 ? banks[0] : null;
}

/**
 * FX 業者（XM・HFM・AXIARY など）への入金・出金。銀行の明細には、業者そのものではなく決済会社の名前で出る
 * （ネットプロックス＝XM、KS キャピタル・マスターマインドグループ＝HFM、マックスコネクト＝AXIARY など）
 */
const FX_BROKER =
  /ネ[ツッ]トプロ[ツッ]クス|K\s?S\s?キ[ヤャ]ピタル|マスタ[-ー]マインド|マ[ツッ]クスコネクト|(?<![a-z])(xm|hfm|axiary)(?![a-z])/i;
/** 出金（業者から銀行への振込）だけで見る決済会社の名前（ふつうの収入と紛れないよう、入った側だけ） */
const FX_PAYOUT = /フロンテイア|フロンティア/;

/** FX の入金・出金の明細か（out：銀行から出た＝業者への入金、in：銀行に入った＝業者からの出金） */
export function isFxRow(row: StatementRow, account: Account): boolean {
  if (account.type === 'credit') return false;
  const text = rowText(row, account.type);
  return FX_BROKER.test(text) || (row.direction === 'in' && FX_PAYOUT.test(text));
}

/** FX の資金を持つ口座：名前に「ハネウマ」「FX」「XM」「HFM」「AXIARY」などが入った、証券・その他の口座 */
export function fxAccount(account: Account, ctx: SuggestContext): Account | null {
  return accountNamed(ctx, ['securities', 'other'], /ハネウマ|FX|為替|XM|HFM|AXIARY/i, account.id);
}

/** 取引方法・相手の文字から、使ったクレジットカードの口座を探す（下4桁 → 口座の名前 → カードが 1 枚だけならそれ） */
export function findCardAccount(text: string, ctx: SuggestContext): Account | null {
  const cards = ctx.accounts.filter((a) => a.type === 'credit' && !a.archived);
  if (cards.length === 0) return null;
  const last4 = text.normalize('NFKC').match(/(\d{4})\D*$/)?.[1];
  if (last4) {
    const method = (ctx.paymentMethods ?? []).find((m) => !m.archived && m.cardLast4 === last4);
    const byMethod = cards.find((a) => a.id === method?.accountId);
    if (byMethod) return byMethod;
  }
  const t = normalize(text);
  const byName = cards.find((a) => t.includes(normalize(a.name)));
  if (byName) return byName;
  // PayPay の明細の「クレジット VISA」は PayPay カード
  if (/クレジット/.test(text)) {
    const paypayCard = cards.find((a) => /paypay|ペイペイ/i.test(normalize(a.name)));
    if (paypayCard) return paypayCard;
  }
  return cards.length === 1 ? cards[0] : null;
}

/** チャージ元の銀行（取引方法の文字に名前が入っている口座、無ければ最初の銀行） */
function findChargeSource(text: string, account: Account, ctx: SuggestContext): Account | null {
  const banks = ctx.accounts.filter((a) => a.type === 'bank' && !a.archived && a.id !== account.id);
  const t = normalize(text);
  return banks.find((a) => t.includes(normalize(a.name))) ?? banks[0] ?? null;
}

/** 名前が合う口座（その口座以外） */
function accountNamed(ctx: SuggestContext, types: AccountType[], name: RegExp, except: string): Account | null {
  return (
    ctx.accounts.find(
      (a) =>
        !a.archived && a.id !== except && types.includes(a.type) && (name.test(a.name) || name.test(normalize(a.name))),
    ) ?? null
  );
}

/** 名前が合うカテゴリ（「手数料」など、自分で作ったカテゴリも使う） */
function categoryNamed(ctx: SuggestContext, kind: 'expense' | 'income', name: RegExp): string | null {
  return ctx.categories.find((c) => c.kind === kind && name.test(c.name))?.id ?? null;
}

export type SkipReason = 'card' | 'point' | 'charge' | 'fee';

/**
 * 手数料と、その返金の行（同じ日・同じ額の手数料の出金と入金。SBI新生銀行の振込手数料など）。
 * 差し引き 0 円なので、記録しない。返金の無い手数料は記録する。
 */
export function feeRefundLines(rows: StatementRow[]): Set<number> {
  const lines = new Set<number>();
  const fees = rows.filter((r) => FEE.test(cleanText(r.description)));
  for (const out of fees) {
    if (out.direction !== 'out' || lines.has(out.line)) continue;
    const back = fees.find(
      (r) => r.direction === 'in' && !lines.has(r.line) && r.amount === out.amount && r.date === out.date,
    );
    if (!back) continue;
    lines.add(out.line);
    lines.add(back.line);
  }
  return lines;
}

/**
 * 最初は外しておく行。
 * - card・point：取り込む口座の残高が動かない（PayPay の明細の、PayPay カードで払った分やポイントの分）
 * - charge：電子マネーへのチャージ（どこからチャージしたかは、資金移動として自分で入力する）
 * - fee：手数料と、その返金（feeRefundLines。差し引き 0 円）
 */
export function skipReason(row: StatementRow, account: Account, feeRefunds?: Set<number>): SkipReason | null {
  if (feeRefunds?.has(row.line)) return 'fee';
  if (row.direction === 'in' && account.type !== 'bank' && account.type !== 'credit' && CHARGE.test(row.description)) {
    return 'charge';
  }
  const method = row.method ?? '';
  if (!method || /残高/.test(method)) return null;
  if (POINT_METHOD.test(method)) return 'point';
  if (account.type !== 'credit' && CARD_METHOD.test(method)) return 'card';
  return null;
}

/** 明細の 1 行から、取り込む取引の最初の案を作る（画面で変えられる） */
export function suggestTransaction(row: StatementRow, account: Account, ctx: SuggestContext): TransactionInput {
  const text = rowText(row, account.type);
  const clean = cleanText(row.description);
  const base = {
    amount: row.amount,
    accountId: account.id,
    toAccountId: null,
    paymentMethodId: null,
    date: row.date,
    memo: rowMemo(row, account.type),
    importKey: importKeyOf(account.id, row),
  };
  const transferTo = (to: Account) => ({ ...base, kind: 'transfer' as const, categoryId: null, toAccountId: to.id });
  const transferFrom = (from: Account) => ({
    ...base,
    kind: 'transfer' as const,
    categoryId: null,
    accountId: from.id,
    toAccountId: account.id,
  });
  const cash = ctx.accounts.find((a) => a.type === 'cash' && !a.archived && a.id !== account.id) ?? null;

  if (row.direction === 'out') {
    // カードで払った分は、そのカードの支出にする
    if (skipReason(row, account) === 'card') {
      const card = findCardAccount(row.method ?? '', ctx);
      if (card) return { ...suggestTransaction(row, card, ctx), importKey: importKeyOf(account.id, row) };
    }
    if (account.type !== 'credit' && KOTORA.test(clean)) {
      // ことら送金は、自分のほかの口座への資金移動（相手がわからなければ、取り込む画面で選ぶ）
      const partner = kotoraPartner(account, ctx);
      return partner ? transferTo(partner) : { ...base, kind: 'transfer', categoryId: null };
    }
    if (isFxRow(row, account)) {
      // FX 業者への入金は、FX の口座への資金移動（収支に入れない）
      const fx = fxAccount(account, ctx);
      if (fx) return transferTo(fx);
    }
    if (account.type !== 'credit') {
      // ATM での引き出しは、財布への資金移動（ATM の手数料は除く）
      if (cash && !FEE.test(clean) && (ATM.test(clean) || ATM.test(row.description))) return transferTo(cash);
      // カード会社の引き落とし・カードの請求の支払いは、カードへの資金移動
      const company = cardCompanyOf(row.description);
      if (company) {
        const card = accountNamed(ctx, ['credit'], company.card, account.id);
        if (card) return transferTo(card);
      }
      if (CARD_BILL.test(text)) {
        const card = findCardAccount(text, ctx);
        if (card) return transferTo(card);
      }
      // 銀行の明細の「PayPay」は PayPay へのチャージ
      if (account.type === 'bank' && /^paypay$/i.test(clean)) {
        const paypay = accountNamed(ctx, ['other', 'cash'], /paypay|ペイペイ/i, account.id);
        if (paypay) return transferTo(paypay);
      }
    }
    // 決まった店（大学朝食など）：メモ・カテゴリ・立替
    const rule = storeRule(text);
    if (rule) {
      const category = ctx.categories.some((c) => c.id === rule.categoryId) ? rule.categoryId : null;
      return {
        ...base,
        kind: 'expense',
        categoryId: category ?? guessCategoryId(text, ctx.categories),
        ...(rule.advance ? { advance: { people: [], settled: false, ownAmount: null } } : {}),
      };
    }
    const fixedCategory = FEE.test(clean)
      ? (categoryNamed(ctx, 'expense', /手数料/) ?? 'other-expense')
      : TAX.test(clean)
        ? (categoryNamed(ctx, 'expense', /税/) ?? 'other-expense')
        : null;
    // 店名からわからなければ「あとで記入」（あとでまとめて記入できる）
    const fallback =
      ctx.categories.find((c) => c.id === UNFILLED_CATEGORY_ID) ??
      ctx.categories.find((c) => c.id === UNKNOWN_CATEGORY_ID) ??
      ctx.categories.find((c) => c.kind === 'expense' && c.id === 'other-expense') ??
      null;
    return {
      ...base,
      kind: 'expense',
      categoryId:
        (fixedCategory && ctx.categories.some((c) => c.id === fixedCategory) ? fixedCategory : null) ??
        guessCategoryId(text, ctx.categories) ??
        fallback?.id ??
        null,
    };
  }

  if (account.type !== 'bank' && account.type !== 'credit' && CHARGE.test(row.description)) {
    // 電子マネー（PayPay など）へのチャージは、銀行からの資金移動
    const source = findChargeSource(`${row.method ?? ''} ${row.counterparty ?? ''}`, account, ctx);
    if (source) return transferFrom(source);
  }
  if (account.type !== 'credit' && KOTORA.test(clean)) {
    // ことら送金で受け取った（明細では「CT 名前」）：自分のほかの口座からの資金移動
    const partner = kotoraPartner(account, ctx);
    return partner
      ? transferFrom(partner)
      : { ...base, kind: 'transfer', categoryId: null, accountId: null, toAccountId: account.id };
  }
  if (isFxRow(row, account)) {
    // FX 業者からの出金は、FX の口座からの資金移動（収支に入れない）
    const fx = fxAccount(account, ctx);
    if (fx) return transferFrom(fx);
  }
  if (account.type !== 'credit') {
    // ATM での入金は、財布からの資金移動
    if (cash && ATM_DEPOSIT.test(clean)) return transferFrom(cash);
    // 定期預金の満期・解約は、定期預金からの資金移動
    if (TIME_DEPOSIT.test(clean)) {
      const deposit = accountNamed(ctx, ['bank', 'securities', 'other'], /定期/, account.id);
      if (deposit) return transferFrom(deposit);
    }
  }
  const income = ctx.categories.filter((c) => c.kind === 'income');
  const has = (id: string | null) => (id && income.some((c) => c.id === id) ? id : null);
  const fixedCategory = SALARY.test(text)
    ? has('salary')
    : INTEREST.test(clean)
      ? (has(categoryNamed(ctx, 'income', /利息/)) ?? has('other-income'))
      : FEE.test(clean)
        ? has('other-income')
        : null;
  return {
    ...base,
    memo: FEE.test(clean) ? `${base.memo}（返金）` : base.memo,
    kind: 'income',
    categoryId: fixedCategory ?? has(UNFILLED_INCOME_CATEGORY_ID) ?? has('other-income') ?? income[0]?.id ?? null,
  };
}

/**
 * 明細の行と同じお金の、ほかの口座の記録。
 * - merge：2 つの明細に同じお金が出るもの（自分あてのことら送金・チャージなど）。ほかの口座の明細から支出・収入として
 *   取り込んだ記録があれば、その 2 つの口座の間の資金移動 1 件にまとめる
 * - relink：レシートなどで財布の支出として記録したもの。明細の口座に付け替える
 * どちらも金額が同じで、日付が 3 日以内のもの。
 */
export interface LinkedRecord {
  tx: Transaction;
  /** recurring：定期の支払いの記録で、明細の金額が違う（値上げなど）。記録の金額を明細に合わせる */
  mode: 'merge' | 'relink' | 'recurring';
}

export function findLinked(
  row: StatementRow,
  account: Account,
  transactions: Transaction[],
  accounts: Account[],
  used: Set<string>,
): LinkedRecord | null {
  const typeOf = (id: string | null) => accounts.find((a) => a.id === id)?.type;
  const near = (t: Transaction) =>
    !used.has(t.id) &&
    !t.auto &&
    !t.advance &&
    !t.reimbursement &&
    t.amount === row.amount &&
    t.accountId !== account.id &&
    t.toAccountId !== account.id &&
    daysBetween(t.date, row.date) <= MATCH_TOLERANCE_DAYS;
  const clean = cleanText(row.description);
  if (account.type !== 'credit' && TRANSFER_HINT.test(clean)) {
    const other = transactions.find(
      (t) =>
        near(t) &&
        t.kind === (row.direction === 'in' ? 'expense' : 'income') &&
        ['bank', 'other', 'cash'].includes(typeOf(t.accountId) ?? '') &&
        TRANSFER_HINT.test(cleanText(t.memo)),
    );
    if (other) return { tx: other, mode: 'merge' };
  }
  if (row.direction === 'out') {
    // 定期の支払い（サブスク）の記録で、金額だけ違うもの（値上げ・為替など）。同じ口座・3 日以内・明細の内容に名前が入っている
    const text = `${row.description} ${row.counterparty ?? ''} ${rowMemo(row, account.type)}`;
    const recurring = transactions.find(
      (t) =>
        !used.has(t.id) &&
        !!t.recurring &&
        !t.importKey &&
        t.kind === 'expense' &&
        t.accountId === account.id &&
        t.amount !== row.amount &&
        daysBetween(t.date, row.date) <= MATCH_TOLERANCE_DAYS &&
        mentionsSubscription(text, { name: t.memo }),
    );
    if (recurring) return { tx: recurring, mode: 'recurring' };
    const receipt = transactions.find(
      (t) => near(t) && t.kind === 'expense' && !t.importKey && typeOf(t.accountId) === 'cash',
    );
    if (receipt) return { tx: receipt, mode: 'relink' };
  }
  return null;
}

/**
 * ほかの口座の記録とまとめるときの資金移動。
 * 日付はお金が出た側の日にする（出た側の残高の基準日より後にならないように。入った側は着いた日がそれより後になる）。
 */
export function mergedTransfer(
  input: TransactionInput,
  row: StatementRow,
  account: Account,
  other: Transaction,
): TransactionInput {
  return {
    ...input,
    date: row.direction === 'out' ? row.date : other.date,
    kind: 'transfer',
    categoryId: null,
    paymentMethodId: null,
    accountId: row.direction === 'out' ? account.id : other.accountId,
    toAccountId: row.direction === 'out' ? other.accountId : account.id,
  };
}

/**
 * 登録済みの記録を、明細の内容で直す案（もう一度取り込んだとき）。
 * - 前の取り込みでメモが内容だけ（「送った金額」など）になった記録に、相手・店名を足す。「不明」なら店名からカテゴリを選び、わからなければ「あとで記入」にする
 * - 前の取り込みで入った、最初は外す行（カード払い・ポイント・チャージ）の記録は、カードに移すか消す
 * 前の取り込みで作った記録（メモが明細の内容のまま）だけを対象にし、手で入れた記録は変えない。
 */
export interface RecordFix {
  tx: Transaction;
  row: StatementRow;
  /**
   * memo：メモ・カテゴリを直す、move：カードの口座に移す、remove：消す、mark：明細から取り込んだ印を付ける、
   * rule：決まった店（大学朝食など）のメモ・カテゴリ・立替にそろえる、
   * card：支出として入ったカードの請求（銀行の明細の引き落とし）を、クレジット支払い（カードへの資金移動）にする、
   * transfer：支出・収入として入ったことら送金・FX の入出金を、自分のほかの口座との資金移動にする
   */
  action: 'memo' | 'move' | 'remove' | 'mark' | 'rule' | 'card' | 'transfer';
  patch: Partial<TransactionInput>;
}

export function recordFixes(
  rows: StatementRow[],
  account: Account,
  matched: Map<number, Transaction>,
  transactions: Transaction[],
  ctx: SuggestContext,
): RecordFix[] {
  const fixes: RecordFix[] = [];
  const used = new Set<string>();
  const has = (id: string) => ctx.categories.some((c) => c.id === id);
  const feeRefunds = feeRefundLines(rows);
  for (const row of rows) {
    const reason = skipReason(row, account, feeRefunds);
    if (reason) {
      // 前の取り込みで、この口座の支出・収入として入った記録（メモが明細の内容のまま。手数料の返金は「（返金）」付き）
      const memos = [row.description.trim()];
      if (reason === 'fee') memos.push(rowMemo(row, account.type), `${rowMemo(row, account.type)}（返金）`);
      const tx = transactions.find(
        (t) =>
          !used.has(t.id) &&
          !t.auto &&
          t.accountId === account.id &&
          t.kind === (row.direction === 'out' ? 'expense' : 'income') &&
          t.amount === row.amount &&
          memos.includes((t.memo ?? '').trim()) &&
          daysBetween(t.date, row.date) <= MATCH_TOLERANCE_DAYS,
      );
      if (!tx) continue;
      used.add(tx.id);
      const card = reason === 'card' && tx.kind === 'expense' ? findCardAccount(row.method ?? '', ctx) : null;
      fixes.push(
        card
          ? { tx, row, action: 'move', patch: { accountId: card.id, memo: rowMemo(row, account.type) || tx.memo } }
          : { tx, row, action: 'remove', patch: {} },
      );
      continue;
    }
    const tx = matched.get(row.line);
    if (!tx || tx.auto || used.has(tx.id)) continue;
    const memo = (tx.memo ?? '').trim();
    const fromOldImport = memo === row.description.trim();
    // カードの請求（三井住友カード＝Olive・セゾンなど）が支出として入っている：クレジット支払いにする（収支に入れない）。
    // カードの明細の利用と二重に支出にならないように
    const company =
      tx.kind === 'expense' && row.direction === 'out' && account.type !== 'credit' && !tx.advance
        ? cardCompanyOf(row.description)
        : null;
    const card = company ? accountNamed(ctx, ['credit'], company.card, account.id) : null;
    if (card) {
      const patch: Partial<TransactionInput> = {
        kind: 'transfer',
        categoryId: null,
        paymentMethodId: null,
        toAccountId: card.id,
        advance: null,
        special: undefined,
      };
      if (!tx.importKey) patch.importKey = importKeyOf(account.id, row);
      const cleaned = rowMemo(row, account.type);
      if (cleaned && cleaned !== memo && (memo === '' || fromOldImport)) patch.memo = cleaned;
      used.add(tx.id);
      fixes.push({ tx, row, action: 'card', patch });
      continue;
    }
    // ことら送金が支出・収入として入っている：自分のほかの口座との資金移動にする（収支に入れない）
    const out = row.direction === 'out';
    if (
      account.type !== 'credit' &&
      tx.kind === (out ? 'expense' : 'income') &&
      !tx.advance &&
      !tx.reimbursement &&
      !tx.borrowing &&
      (KOTORA.test(cleanText(row.description)) || isFxRow(row, account))
    ) {
      const partner = KOTORA.test(cleanText(row.description))
        ? kotoraPartner(account, { ...ctx, transactions })
        : fxAccount(account, ctx);
      if (partner) {
        const patch: Partial<TransactionInput> = {
          kind: 'transfer',
          categoryId: null,
          paymentMethodId: null,
          accountId: out ? account.id : partner.id,
          toAccountId: out ? partner.id : account.id,
          special: undefined,
        };
        if (!tx.importKey) patch.importKey = importKeyOf(account.id, row);
        const cleaned = rowMemo(row, account.type);
        if (cleaned && cleaned !== memo && (memo === '' || fromOldImport)) patch.memo = cleaned;
        used.add(tx.id);
        fixes.push({ tx, row, action: 'transfer', patch });
        continue;
      }
    }
    // 決まった店（大学朝食など）：前に取り込んだ・手で入れた同じ店の記録を、メモ・カテゴリ・立替にそろえる
    const rule = tx.kind === 'expense' ? storeRule(rowText(row, account.type)) : null;
    // 手で書いたメモを守る店（keepMemo）：メモは、空か明細の文字そのまま（そろえたものも）のときだけ直す。
    // カテゴリは「あとで記入」「不明」のときだけ直す（選んだカテゴリは変えない）
    const asStatement = fromOldImport || memo === cleanText(row.description, account.type === 'credit');
    const open = !tx.categoryId || tx.categoryId === UNKNOWN_CATEGORY_ID || tx.categoryId === UNFILLED_CATEGORY_ID;
    if (
      rule &&
      (rule.keepMemo
        ? memo === '' || memo === rule.memo || asStatement || open
        : memo === '' || memo === rule.memo || fromOldImport || storeRule(memo))
    ) {
      const patch: Partial<TransactionInput> = {};
      const rewriteMemo = !rule.keepMemo || memo === '' || asStatement;
      if (rewriteMemo && memo !== rule.memo) patch.memo = rule.memo;
      if (tx.categoryId !== rule.categoryId && has(rule.categoryId) && (!rule.keepMemo || open || asStatement))
        patch.categoryId = rule.categoryId;
      if (rule.advance && !tx.advance) patch.advance = { people: [], settled: false, ownAmount: null };
      if (Object.keys(patch).length > 0) {
        used.add(tx.id);
        fixes.push({ tx, row, action: 'rule', patch });
        continue;
      }
    }
    const next = rowMemo(row, account.type);
    const memoChange = !!next && next !== memo && (memo === '' || fromOldImport);
    // 前の取り込みで入った記録（目印が無い）には、明細から取り込んだ印を付ける
    const needsKey = fromOldImport && !tx.importKey;
    if (!memoChange && !needsKey) continue;
    const patch: Partial<TransactionInput> = memoChange ? { memo: next } : {};
    if (needsKey) patch.importKey = importKeyOf(account.id, row);
    if (!memoChange) {
      used.add(tx.id);
      fixes.push({ tx, row, action: 'mark', patch });
      continue;
    }
    if (tx.kind === 'expense' && (tx.categoryId === UNKNOWN_CATEGORY_ID || tx.categoryId === null)) {
      const guessed = guessCategoryId(rowText(row, account.type), ctx.categories);
      if (guessed) patch.categoryId = guessed;
      else if (has(UNFILLED_CATEGORY_ID)) patch.categoryId = UNFILLED_CATEGORY_ID;
    } else if (tx.kind === 'income' && tx.categoryId === 'other-income' && has(UNFILLED_INCOME_CATEGORY_ID)) {
      patch.categoryId = UNFILLED_INCOME_CATEGORY_ID;
    }
    used.add(tx.id);
    fixes.push({ tx, row, action: 'memo', patch });
  }
  return fixes;
}

/**
 * いちばん新しい取引のあとの残高。新しい順に並んだ CSV もあるので、
 * 同じ日の行が複数あるときは、古い順の CSV なら最後の行、新しい順なら最初の行を使う。
 */
export function latestBalance(rows: StatementRow[]): { date: string; balance: number } | null {
  const withBalance = rows.filter((r) => r.balance !== null);
  if (withBalance.length === 0) return null;
  const newestFirst = withBalance[0].date > withBalance[withBalance.length - 1].date;
  const ordered = newestFirst ? [...withBalance].reverse() : withBalance;
  let latest = ordered[0];
  for (const row of ordered) if (row.date >= latest.date) latest = row;
  return { date: latest.date, balance: latest.balance! };
}

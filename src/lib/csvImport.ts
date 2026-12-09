import type { Account, Category, Transaction, TransactionInput } from '@/types';
import { UNKNOWN_CATEGORY_ID } from './defaults';
import { guessCategoryId } from './receipt';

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
}

const DATE_HEADERS = [/利用日/, /取引日/, /取扱日/, /年月日/, /日付/, /^日$/];
const DESCRIPTION_HEADERS = [
  /利用店名|ご利用店|利用先|店名|加盟店/,
  /摘要|取引内容|取扱内容|取り扱い内容|お取引内容|内容|明細|ご利用内容/,
];
const AMOUNT_HEADERS = [/利用金額|ご利用金額/, /入出金|^金額|金額\(円\)|金額（円）|^金額/];
const WITHDRAWAL_HEADERS = /出金|引出|引き出し|お支払金額|支払金額/;
const DEPOSIT_HEADERS = /入金|預入|預け入れ|お預かり/;
const BALANCE_HEADERS = /残高/;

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
    const date = findHeader(cells, DATE_HEADERS, /支払日|引落日/);
    if (date === null) continue;
    const withdrawalIndex = cells.findIndex((c) => WITHDRAWAL_HEADERS.test(c) && !/入出金/.test(c));
    const depositIndex = cells.findIndex((c) => DEPOSIT_HEADERS.test(c) && !/入出金/.test(c));
    const split = withdrawalIndex >= 0 && depositIndex >= 0;
    const amount = split ? null : findHeader(cells, AMOUNT_HEADERS, /手数料|残高/);
    if (!split && amount === null) continue;
    const balance = cells.findIndex((c) => BALANCE_HEADERS.test(c));
    return {
      headerRow: r,
      date,
      description: findHeader(cells, DESCRIPTION_HEADERS),
      amount,
      withdrawal: split ? withdrawalIndex : null,
      deposit: split ? depositIndex : null,
      balance: balance >= 0 ? balance : null,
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
  return { headerRow: -1, date, description, amount, withdrawal: null, deposit: null, balance: null };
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
}

export function readStatement(rows: string[][], mapping: ColumnMapping, accountType: Account['type']): StatementRow[] {
  if (mapping.date === null) return [];
  const result: StatementRow[] = [];
  for (let line = mapping.headerRow + 1; line < rows.length; line++) {
    const cells = rows[line];
    const date = parseDateCell(cells[mapping.date] ?? '');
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
    result.push({
      line,
      date,
      description: mapping.description !== null ? (cells[mapping.description] ?? '') : '',
      amount: Math.abs(signed),
      direction: signed < 0 ? 'out' : 'in',
      balance: mapping.balance !== null ? parseMoneyCell(cells[mapping.balance] ?? '') : null,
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

/**
 * 明細の各行を、アプリの記録と突き合わせる（1 つの取引は 1 行にだけ当てる）。
 * まず同じ日付どうし、次に ±3 日までのずれで当てる。行番号 → 当たった取引。
 */
export function matchStatement(
  rows: StatementRow[],
  accountId: string,
  transactions: Transaction[],
): Map<number, Transaction> {
  const matched = new Map<number, Transaction>();
  const used = new Set<string>();
  for (const tolerance of [0, MATCH_TOLERANCE_DAYS]) {
    for (const row of rows) {
      if (matched.has(row.line)) continue;
      const hit = findDuplicate(row, accountId, transactions, used, tolerance);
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

const ATM = /ATM|ＡＴＭ|カードシュッキン|カード出金|引出|ヒキダシ|ｶｰﾄﾞ/i;
const SALARY = /給与|給料|賞与|キュウヨ|ｷｭｳﾖ|ショウヨ|SALARY/i;

/** 明細の 1 行から、取り込む取引の最初の案を作る（画面で変えられる） */
export function suggestTransaction(
  row: StatementRow,
  account: Account,
  ctx: { accounts: Account[]; categories: Category[] },
): TransactionInput {
  const base = {
    amount: row.amount,
    accountId: account.id,
    toAccountId: null,
    paymentMethodId: null,
    date: row.date,
    memo: row.description,
  };
  if (row.direction === 'out') {
    const cash = ctx.accounts.find((a) => a.type === 'cash' && !a.archived && a.id !== account.id);
    // 銀行の ATM 引き出しは、財布への資金移動
    if (account.type !== 'credit' && cash && ATM.test(row.description)) {
      return { ...base, kind: 'transfer', categoryId: null, toAccountId: cash.id };
    }
    // 店名からわからなければ「不明」（あとで選べる）
    const fallback =
      ctx.categories.find((c) => c.id === UNKNOWN_CATEGORY_ID) ??
      ctx.categories.find((c) => c.kind === 'expense' && c.id === 'other-expense') ??
      null;
    return {
      ...base,
      kind: 'expense',
      categoryId: guessCategoryId(row.description, ctx.categories) ?? fallback?.id ?? null,
    };
  }
  const income = ctx.categories.filter((c) => c.kind === 'income');
  const salary = SALARY.test(row.description) ? income.find((c) => c.id === 'salary') : null;
  return {
    ...base,
    kind: 'income',
    categoryId: salary?.id ?? income.find((c) => c.id === 'other-income')?.id ?? income[0]?.id ?? null,
  };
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

import type { Category } from '@/types';
import { addDays, toDateString } from './date';

/**
 * レシートの文字認識（OCR）結果から合計額・日付・店名を取り出す。
 * OCR は「合 計 ￥ 1, 234」のように空白や全角が混じるので、行ごとに整えてから探す。
 */

export interface ReceiptFields {
  amount: number | null;
  /** YYYY-MM-DD */
  date: string | null;
  storeName: string | null;
}

const MAX_AMOUNT = 10_000_000;

/** 全角→半角、日本語の文字間や数字の間の余計な空白を詰める */
export function normalizeLine(line: string): string {
  return line
    .normalize('NFKC')
    .replace(/\\/g, '¥')
    .replace(/(?<=[^\x00-\x7F¥])\s+(?=[^\x00-\x7F¥])/g, '')
    .replace(/(?<=\d)\s*([,.])\s*(?=\d{3}(?!\d))/g, '$1')
    .replace(/(?<=¥)\s+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(normalizeLine)
    .filter((l) => l.length > 0);
}

/** 行の中の金額らしい数（右端のもの）。点数・パーセント・時刻は除く */
function amountIn(line: string): number | null {
  const cleaned = line
    .replace(/\d+\s*点/g, '')
    .replace(/\d+(\.\d+)?\s*%/g, '')
    .replace(/\d{1,2}:\d{2}/g, '');
  const matches = cleaned.match(/\d{1,3}(?:[,.]\d{3})+|\d+/g);
  if (!matches) return null;
  const value = Number(matches[matches.length - 1].replace(/[,.]/g, ''));
  return value > 0 && value <= MAX_AMOUNT ? value : null;
}

const TOTAL_KEYWORDS = ['合計', 'お買上', 'お買い上げ', 'お会計', 'ご請求', '総計', '現計', 'お支払', '支払金額'];
const SUBTOTAL_KEYWORDS = ['小計'];
/** 合計と書いてあっても合計額ではない行（お預り・お釣り・税の内訳など） */
const EXCLUDE_KEYWORDS = ['預', '釣', '対象', '消費税', '税額', 'ポイント', '値引', '割引'];

function compact(line: string): string {
  return line.replace(/\s+/g, '');
}

function isExcluded(line: string): boolean {
  const c = compact(line);
  return EXCLUDE_KEYWORDS.some((k) => c.includes(k));
}

function amountForKeywords(lines: string[], keywords: string[]): number | null {
  const found: number[] = [];
  lines.forEach((line, i) => {
    const c = compact(line);
    if (!keywords.some((k) => c.includes(k)) || isExcluded(line)) return;
    // 金額が次の行に分かれて読まれることがある
    const value = amountIn(line) ?? (lines[i + 1] && !isExcluded(lines[i + 1]) ? amountIn(lines[i + 1]) : null);
    if (value !== null) found.push(value);
  });
  return found.length > 0 ? Math.max(...found) : null;
}

export function findTotal(lines: string[]): number | null {
  const total = amountForKeywords(lines, TOTAL_KEYWORDS) ?? amountForKeywords(lines, SUBTOTAL_KEYWORDS);
  if (total !== null) return total;
  // 合計の行が読めなかったときは、¥ か 円 が付いた金額のうち最大のもの
  const marked = lines
    .filter((l) => /¥|円/.test(l) && !isExcluded(l))
    .map(amountIn)
    .filter((v): v is number => v !== null);
  return marked.length > 0 ? Math.max(...marked) : null;
}

function validDate(y: number, m: number, d: number, today: string): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1) return null;
  const value = toDateString(date);
  // 未来の日付や 2 年以上前は読み間違いとみなす
  if (value > addDays(today, 1) || value < addDays(today, -730)) return null;
  return value;
}

export function findDate(lines: string[], today: string): string | null {
  // 日付と時刻がつながらないよう、空白は詰めずに \s* で許す
  for (const c of lines) {
    let m = c.match(/(20\d{2})\s*[年/\-.]\s*(\d{1,2})\s*[月/\-.]\s*(\d{1,2})(?!\d)/);
    if (m) {
      const value = validDate(+m[1], +m[2], +m[3], today);
      if (value) return value;
    }
    m = c.match(/令和\s*(\d{1,2}|元)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (m) {
      const value = validDate(2018 + (m[1] === '元' ? 1 : +m[1]), +m[2], +m[3], today);
      if (value) return value;
    }
    m = c.match(/(?<!\d)(\d{2})[/.\-](\d{1,2})[/.\-](\d{1,2})(?!\d)/);
    if (m) {
      const value = validDate(2000 + +m[1], +m[2], +m[3], today);
      if (value) return value;
    }
    m = c.match(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (m) {
      const year = +today.slice(0, 4);
      const value = validDate(year, +m[1], +m[2], today) ?? validDate(year - 1, +m[1], +m[2], today);
      if (value) return value;
    }
  }
  return null;
}

const NOT_STORE_NAME = [
  '領収',
  'レシート',
  'TEL',
  'Tel',
  'tel',
  '電話',
  '〒',
  'No.',
  '登録番号',
  'http',
  'www',
  '様',
  'ありがとう',
  'いらっしゃい',
  'またのご来店',
];

export function findStoreName(lines: string[]): string | null {
  for (const line of lines.slice(0, 6)) {
    const c = compact(line);
    const letters = c.match(/[A-Za-z぀-ヿ一-鿿]/g)?.length ?? 0;
    const digits = c.match(/\d/g)?.length ?? 0;
    if (letters < 2 || digits > letters / 2) continue;
    if (NOT_STORE_NAME.some((k) => c.includes(k))) continue;
    if (/¥|円|合計|小計/.test(c)) continue;
    const name = line.replace(/^[^A-Za-z0-9぀-ヿ一-鿿]+|[^A-Za-z0-9぀-ヿ一-鿿)）]+$/g, '');
    if (name.length >= 2) return name.slice(0, 30);
  }
  return null;
}

export function parseReceipt(text: string, today: string): ReceiptFields {
  const lines = linesOf(text);
  return { amount: findTotal(lines), date: findDate(lines, today), storeName: findStoreName(lines) };
}

export interface ReceiptItem {
  name: string;
  price: number;
}

/** 品目の行ではないもの（合計・税・お預りなど、または店の情報） */
const NOT_ITEM_KEYWORDS = [...TOTAL_KEYWORDS, ...SUBTOTAL_KEYWORDS, '税', '現金', 'クレジット', '電子マネー', 'TEL'];

/** 品名の前後につく商品コード・軽減税率の印・個数などを取り除く */
function cleanItemName(name: string): string {
  return name
    .replace(/^[\s\d\-*#・.※★軽]+(?=\D)/, '')
    .replace(/[\s¥@]*$/, '')
    .replace(/\s*[x×X*]\s*\d+$/, '')
    .replace(/\s*\d+\s*(個|点|コ|本|袋)$/, '')
    .replace(/[\s※*軽]+$/, '')
    .trim();
}

/** 「品名 ... ¥値段」の行から品目を取り出す（最大 10 件、同じ品名はまとめる） */
export function findItems(lines: string[]): ReceiptItem[] {
  const items: ReceiptItem[] = [];
  for (const line of lines) {
    const c = compact(line);
    if (NOT_ITEM_KEYWORDS.some((k) => c.includes(k)) || isExcluded(line)) continue;
    const m = line.match(/^(.*?)[\s¥]*(\d{1,3}(?:,\d{3})+|\d+)\s*円?\s*$/);
    if (!m) continue;
    const price = Number(m[2].replace(/,/g, ''));
    const name = cleanItemName(m[1]);
    // 個数だけの行（「2個 x 単158」）や数字だけの行は品目にしない。「卵」「米」のような1文字の品名は残す
    const rest = name.replace(/[個点単]/g, '');
    const japanese = rest.match(/[぀-ヿ一-鿿]/g)?.length ?? 0;
    const latin = rest.match(/[A-Za-z]/g)?.length ?? 0;
    if ((japanese < 1 && latin < 2) || price <= 0 || price > MAX_AMOUNT) continue;
    if (!items.some((i) => i.name === name)) items.push({ name, price });
    if (items.length >= 10) break;
  }
  return items;
}

/** メモ用に「店名：品目1、品目2…」を作る。長いときは入るだけ並べて「ほか N 点」 */
export function buildMemo(storeName: string | null, items: string[], maxLength = 80): string {
  const head = storeName ? `${storeName}：` : '';
  if (items.length === 0) return storeName ?? '';
  for (let count = items.length; count > 0; count--) {
    const rest = items.length - count;
    const body = items.slice(0, count).join('、') + (rest > 0 ? `ほか${rest}点` : '');
    if ((head + body).length <= maxLength || count === 1) return head + body;
  }
  return head;
}

export interface ReceiptPhotos {
  /** お店の名前（と日付）を写した写真の文字 */
  store?: string;
  /** 品目と値段を写した写真の文字 */
  items?: string;
  /** 合計の行を写した写真の文字 */
  total?: string;
}

export interface ReceiptPartsResult extends ReceiptFields {
  items: ReceiptItem[];
}

/** 部分ごとに撮った写真の文字を合わせて、合計額・日付・店名・品目を出す */
export function parseReceiptParts(photos: ReceiptPhotos, today: string): ReceiptPartsResult {
  const storeLines = linesOf(photos.store ?? '');
  const itemLines = linesOf(photos.items ?? '');
  const totalLines = linesOf(photos.total ?? '');
  const items = findItems(itemLines);
  // 合計は合計の写真から。なければ品目の写真の「合計」の行、それもなければ品目の値段の合計
  const amount =
    findTotal(totalLines) ??
    amountForKeywords(itemLines, TOTAL_KEYWORDS) ??
    (items.length > 0 ? items.reduce((sum, i) => sum + i.price, 0) : null);
  return {
    amount,
    date: findDate([...storeLines, ...totalLines, ...itemLines], today),
    storeName: findStoreName(storeLines),
    items,
  };
}

/** キーワード → 既定のカテゴリ ID。上から順に調べる（調剤薬局は「医療」、ほかの薬局は「日用品」など） */
const CATEGORY_RULES: { categoryId: string; keywords: string[] }[] = [
  { categoryId: 'medical', keywords: ['病院', 'クリニック', '医院', '歯科', '調剤', '処方', '診療'] },
  {
    categoryId: 'transport',
    keywords: [
      'タクシー',
      'JR',
      '鉄道',
      '乗車',
      '運賃',
      'ガソリン',
      'ENEOS',
      'エネオス',
      '出光',
      'コスモ石油',
      '駐車',
      'パーキング',
    ],
  },
  {
    categoryId: 'daily',
    keywords: [
      'ドラッグ',
      'マツモトキヨシ',
      'マツキヨ',
      'ウエルシア',
      'ツルハ',
      '薬局',
      'ダイソー',
      'DAISO',
      'セリア',
      'キャンドゥ',
      '無印良品',
      'ニトリ',
      'ホームセンター',
      'カインズ',
      'コーナン',
      '洗剤',
      'ティッシュ',
      'トイレットペーパー',
    ],
  },
  { categoryId: 'clothes', keywords: ['ユニクロ', 'UNIQLO', 'GU', 'しまむら', 'ZARA', 'H&M', 'ABC-MART'] },
  {
    categoryId: 'hobby',
    keywords: ['書店', 'ブックオフ', 'BOOKOFF', 'TSUTAYA', '映画', 'シネマ', 'ゲーム', 'カラオケ', 'アニメイト'],
  },
  {
    categoryId: 'food',
    keywords: [
      'スーパー',
      'イオン',
      'AEON',
      'イトーヨーカドー',
      '西友',
      'マルエツ',
      'オーケー',
      'セブン-イレブン',
      'セブンイレブン',
      'ローソン',
      'LAWSON',
      'ファミリーマート',
      'FamilyMart',
      'ミニストップ',
      'マクドナルド',
      'McDonald',
      'スターバックス',
      'STARBUCKS',
      'ドトール',
      'すき家',
      '吉野家',
      '松屋',
      'ガスト',
      'サイゼリヤ',
      '食堂',
      '弁当',
      '食品',
      'レストラン',
      'カフェ',
      'ベーカリー',
      'おにぎり',
      '惣菜',
    ],
  },
];

function containsKeyword(text: string, keyword: string): boolean {
  // 英字の短いキーワード（GU・JR など）は単語として一致したときだけ
  if (/^[A-Za-z&-]+$/.test(keyword)) {
    return new RegExp(`(^|[^A-Za-z])${keyword.replace(/[-&]/g, '\\$&')}([^A-Za-z]|$)`, 'i').test(text);
  }
  return text.includes(keyword);
}

/** レシートの文字からカテゴリを推測する。ユーザーのカテゴリにない ID は返さない */
export function guessCategoryId(text: string, categories: Pick<Category, 'id' | 'kind'>[]): string | null {
  const normalized = linesOf(text).map(compact).join('\n');
  for (const rule of CATEGORY_RULES) {
    if (!categories.some((c) => c.id === rule.categoryId && c.kind === 'expense')) continue;
    if (rule.keywords.some((k) => containsKeyword(normalized, k))) return rule.categoryId;
  }
  return null;
}

import type { Category, PaymentMethod } from '@/types';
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
  /** 支払い方法（クレジット・カード番号・お預りなど）を写した写真の文字 */
  payment?: string;
}

export interface ReceiptPartsResult extends ReceiptFields {
  items: ReceiptItem[];
  payment: PaymentInfo;
}

/** 部分ごとに撮った写真の文字を合わせて、合計額・日付・店名・品目を出す */
export function parseReceiptParts(photos: ReceiptPhotos, today: string): ReceiptPartsResult {
  const storeLines = linesOf(photos.store ?? '');
  const itemLines = linesOf(photos.items ?? '');
  const totalLines = linesOf(photos.total ?? '');
  const paymentLines = linesOf(photos.payment ?? '');
  const items = findItems(itemLines);
  // 合計は合計の写真から。なければ品目の写真の「合計」の行、それもなければ品目の値段の合計
  const amount =
    findTotal(totalLines) ??
    amountForKeywords(itemLines, TOTAL_KEYWORDS) ??
    amountForKeywords(paymentLines, TOTAL_KEYWORDS) ??
    (items.length > 0 ? items.reduce((sum, i) => sum + i.price, 0) : null);
  return {
    amount,
    date: findDate([...storeLines, ...totalLines, ...paymentLines, ...itemLines], today),
    storeName: findStoreName(storeLines),
    items,
    // 支払いの部分は合計のすぐ下に印字されることが多いので、合計の写真も一緒に見る
    payment: findPayment([...paymentLines, ...totalLines]),
  };
}

/** レシート・話した内容から分かる支払いの種類（登録した「支払い方法」とは別） */
export type PaymentKind = 'cash' | 'credit' | 'debit' | 'emoney' | 'qr';

export interface PaymentInfo {
  method: PaymentKind | null;
  /** カード番号の下4桁（「****-****-****-1234」などから） */
  cardLast4: string | null;
  /** VISA・PayPay・Suica など、レシートに書かれていた支払いの名前 */
  brand: string | null;
}

/** 支払い方法ごとのキーワード。上から順に調べる（「デビット」は「カード」より先に見る） */
const PAYMENT_RULES: { method: PaymentKind; keywords: string[] }[] = [
  { method: 'debit', keywords: ['デビット', 'DEBIT'] },
  {
    method: 'qr',
    keywords: ['PayPay', '楽天ペイ', 'd払い', 'au PAY', 'auPAY', 'メルペイ', 'LINE Pay', 'LINEPay', 'Alipay', 'WeChat'],
  },
  {
    method: 'emoney',
    keywords: ['Suica', 'PASMO', 'ICOCA', 'nanaco', 'WAON', '楽天Edy', 'Edy', 'QUICPay', 'iD', '交通系', '電子マネー'],
  },
  {
    method: 'credit',
    keywords: [
      'クレジット',
      'CREDIT',
      'VISA',
      'Mastercard',
      'MasterCard',
      'MASTER',
      'JCB',
      'AMEX',
      'American Express',
      'アメックス',
      'Diners',
      'ダイナース',
      '銀聯',
      'UnionPay',
    ],
  },
  { method: 'cash', keywords: ['現金', 'お預', '預り', 'お釣', '釣銭'] },
];

/** 支払い方法を表すだけで、ブランド名ではない言葉 */
const GENERIC_PAYMENT_WORDS = ['クレジット', 'CREDIT', 'デビット', 'DEBIT', '電子マネー', '交通系'];

/** マスクされたカード番号（****-****-****-1234、XXXX1234、************1234 など）の下4桁 */
function findCardLast4(lines: string[]): string | null {
  const compacted = lines.map((line) => compact(line).replace(/[＊●・]/g, '*'));
  // 「末尾:1234」のようにはっきり書かれたもの（数字だけで読み直した結果を含む）を優先する
  for (const c of compacted) {
    const labeled = c.match(/(?:下4桁|末尾|下四桁)[:：]?(\d{4})(?!\d)/);
    if (labeled) return labeled[1];
  }
  for (const c of compacted) {
    const masked = c.match(/(?:[*xX#]{2,}[-]?)+(\d{4})(?!\d)/);
    if (masked) return masked[1];
  }
  return null;
}

/** カード番号を読み直す目印の行（「カード番号」「会員番号」や ****・XXXX のある行）か */
export function isCardNumberLine(text: string): boolean {
  const c = compact(normalizeLine(text));
  // 承認番号・伝票番号など、カード番号ではない番号の行は除く
  if (/承認|伝票|端末|取引|登録|電話|TEL|レシート|有効期限/i.test(c)) return false;
  return /カード番号|会員番号|カードNo|CARDNO|カード|[*xX]{4,}/i.test(c);
}

/**
 * 数字だけを読む設定で読み直したカード番号の行から、末尾の4桁を取り出す。
 * 「****」は読み飛ばされることが多いので、行末の4桁の数字だけを見る。
 */
export function lastFourDigits(text: string): string | null {
  // 余計な記号が別の行に読まれることがあるので、行ごとに「行末が4桁」のものを探す
  for (const line of text.normalize('NFKC').split(/\r?\n/)) {
    const m = line.replace(/\s+/g, '').match(/(?:^|[^\d])(\d{4})$/);
    if (m) return m[1];
  }
  return null;
}

/** OCR の結果の最後に足す「カード番号を読み直した結果」の行。findCardLast4 の「末尾」の書き方に合わせる */
export function cardRereadLine(last4: string): string {
  return `（カード番号の読み直し）末尾:${last4}`;
}

/** レシートの支払いの部分から、支払い方法・カードの下4桁・ブランド名を取り出す */
export function findPayment(lines: string[]): PaymentInfo {
  // 英字の名前（Suica など）は空白を詰めると前の語とつながるので、詰める前と後の両方で探す
  const text = [...lines, ...lines.map(compact)].join('\n');
  const cardLast4 = findCardLast4(lines);
  const found = (k: string) =>
    // 「iD」は「店舗ID」などと区別するため大文字小文字も一致したときだけ
    k === 'iD' ? /(^|[^A-Za-z])iD([^A-Za-z]|$)/.test(text) : containsKeyword(text, k.replace(/\s+/g, ''));
  for (const rule of PAYMENT_RULES) {
    if (!rule.keywords.some(found)) continue;
    // 「クレジット VISA」なら VISA のように、具体的な名前を優先する（「クレジット」などはブランド名にしない）
    const specific = rule.keywords.find((k) => !GENERIC_PAYMENT_WORDS.includes(k) && found(k));
    if (rule.method === 'cash') {
      // お預りの行があってもカード番号があればカード払い（カードの控えと一緒に印字される店がある）
      return cardLast4
        ? { method: 'credit', cardLast4, brand: null }
        : { method: 'cash', cardLast4: null, brand: null };
    }
    return { method: rule.method, cardLast4, brand: specific ?? null };
  }
  return { method: cardLast4 ? 'credit' : null, cardLast4, brand: null };
}

export const PAYMENT_METHOD_LABELS: Record<PaymentKind, string> = {
  cash: '現金',
  credit: 'クレジット',
  debit: 'デビット',
  emoney: '電子マネー',
  qr: 'QR決済',
};

/** 「クレジット（VISA）末尾 1234」のような支払いの説明。何も分からなければ null */
export function describePayment(payment: PaymentInfo): string | null {
  if (!payment.method && !payment.cardLast4) return null;
  const method = payment.method ? PAYMENT_METHOD_LABELS[payment.method] : 'カード';
  const brand = payment.brand ? `（${payment.brand}）` : '';
  const card = payment.cardLast4 ? ` 末尾 ${payment.cardLast4}` : '';
  return `${method}${brand}${card}`;
}

/** レシート上の支払いの種類 → 登録した支払い方法の種類 */
const KIND_FOR_PAYMENT: Record<PaymentKind, PaymentMethod['kind']> = {
  cash: 'cash',
  credit: 'credit',
  debit: 'debit',
  emoney: 'touch',
  qr: 'qr',
};

function compactLower(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/**
 * 支払いの情報から、登録した支払い方法のどれで払ったかを選ぶ。
 * 1. カードの下4桁が一致する支払い方法
 * 2. ブランド（iD・QUICPay・PayPay・Olive など）が一致する、または名前に入っている支払い方法
 *    （同じブランドが複数あれば、種類（クレジット・デビットなど）も合うもの）
 * 3. 現金なら現金の支払い方法、クレジットでクレジットの支払い方法が 1 つだけならそれ
 * 下4桁が分かっていて一致しないときは、別のカードを勝手に選ばない。
 */
export function matchPaymentMethod(payment: PaymentInfo, methods: PaymentMethod[]): PaymentMethod | null {
  const active = methods.filter((m) => !m.archived);
  if (payment.cardLast4) {
    const byCard = active.find((m) => m.cardLast4 === payment.cardLast4);
    if (byCard) return byCard;
  }
  const wantedKind = payment.method ? KIND_FOR_PAYMENT[payment.method] : null;
  if (payment.brand && payment.method !== 'cash') {
    const brand = compactLower(payment.brand);
    const byBrand = active.filter(
      (m) => (m.brand && compactLower(m.brand) === brand) || compactLower(m.name).includes(brand),
    );
    if (byBrand.length > 0) return byBrand.find((m) => m.kind === wantedKind) ?? byBrand[0];
  }
  if (payment.method === 'cash') return active.find((m) => m.kind === 'cash') ?? null;
  if (payment.method === 'credit' && !payment.cardLast4) {
    const credits = active.filter((m) => m.kind === 'credit');
    if (credits.length === 1) return credits[0];
  }
  return null;
}

/** 文の中に名前が出てくる支払い方法（長い名前を優先。空白の有無は問わない） */
export function findPaymentMethodByName(text: string, methods: PaymentMethod[]): PaymentMethod | null {
  const t = compactLower(text);
  return (
    [...methods]
      .filter((m) => !m.archived && compactLower(m.name).length >= 2)
      .sort((a, b) => b.name.length - a.name.length)
      .find((m) => t.includes(compactLower(m.name))) ?? null
  );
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
      'HELLOCYCLING',
      'シェアサイクル',
      'バイクシェア',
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
    keywords: [
      '書店',
      'ブックオフ',
      'BOOKOFF',
      'TSUTAYA',
      '映画',
      'シネマ',
      'ゲーム',
      'カラオケ',
      'アニメイト',
      'ダーツ',
      'ボウリング',
      // 動画・音楽のサブスク
      'Netflix',
      'Spotify',
      'YouTube',
      'Hulu',
      'DAZN',
      'ABEMA',
      'Disney',
      'U-NEXT',
      'ネットフリックス',
      'アマゾンプライム',
    ],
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

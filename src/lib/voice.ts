import type { Account, Category, TransactionKind } from '@/types';
import { addDays, addMonths, toDateString } from './date';
import { findPayment, guessCategoryId, matchPaymentAccount } from './receipt';

/**
 * 話した文（音声認識の結果）から取引の内容を取り出す。
 * 例「昨日コンビニでおにぎり 500 円、カードで」→ 支出・500円・昨日・食費・クレジット口座・メモ「コンビニでおにぎり」
 */

export interface VoiceResult {
  kind?: TransactionKind;
  amount?: number;
  /** YYYY-MM-DD */
  date?: string;
  categoryId?: string;
  accountId?: string;
  memo: string;
}

const KANJI_DIGITS: Record<string, number> = {
  〇: 0,
  零: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const SMALL_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
export const NUMBER_CHARS = '0-9,〇零一二三四五六七八九十百千万';

/** 「1200」「1,200」「千二百」「1万2千」「3万」などを数にする。読めなければ null */
export function parseJapaneseNumber(input: string): number | null {
  const text = input.normalize('NFKC').replace(/[,，\s]/g, '');
  if (!text || !new RegExp(`^[${NUMBER_CHARS}]+$`).test(text)) return null;
  if (/^\d+$/.test(text)) return Number(text);

  // 万より下の部分（「2千3百」「1200」「千二百五十」）
  const small = (part: string): number | null => {
    let total = 0;
    let digits = '';
    for (const ch of part) {
      if (/\d/.test(ch)) digits += ch;
      else if (ch in KANJI_DIGITS) digits += String(KANJI_DIGITS[ch]);
      else if (ch in SMALL_UNITS) {
        total += (digits ? Number(digits) : 1) * SMALL_UNITS[ch];
        digits = '';
      } else return null;
    }
    return total + (digits ? Number(digits) : 0);
  };

  const [high, low = '', ...rest] = text.split('万');
  if (rest.length > 0) return null;
  if (!text.includes('万')) return small(text);
  const highValue = high ? small(high) : 1;
  const lowValue = low ? small(low) : 0;
  return highValue === null || lowValue === null ? null : highValue * 10000 + lowValue;
}

/** 金額（「500円」「千二百えん」、円がなければ単位のない数字）と、文の中のその部分 */
function findAmount(text: string): { amount: number; phrase: string } | null {
  const withYen = text.match(new RegExp(`([${NUMBER_CHARS}]+)\\s*(円|えん)`));
  if (withYen) {
    const amount = parseJapaneseNumber(withYen[1]);
    if (amount) return { amount, phrase: withYen[0] };
  }
  // 円がないときは、日付・時刻・個数ではない数字（「ランチ 1200」）
  for (const m of text.matchAll(/(?<![\d月])(\d[\d,]*)(?![\d,]*\s*(日|月|時|分|個|本|人|回|%|枚|杯|才|歳))/g)) {
    const amount = parseJapaneseNumber(m[1]);
    if (amount) return { amount, phrase: m[0] };
  }
  return null;
}

/** 「今日・昨日・おととい・3日・11月5日」など。今日より先の日付にはしない */
export function findSpokenDate(text: string, today: string): { date: string; phrase: string } | null {
  const relative: [RegExp, number][] = [
    [/一昨日|おととい/, -2],
    [/昨日|きのう/, -1],
    [/今日|きょう/, 0],
  ];
  for (const [pattern, days] of relative) {
    const m = text.match(pattern);
    if (m) return { date: addDays(today, days), phrase: m[0] };
  }

  const [year, month] = today.split('-').map(Number);
  const make = (y: number, m: number, d: number) => {
    const date = new Date(y, m - 1, d);
    return date.getMonth() === m - 1 ? toDateString(date) : null;
  };
  const monthDay = text.match(new RegExp(`([${NUMBER_CHARS}]+)\\s*月\\s*([${NUMBER_CHARS}]+)\\s*日`));
  if (monthDay) {
    const m = parseJapaneseNumber(monthDay[1]);
    const d = parseJapaneseNumber(monthDay[2]);
    if (m && d && m <= 12) {
      const date = make(year, m, d);
      if (date) return { date: date > today ? (make(year - 1, m, d) ?? date) : date, phrase: monthDay[0] };
    }
  }
  const dayOnly = text.match(new RegExp(`(?<![${NUMBER_CHARS}月])([${NUMBER_CHARS}]+)\\s*日(?!本)`));
  if (dayOnly) {
    const d = parseJapaneseNumber(dayOnly[1]);
    if (d && d <= 31) {
      const date = make(year, month, d);
      if (date && date <= today) return { date, phrase: dayOnly[0] };
      // 今日より先の日なら先月のその日
      const [py, pm] = addMonths(`${year}-${String(month).padStart(2, '0')}`, -1)
        .split('-')
        .map(Number);
      const previous = make(py, pm, d);
      if (previous) return { date: previous, phrase: dayOnly[0] };
    }
  }
  return null;
}

const INCOME_WORDS = ['給料', '給与', 'ボーナス', '賞与', '収入', '入金', '副業', '振り込まれ', 'もらった'];

/** 話し言葉のキーワード → 既定のカテゴリ ID（レシートの店名ルールでは拾えない言い方） */
const VOICE_CATEGORY_RULES: { categoryId: string; words: string[] }[] = [
  { categoryId: 'salary', words: ['給料', '給与', 'ボーナス', '賞与'] },
  { categoryId: 'side-job', words: ['副業'] },
  { categoryId: 'housing', words: ['家賃', '住宅ローン', '管理費'] },
  { categoryId: 'utility', words: ['電気代', 'ガス代', '水道代', '光熱費'] },
  { categoryId: 'phone', words: ['携帯代', 'スマホ代', '通信費', 'ネット代', 'Wi-Fi'] },
  { categoryId: 'medical', words: ['病院', '歯医者', '診察', '通院'] },
  {
    categoryId: 'transport',
    words: ['電車', 'バス', 'タクシー', 'ガソリン', '交通費', '定期', '新幹線', '駐車', '高速'],
  },
  { categoryId: 'clothes', words: ['洋服', '服', '靴', 'シャツ', 'ズボン'] },
  { categoryId: 'hobby', words: ['映画', '漫画', 'マンガ', 'ゲーム', 'カラオケ', '趣味', 'ライブ', 'チケット', '本'] },
  {
    categoryId: 'daily',
    words: [
      '日用品',
      '洗剤',
      'ティッシュ',
      'トイレットペーパー',
      'シャンプー',
      '百均',
      '100均',
      'ドラッグストア',
      '薬',
    ],
  },
  {
    categoryId: 'food',
    words: [
      'ランチ',
      '昼ご飯',
      '昼ごはん',
      '昼飯',
      '朝ご飯',
      '朝ごはん',
      '夕飯',
      '晩ご飯',
      '晩ごはん',
      '夜ご飯',
      'ご飯',
      'ごはん',
      '飲み会',
      '外食',
      '弁当',
      'コンビニ',
      'スーパー',
      'カフェ',
      'コーヒー',
      'お菓子',
      'おやつ',
      '食材',
      '飲み物',
      'ジュース',
      'おにぎり',
      'パン',
      '食費',
      // 店の略称（話すときによく使う）
      'スタバ',
      'マック',
      'マクド',
      'ファミマ',
      'セブン',
      'ミスド',
      // 食べ物・飲み物
      'ラテ',
      'お茶',
      '牛乳',
      '野菜',
      'キャベツ',
      '肉',
      '魚',
      '卵',
      'からあげ',
      'お惣菜',
    ],
  },
];

export function findCategoryId(text: string, kind: TransactionKind, categories: Category[]): string | null {
  const candidates = categories.filter((c) => c.kind === kind);
  // 1. カテゴリ名そのもの（長い名前を優先：「その他収入」と「その他」など）
  const byName = [...candidates].sort((a, b) => b.name.length - a.name.length).find((c) => text.includes(c.name));
  if (byName) return byName.id;
  // 2. 話し言葉のキーワード
  for (const rule of VOICE_CATEGORY_RULES) {
    if (candidates.some((c) => c.id === rule.categoryId) && rule.words.some((w) => text.includes(w))) {
      return rule.categoryId;
    }
  }
  // 3. 店名など、レシートと同じルール
  return kind === 'expense' ? guessCategoryId(text, candidates) : null;
}

function findAccount(text: string, accounts: Account[]): { accountId: string; phrase: string } | null {
  const active = accounts.filter((a) => !a.archived);
  // 1. 口座名をそのまま言った（長い名前を優先）
  const byName = [...active].sort((a, b) => b.name.length - a.name.length).find((a) => text.includes(a.name));
  if (byName) return { accountId: byName.id, phrase: byName.name };
  // 2. 「現金で」「カードで」「PayPay で」など
  const payment = findPayment([text]);
  if (!payment.method && /カード/.test(text)) payment.method = 'credit';
  const accountId = matchPaymentAccount(payment, active);
  if (!accountId) return null;
  const phrase = text.match(/現金|クレジットカード|クレジット|カード|PayPay|Suica|ペイペイ/i)?.[0] ?? '';
  return { accountId, phrase };
}

/** メモに残す部分：金額・日付・支払い方法の言い回しを取り除いた残り */
function cleanMemo(text: string, phrases: string[]): string {
  let memo = text;
  for (const phrase of phrases) if (phrase) memo = memo.replace(phrase, ' ');
  return memo
    .replace(/(で|を)?\s*(払った|払いました|支払った|支払い|払い|買った|買いました|使った|使いました)/g, ' ')
    .replace(/(?:^|\s)(で|に|を|は|の|と)(?=\s|$)/g, ' ')
    .replace(/[、。,.!！?？]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(で|に|を|は|の|と)$/, '')
    .trim();
}

export function parseVoiceInput(
  spoken: string,
  { categories, accounts, today }: { categories: Category[]; accounts: Account[]; today: string },
): VoiceResult {
  const text = spoken.normalize('NFKC').trim();
  const kind: TransactionKind = INCOME_WORDS.some((w) => text.includes(w)) ? 'income' : 'expense';
  const amount = findAmount(text);
  const date = findSpokenDate(text, today);
  const account = findAccount(text, accounts);
  const categoryId = findCategoryId(text, kind, categories);
  return {
    kind,
    ...(amount ? { amount: amount.amount } : {}),
    ...(date ? { date: date.date } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(account ? { accountId: account.accountId } : {}),
    memo: cleanMemo(text, [amount?.phrase ?? '', date?.phrase ?? '', account?.phrase ?? '']),
  };
}

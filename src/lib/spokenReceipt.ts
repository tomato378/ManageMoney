import type { Account, Category } from '@/types';
import {
  buildMemo,
  guessCategoryId,
  matchPaymentAccount,
  type PaymentInfo,
  type PaymentMethod,
  type ReceiptItem,
} from './receipt';
import { findCategoryId, findSpokenDate, NUMBER_CHARS, parseJapaneseNumber } from './voice';

/**
 * レシートの写真を見ながら話した内容を、取引の内容にする。
 * 例「セブンイレブン 12月3日 おにぎり 150円 お茶 128円 合計 278円 クレジット 1234」
 *    「ローソンで昨日 パン 200円と牛乳 180円 支払いは iD」
 */

export interface SpokenReceipt {
  storeName: string | null;
  /** YYYY-MM-DD */
  date: string | null;
  items: ReceiptItem[];
  /** 「合計〇〇円」と言った金額 */
  total: number | null;
  /** 入力欄に入れる金額：合計、なければ品目の値段の合計 */
  amount: number | null;
  payment: PaymentInfo;
  accountId: string | null;
  categoryId: string | null;
  memo: string;
}

/** 話したときの支払いの言い方（カタカナ読みも）→ 正式な名前と種類 */
const SPOKEN_PAYMENTS: { brand: string | null; method: PaymentMethod; words: string[] }[] = [
  { brand: 'QUICPay', method: 'emoney', words: ['QUICPay', 'QuickPay', 'クイックペイ', 'クイックペー'] },
  { brand: 'iD', method: 'emoney', words: ['iD', 'ID', 'アイディー', 'アイディ'] },
  { brand: 'Suica', method: 'emoney', words: ['Suica', 'スイカ'] },
  { brand: 'PASMO', method: 'emoney', words: ['PASMO', 'パスモ'] },
  { brand: 'ICOCA', method: 'emoney', words: ['ICOCA', 'イコカ'] },
  { brand: 'nanaco', method: 'emoney', words: ['nanaco', 'ナナコ'] },
  { brand: 'WAON', method: 'emoney', words: ['WAON', 'ワオン'] },
  { brand: '楽天Edy', method: 'emoney', words: ['楽天Edy', 'Edy', 'エディ'] },
  { brand: '楽天ペイ', method: 'qr', words: ['楽天ペイ'] },
  { brand: 'PayPay', method: 'qr', words: ['PayPay', 'ペイペイ'] },
  { brand: 'd払い', method: 'qr', words: ['d払い', 'ディー払い', 'D払い'] },
  { brand: 'au PAY', method: 'qr', words: ['au PAY', 'auPAY', 'auペイ', 'エーユーペイ'] },
  { brand: 'メルペイ', method: 'qr', words: ['メルペイ'] },
  { brand: null, method: 'debit', words: ['デビット'] },
  { brand: null, method: 'cash', words: ['現金', 'キャッシュ'] },
  { brand: null, method: 'credit', words: ['クレジットカード', 'クレジット', 'カード'] },
];

const NUM = `[${NUMBER_CHARS}]+`;

/** 英字の短い言葉（ID など）は単語として出てきたときだけ */
function indexOfWord(text: string, word: string): number {
  if (/^[A-Za-z ]+$/.test(word)) {
    const m = new RegExp(`(^|[^A-Za-z])(${word})(?![A-Za-z])`).exec(text);
    return m ? m.index + m[1].length : -1;
  }
  return text.indexOf(word);
}

/** 支払い方法と、そのために話した部分（文から取り除く）を探す */
function findSpokenPayment(text: string): { payment: PaymentInfo; phrases: string[] } {
  const phrases: string[] = [];
  // カード番号：「クレジット 1234」「カードの番号は 1234」「末尾 1234」（円がつくものは値段なので除く）
  const card = text.match(
    new RegExp(`(?:クレジットカード|クレジット|カード|末尾|下4桁|下四桁|番号)[^0-9円]{0,8}?(\\d{4})(?![\\d,]|\\s*円)`),
  );
  const cardLast4 = card ? card[1] : null;
  if (card) phrases.push(card[0]);

  for (const rule of SPOKEN_PAYMENTS) {
    for (const word of rule.words) {
      const index = indexOfWord(text, word);
      if (index < 0) continue;
      phrases.push(word);
      const method: PaymentMethod = cardLast4 && rule.method === 'cash' ? 'credit' : rule.method;
      return { payment: { method, cardLast4, brand: rule.brand }, phrases };
    }
  }
  return { payment: { method: cardLast4 ? 'credit' : null, cardLast4, brand: null }, phrases };
}

/** 「合計 278 円」「全部で 278 円」 */
function findSpokenTotal(text: string): { total: number; phrase: string } | null {
  const m = text.match(new RegExp(`(?:合計|ごうけい|全部で|トータル|総額|お会計)(?:は|が)?\\s*(${NUM})\\s*円?`));
  if (!m) return null;
  const total = parseJapaneseNumber(m[1]);
  return total ? { total, phrase: m[0] } : null;
}

/** 区切りや話し言葉のつなぎを取り除く */
const CONNECTORS =
  /^(?:と|あと|それと|それから|それに|で|を|が|に|は|の|も|、|。|,|\s|\|)+|(?:と|を|が|は|の|で|も|、|。|,|\s|\|)+$/g;

function cleanName(text: string): string {
  return text
    .replace(/(?:お店|店名|店|購入日|日付|品物|買った物|買ったもの|支払い方法|支払方法|支払い)(?:は|が)?/g, ' ')
    .replace(/(?:で買った|で買いました|を買った|買った|払った|払いました|でした|です)/g, ' ')
    .replace(/\|/g, ' ')
    .replace(CONNECTORS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(CONNECTORS, '')
    .trim();
}

export function parseSpokenReceipt(
  spoken: string,
  { categories, accounts, today }: { categories: Category[]; accounts: Account[]; today: string },
): SpokenReceipt {
  let text = spoken
    .normalize('NFKC')
    .replace(/[、。,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 取り出した部分は「|」に置き換えて、店名や品名の区切りにする
  const cut = (phrase: string) => {
    if (phrase) text = text.replace(phrase, ' | ');
  };

  const date = findSpokenDate(text, today);
  if (date) cut(date.phrase);
  const total = findSpokenTotal(text);
  if (total) cut(total.phrase);
  // 口座名をそのまま言ったとき（「楽天カードで払った」）はその口座（長い名前を優先）
  const named = [...accounts]
    .filter((a) => !a.archived)
    .sort((a, b) => b.name.length - a.name.length)
    .find((a) => text.includes(a.name));
  if (named) cut(named.name);
  const { payment, phrases } = findSpokenPayment(text);
  phrases.forEach(cut);
  text = text.replace(/(?:で|を)?(?:支払い|払い|払った|払いました)(?:方法)?(?:は|が)?/g, ' | ');

  // 品目：「品名 値段円」。品名は前の品目（または店名）の後ろから値段の前まで
  const itemPattern = new RegExp(`(${NUM})\\s*円`, 'g');
  const matches = [...text.matchAll(itemPattern)];
  const firstItemStart = matches.length > 0 ? matches[0].index! : text.length;

  // 店名：最初の品目より前の部分。「〇〇で」と言ったときはそこまで、なければ最初のかたまり
  const prefix = text.slice(0, firstItemStart);
  let storeName: string | null = null;
  let firstItemPrefix = prefix;
  const withDe = prefix.match(/^(.+?)で(?!\S*円)/);
  const chunks = prefix.split(/\s*\|\s*|\s+/).filter(Boolean);
  if (withDe && cleanName(withDe[1])) {
    storeName = cleanName(withDe[1]);
    firstItemPrefix = prefix.slice(withDe[0].length);
  } else if (chunks.length > 1 || (chunks.length === 1 && matches.length === 0)) {
    storeName = cleanName(chunks[0]);
    firstItemPrefix = prefix.slice(prefix.indexOf(chunks[0]) + chunks[0].length);
  }

  const items: ReceiptItem[] = [];
  let start = 0;
  matches.forEach((m, i) => {
    const raw = i === 0 ? firstItemPrefix : text.slice(start, m.index);
    start = m.index! + m[0].length;
    const price = parseJapaneseNumber(m[1]);
    const name = cleanName(raw);
    if (price && name) items.push({ name, price });
  });

  const itemsTotal = items.reduce((sum, i) => sum + i.price, 0);
  const amount = total?.total ?? (items.length > 0 ? itemsTotal : null);
  const words = [storeName, ...items.map((i) => i.name)].filter(Boolean).join(' ');
  const categoryId =
    findCategoryId(words, 'expense', categories) ?? guessCategoryId(storeName ?? '', categories) ?? null;

  return {
    storeName: storeName || null,
    date: date?.date ?? null,
    items,
    total: total?.total ?? null,
    amount,
    payment,
    accountId: named?.id ?? matchPaymentAccount(payment, accounts),
    categoryId,
    memo: buildMemo(
      storeName || null,
      items.map((i) => i.name),
    ),
  };
}

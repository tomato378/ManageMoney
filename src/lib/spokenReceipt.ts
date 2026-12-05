import type { Account, Category, PaymentMethod } from '@/types';
import { buildMemo, guessCategoryId, type PaymentInfo, type ReceiptItem } from './receipt';
import { resolveSpokenPayment } from './spokenPayment';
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
  /** 選んだ支払い方法 */
  paymentMethodId: string | null;
  /** 残高を動かす口座（支払い方法の引き落とし先、または名前を言った口座） */
  accountId: string | null;
  categoryId: string | null;
  memo: string;
}

const NUM = `[${NUMBER_CHARS}]+`;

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
  {
    categories,
    accounts,
    paymentMethods,
    today,
  }: { categories: Category[]; accounts: Account[]; paymentMethods: PaymentMethod[]; today: string },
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
  // 支払い方法の名前・口座の名前・支払いの言い方（「クレジット 1234」「アイディー」）
  const resolved = resolveSpokenPayment(text, { accounts, paymentMethods });
  const { payment } = resolved;
  resolved.phrases.forEach(cut);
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
    paymentMethodId: resolved.paymentMethodId,
    accountId: resolved.accountId,
    categoryId,
    memo: buildMemo(
      storeName || null,
      items.map((i) => i.name),
    ),
  };
}

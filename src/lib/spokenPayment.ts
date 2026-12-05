import type { Account, PaymentMethod } from '@/types';
import { findPaymentMethodByName, matchPaymentMethod, type PaymentInfo, type PaymentKind } from './receipt';

/**
 * 話した文から「何で払ったか」を決める（音声入力・レシートを見ながら話す入力で共通）。
 * 1. 登録した支払い方法の名前（「JCB QUICPay」「Olive デビット」）
 * 2. 口座の名前（「みずほ銀行」「楽天カード」）
 * 3. 支払いの言い方（「クレジット 1234」「アイディー」「クイックペイ」「オリーブ」「現金」）
 */

/** 話したときの支払いの言い方（カタカナ読みも）→ 正式な名前と種類 */
const SPOKEN_PAYMENTS: { brand: string | null; method: PaymentKind; words: string[] }[] = [
  { brand: 'QUICPay', method: 'emoney', words: ['QUICPay', 'QuickPay', 'クイックペイ', 'クイックペー'] },
  { brand: 'iD', method: 'emoney', words: ['iD', 'ID', 'アイディー', 'アイディ'] },
  { brand: 'Olive', method: 'credit', words: ['Olive', 'オリーブ'] },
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

/** 英字の短い言葉（ID など）は単語として出てきたときだけ */
function indexOfWord(text: string, word: string): number {
  if (/^[A-Za-z ]+$/.test(word)) {
    const m = new RegExp(`(^|[^A-Za-z])(${word})(?![A-Za-z])`).exec(text);
    return m ? m.index + m[1].length : -1;
  }
  return text.indexOf(word);
}

/** 支払いの言い方と、そのために話した部分（文から取り除く）を探す */
export function findSpokenPayment(text: string): { payment: PaymentInfo; phrases: string[] } {
  const phrases: string[] = [];
  // カード番号：「クレジット 1234」「カードの番号は 1234」「末尾 1234」（円がつくものは値段なので除く）
  const card = text.match(
    new RegExp(`(?:クレジットカード|クレジット|カード|末尾|下4桁|下四桁|番号)[^0-9円]{0,8}?(\\d{4})(?![\\d,]|\\s*円)`),
  );
  const cardLast4 = card ? card[1] : null;
  if (card) phrases.push(card[0]);

  for (const rule of SPOKEN_PAYMENTS) {
    for (const word of rule.words) {
      if (indexOfWord(text, word) < 0) continue;
      phrases.push(word);
      let method: PaymentKind = rule.method;
      if (cardLast4 && method === 'cash') method = 'credit';
      // 「Olive デビット」のように、ブランドのあとにデビットと言ったらデビット
      if (rule.brand && text.includes('デビット')) {
        method = 'debit';
        phrases.push('デビット');
      }
      return { payment: { method, cardLast4, brand: rule.brand }, phrases };
    }
  }
  return { payment: { method: cardLast4 ? 'credit' : null, cardLast4, brand: null }, phrases };
}

export interface ResolvedPayment {
  payment: PaymentInfo;
  /** 選んだ支払い方法（なければ null） */
  paymentMethodId: string | null;
  /** 残高を動かす口座：支払い方法の引き落とし先、または名前を言った口座 */
  accountId: string | null;
  /** 文から取り除く部分（メモや品名に残さない） */
  phrases: string[];
}

export function resolveSpokenPayment(
  text: string,
  { accounts, paymentMethods }: { accounts: Account[]; paymentMethods: PaymentMethod[] },
): ResolvedPayment {
  const spoken = findSpokenPayment(text);
  const byName = findPaymentMethodByName(text, paymentMethods);
  if (byName) {
    return {
      payment: spoken.payment,
      paymentMethodId: byName.id,
      accountId: byName.accountId,
      phrases: [byName.name, byName.name.replace(/\s+/g, ''), ...spoken.phrases],
    };
  }
  const account = [...accounts]
    .filter((a) => !a.archived)
    .sort((a, b) => b.name.length - a.name.length)
    .find((a) => text.includes(a.name));
  if (account) {
    return {
      payment: spoken.payment,
      paymentMethodId: null,
      accountId: account.id,
      phrases: [account.name, ...spoken.phrases],
    };
  }
  const method = matchPaymentMethod(spoken.payment, paymentMethods);
  return {
    payment: spoken.payment,
    paymentMethodId: method?.id ?? null,
    accountId: method?.accountId ?? null,
    phrases: spoken.phrases,
  };
}

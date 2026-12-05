import type { Account, PaymentMethod } from '@/types';
import { DEFAULT_CATEGORIES } from '../defaults';
import { parseSpokenReceipt } from '../spokenReceipt';

const TODAY = '2026-12-05';
const account = (a: Partial<Account>): Account => ({
  id: 'x',
  name: 'x',
  type: 'bank',
  balance: 0,
  sortOrder: 0,
  archived: false,
  ...a,
});
// 口座（お金の置き場所）
const ACCOUNTS = [
  account({ id: 'cash', name: '財布', type: 'cash' }),
  account({ id: 'rakuten', name: '楽天カード', type: 'credit' }),
  account({ id: 'smbc', name: '三井住友カード', type: 'credit' }),
  account({ id: 'quic', name: 'JCBカード', type: 'credit' }),
  account({ id: 'paypay', name: 'PayPay残高', type: 'other' }),
];
const method = (m: Partial<PaymentMethod>): PaymentMethod => ({
  id: 'x',
  name: 'x',
  kind: 'credit',
  brand: null,
  accountId: null,
  cardLast4: null,
  sortOrder: 0,
  archived: false,
  ...m,
});
// 支払い方法（何で払ったか）→ 引き落とし先の口座
const METHODS = [
  method({ id: 'pm-cash', name: '現金', kind: 'cash', accountId: 'cash' }),
  method({ id: 'pm-rakuten', name: '楽天カード', cardLast4: '1234', accountId: 'rakuten' }),
  method({ id: 'pm-id', name: 'iD（三井住友）', kind: 'touch', brand: 'iD', cardLast4: '5678', accountId: 'smbc' }),
  method({ id: 'pm-quic', name: 'QUICPay（JCB）', kind: 'touch', brand: 'QUICPay', accountId: 'quic' }),
  method({ id: 'pm-paypay', name: 'PayPay', kind: 'qr', brand: 'PayPay', accountId: 'paypay' }),
];
const parse = (text: string) =>
  parseSpokenReceipt(text, {
    categories: DEFAULT_CATEGORIES,
    accounts: ACCOUNTS,
    paymentMethods: METHODS,
    today: TODAY,
  });

describe('parseSpokenReceipt', () => {
  it('店名・日付・品目・合計・カード番号', () => {
    expect(parse('セブンイレブン 12月3日 おにぎり 150円 お茶 128円 合計 278円 クレジット 1234')).toEqual({
      storeName: 'セブンイレブン',
      date: '2026-12-03',
      items: [
        { name: 'おにぎり', price: 150 },
        { name: 'お茶', price: 128 },
      ],
      total: 278,
      amount: 278,
      payment: { method: 'credit', cardLast4: '1234', brand: null },
      paymentMethodId: 'pm-rakuten',
      accountId: 'rakuten',
      categoryId: 'food',
      memo: 'セブンイレブン：おにぎり、お茶',
    });
  });

  it('句読点や「で」「と」を使った話し方、合計を言わなければ品目の合計', () => {
    const r = parse('ローソンで、昨日、パン200円と牛乳180円を買った。支払いはiD');
    expect(r).toMatchObject({
      storeName: 'ローソン',
      date: '2026-12-04',
      items: [
        { name: 'パン', price: 200 },
        { name: '牛乳', price: 180 },
      ],
      total: null,
      amount: 380,
      payment: { method: 'emoney', brand: 'iD' },
      paymentMethodId: 'pm-id',
      accountId: 'smbc',
    });
  });

  it('カタカナで言った支払い方法（クイックペイ・ペイペイ・スイカ）', () => {
    expect(parse('マツキヨ 洗剤 398円 クイックペイ')).toMatchObject({
      payment: { method: 'emoney', brand: 'QUICPay' },
      accountId: 'quic',
      categoryId: 'daily',
    });
    expect(parse('スタバ ラテ 500円 ペイペイで払った')).toMatchObject({ accountId: 'paypay', categoryId: 'food' });
    expect(parse('駅の売店 水 120円 スイカ').payment).toMatchObject({ method: 'emoney', brand: 'Suica' });
  });

  it('現金なら財布', () => {
    expect(parse('八百屋 キャベツ 198円 現金')).toMatchObject({ payment: { method: 'cash' }, accountId: 'cash' });
  });

  it('口座名をそのまま言ったらその口座', () => {
    expect(parse('ユニクロ シャツ 1990円 楽天カードで払った')).toMatchObject({
      accountId: 'rakuten',
      categoryId: 'clothes',
      items: [{ name: 'シャツ', price: 1990 }],
    });
  });

  it('漢数字の値段・「全部で」', () => {
    expect(parse('本屋 雑誌 千二百円 全部で千三百二十円')).toMatchObject({
      items: [{ name: '雑誌', price: 1200 }],
      total: 1320,
      amount: 1320,
    });
  });

  it('カード番号を値段と間違えない／値段の4桁を番号と間違えない', () => {
    const r = parse('ドンキ 掃除機 4980円 カード 9999');
    expect(r.items).toEqual([{ name: '掃除機', price: 4980 }]);
    expect(r.payment).toEqual({ method: 'credit', cardLast4: '9999', brand: null });
    expect(r.accountId).toBeNull(); // 9999 はどの支払い方法にも登録されていない
    expect(r.paymentMethodId).toBeNull();
  });

  it('「店は〜」「日付は〜」と項目名を言っても読める', () => {
    expect(parse('店はファミマ 日付は11月30日 からあげ 250円')).toMatchObject({
      storeName: 'ファミマ',
      date: '2026-11-30',
      items: [{ name: 'からあげ', price: 250 }],
    });
  });

  it('店名だけ・何もないとき', () => {
    expect(parse('ファミリーマート')).toMatchObject({ storeName: 'ファミリーマート', items: [], amount: null });
    expect(parse('')).toMatchObject({ storeName: null, items: [], amount: null, memo: '' });
  });
});

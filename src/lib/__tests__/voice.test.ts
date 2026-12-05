import type { Account, PaymentMethod } from '@/types';
import { DEFAULT_CATEGORIES } from '../defaults';
import { parseJapaneseNumber, parseVoiceInput } from '../voice';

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
const ACCOUNTS = [
  account({ id: 'cash', name: '財布', type: 'cash' }),
  account({ id: 'rakuten', name: '楽天カード', type: 'credit' }),
  account({ id: 'bank', name: 'みずほ銀行', type: 'bank' }),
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
const METHODS = [
  method({ id: 'pm-cash', name: '現金', kind: 'cash', accountId: 'cash' }),
  method({ id: 'pm-rakuten', name: '楽天カード', kind: 'credit', cardLast4: '1234', accountId: 'rakuten' }),
  method({ id: 'pm-paypay', name: 'PayPay', kind: 'qr', brand: 'PayPay', accountId: 'paypay' }),
  method({ id: 'pm-olive-debit', name: 'Olive デビット', kind: 'debit', brand: 'Olive', accountId: 'bank' }),
];
const parse = (text: string, paymentMethods = METHODS) =>
  parseVoiceInput(text, { categories: DEFAULT_CATEGORIES, accounts: ACCOUNTS, paymentMethods, today: TODAY });

describe('parseJapaneseNumber', () => {
  it('数字と漢数字', () => {
    expect(parseJapaneseNumber('1200')).toBe(1200);
    expect(parseJapaneseNumber('1,200')).toBe(1200);
    expect(parseJapaneseNumber('千二百')).toBe(1200);
    expect(parseJapaneseNumber('二千五百')).toBe(2500);
    expect(parseJapaneseNumber('三百八十')).toBe(380);
    expect(parseJapaneseNumber('1万2千')).toBe(12000);
    expect(parseJapaneseNumber('3万')).toBe(30000);
    expect(parseJapaneseNumber('二十五万')).toBe(250000);
    expect(parseJapaneseNumber('１５００')).toBe(1500);
  });

  it('数でないものは null', () => {
    expect(parseJapaneseNumber('コンビニ')).toBeNull();
    expect(parseJapaneseNumber('')).toBeNull();
    expect(parseJapaneseNumber('1万2万')).toBeNull();
  });
});

describe('parseVoiceInput', () => {
  it('昨日・店・品物・金額・カード', () => {
    expect(parse('昨日コンビニでおにぎり500円カードで')).toEqual({
      kind: 'expense',
      amount: 500,
      date: '2026-12-04',
      categoryId: 'food',
      paymentMethodId: 'pm-rakuten',
      accountId: 'rakuten',
      memo: 'コンビニでおにぎり',
    });
  });

  it('漢数字の金額と口座名', () => {
    expect(parse('ランチ 千二百円 楽天カードで払った')).toMatchObject({
      amount: 1200,
      categoryId: 'food',
      accountId: 'rakuten',
      memo: 'ランチ',
    });
  });

  it('現金なら財布、日付がなければ日付は入れない', () => {
    const result = parse('電車代 380円 現金');
    expect(result).toMatchObject({ amount: 380, categoryId: 'transport', accountId: 'cash' });
    expect(result.date).toBeUndefined();
  });

  it('円を言わなくても金額', () => {
    expect(parse('スーパー 2580')).toMatchObject({ amount: 2580, categoryId: 'food' });
  });

  it('日付（〇日・〇月〇日・おととい）', () => {
    expect(parse('3日に家賃 8万円').date).toBe('2026-12-03');
    expect(parse('3日に家賃 8万円')).toMatchObject({ amount: 80000, categoryId: 'housing' });
    expect(parse('20日 映画 1800円').date).toBe('2026-11-20');
    expect(parse('11月30日 病院 2千円')).toMatchObject({ date: '2026-11-30', amount: 2000, categoryId: 'medical' });
    expect(parse('おととい 服 4980円')).toMatchObject({ date: '2026-12-03', categoryId: 'clothes' });
  });

  it('日付の数字を金額と間違えない', () => {
    expect(parse('5日 本 700円')).toMatchObject({ amount: 700, date: '2026-12-05', categoryId: 'hobby' });
  });

  it('収入', () => {
    expect(parse('給料 25万円 みずほ銀行')).toMatchObject({
      kind: 'income',
      amount: 250000,
      categoryId: 'salary',
      accountId: 'bank',
    });
    expect(parse('副業の入金 3万円')).toMatchObject({ kind: 'income', categoryId: 'side-job' });
  });

  it('PayPay で払った', () => {
    expect(parse('カフェ 450円 PayPayで払った')).toMatchObject({ accountId: 'paypay', categoryId: 'food' });
  });

  it('カードが複数でどれか分からなければ口座は入れない', () => {
    const twoCards = [...METHODS, method({ id: 'pm-smbc', name: '三井住友カード', kind: 'credit' })];
    expect(parse('ガソリン 5000円 カードで', twoCards).accountId).toBeUndefined();
    expect(parse('ガソリン 5000円 カードで', twoCards).paymentMethodId).toBeUndefined();
  });

  it('支払い方法の名前・ブランドの読み方（オリーブ デビット）で選び、残高は引き落とし口座で動く', () => {
    expect(parse('パン 300円 オリーブ デビット')).toMatchObject({
      paymentMethodId: 'pm-olive-debit',
      accountId: 'bank',
      memo: 'パン',
    });
    expect(parse('パン 300円 Olive デビットで')).toMatchObject({ paymentMethodId: 'pm-olive-debit' });
  });

  it('金額が分からなければ金額は入れず、メモに残す', () => {
    expect(parse('ドラッグストアで洗剤')).toEqual({
      kind: 'expense',
      categoryId: 'daily',
      memo: 'ドラッグストアで洗剤',
    });
  });
});

import { DEFAULT_CATEGORIES } from '../defaults';
import type { PaymentMethod } from '@/types';
import {
  buildMemo,
  cardRereadLine,
  isCardNumberLine,
  lastFourDigits,
  findItems,
  findPayment,
  guessCategoryId,
  findPaymentMethodByName,
  matchPaymentMethod,
  normalizeLine,
  parseReceipt,
  parseReceiptParts,
} from '../receipt';

const TODAY = '2026-11-06';

describe('normalizeLine', () => {
  it('全角を半角に、日本語の文字間と金額内の空白を詰める（OCR は文字ごとに空白を入れる）', () => {
    expect(normalizeLine('合 計 ￥ １, ２３４')).toBe('合計 ¥1,234');
    expect(normalizeLine('お 買 上 計　\\5,980')).toBe('お買上計 ¥5,980');
  });
});

describe('parseReceipt', () => {
  it('コンビニのレシート（お預り・お釣りあり）', () => {
    const text = `
セブン-イレブン 渋谷駅前店
東京都渋谷区道玄坂1-2-3
TEL 03-1234-5678
2026年11月05日(木) 12:34
領 収 書
おにぎり            ¥150
緑茶               ¥128
合 計 2点          ¥278
(8%対象            ¥278)
(内消費税等          ¥20)
お預り              ¥1,000
お釣り               ¥722
`;
    expect(parseReceipt(text, TODAY)).toEqual({
      amount: 278,
      date: '2026-11-05',
      storeName: 'セブン-イレブン渋谷駅前店',
    });
  });

  it('スーパー（小計と合計、スラッシュ区切りの日付）', () => {
    const text = `
**イオン 品川店**
2026/11/03 18:05 No.1234
牛乳 198
食パン 158
小計 ¥356
外税 ¥28
合計 ¥384
現金 ¥500
釣銭 ¥116
`;
    expect(parseReceipt(text, TODAY)).toEqual({ amount: 384, date: '2026-11-03', storeName: 'イオン品川店' });
  });

  it('全角数字・令和の日付・金額が次の行に分かれた場合', () => {
    const text = `
ラーメン 一番
令和８年１０月３１日
ラーメン １，０００円
餃子 　　４５０円
お 会 計
１，４５０円
`;
    expect(parseReceipt(text, TODAY)).toEqual({ amount: 1450, date: '2026-10-31', storeName: 'ラーメン一番' });
  });

  it('2桁の年と時刻がつながった表記', () => {
    expect(parseReceipt('店舗A\n26/11/01 09:15\n合計 1,000', TODAY).date).toBe('2026-11-01');
  });

  it('合計の文字が読めないときは ¥ 付きの最大額', () => {
    const text = 'カフェ ABC\n11月2日\nコーヒー ¥450\nケーキ ¥520\nα言+ ¥970';
    expect(parseReceipt(text, TODAY)).toMatchObject({ amount: 970, date: '2026-11-02' });
  });

  it('月日だけの日付で今日より先なら前の年', () => {
    expect(parseReceipt('店\n12月30日\n合計 500', TODAY).date).toBe('2025-12-30');
  });

  it('未来や古すぎる日付・電話番号は日付にしない', () => {
    expect(parseReceipt('店\n2031/01/01\n03-12-3456\n合計 500', TODAY).date).toBeNull();
  });

  it('何も読めなければ null', () => {
    expect(parseReceipt('', TODAY)).toEqual({ amount: null, date: null, storeName: null });
  });
});

describe('guessCategoryId', () => {
  it('店名やキーワードからカテゴリを推測する', () => {
    expect(guessCategoryId('ローソン 新宿店', DEFAULT_CATEGORIES)).toBe('food');
    expect(guessCategoryId('マツモトキヨシ\nティッシュ', DEFAULT_CATEGORIES)).toBe('daily');
    expect(guessCategoryId('〇〇調剤薬局', DEFAULT_CATEGORIES)).toBe('medical');
    expect(guessCategoryId('ENEOS 給油所\nレギュラー', DEFAULT_CATEGORIES)).toBe('transport');
    expect(guessCategoryId('ユ ニ ク ロ', DEFAULT_CATEGORIES)).toBe('clothes');
  });

  it('駅前店というだけでは交通にしない', () => {
    expect(guessCategoryId('セブン-イレブン 渋谷駅前店', DEFAULT_CATEGORIES)).toBe('food');
  });

  it('英字の短いキーワードは単語として一致したときだけ', () => {
    expect(guessCategoryId('GUEST HOUSE', DEFAULT_CATEGORIES)).toBeNull();
    expect(guessCategoryId('GU 銀座店', DEFAULT_CATEGORIES)).toBe('clothes');
  });

  it('ユーザーのカテゴリにないものは返さない', () => {
    const withoutFood = DEFAULT_CATEGORIES.filter((c) => c.id !== 'food');
    expect(guessCategoryId('ローソン', withoutFood)).toBeNull();
  });
});

describe('findItems', () => {
  const items = (text: string) => findItems(text.split('\n').map(normalizeLine).filter(Boolean));

  it('「品名 ... 値段」の行から品目と値段を取り出す', () => {
    expect(items('おにぎり 鮭      ¥160\nサンドイッチ   ¥398\n緑茶 128円')).toEqual([
      { name: 'おにぎり鮭', price: 160 },
      { name: 'サンドイッチ', price: 398 },
      { name: '緑茶', price: 128 },
    ]);
  });

  it('合計・小計・税・お預り・お釣りの行は品目にしない', () => {
    const text = '牛乳 198\n小計 ¥198\n外税 ¥15\n合計 ¥213\nお預り ¥1,000\nお釣り ¥787\n現金 ¥1,000';
    expect(items(text)).toEqual([{ name: '牛乳', price: 198 }]);
  });

  it('商品コード・軽減税率の印・個数を取り除く', () => {
    expect(items('4901234 ※ポテトチップス ¥148\n*コーラ x2 ¥300\n卵 1個 ¥30')).toEqual([
      { name: 'ポテトチップス', price: 148 },
      { name: 'コーラ', price: 300 },
      { name: '卵', price: 30 },
    ]);
  });

  it('OCR の空白や全角が混じっても読む', () => {
    expect(items('ア イ ス コ ー ヒ ー　￥ ３００')).toEqual([{ name: 'アイスコーヒー', price: 300 }]);
  });

  it('数字だけの行や個数の内訳行は品目にしない', () => {
    expect(items('1234 5678\n2個 x 単158 ¥316')).toEqual([]);
  });
});

describe('buildMemo', () => {
  it('店名と品目を並べる', () => {
    expect(buildMemo('ローソン', ['おにぎり', '緑茶'])).toBe('ローソン：おにぎり、緑茶');
    expect(buildMemo(null, ['おにぎり'])).toBe('おにぎり');
    expect(buildMemo('ローソン', [])).toBe('ローソン');
    expect(buildMemo(null, [])).toBe('');
  });

  it('長いときは入るだけ並べて「ほか N 点」', () => {
    const memo = buildMemo('スーパー', ['りんご', 'みかん', 'バナナ', 'ぶどう'], 16);
    expect(memo).toBe('スーパー：りんご、みかんほか2点');
    expect(memo.length).toBeLessThanOrEqual(16);
  });
});

describe('parseReceiptParts', () => {
  const photos = {
    store: 'ロ ー ソ ン 新 宿 西 口 店\n2026年11月05日(木) 12:34',
    items: 'おにぎり 鮭 ¥160\nサンドイッチ ¥398\n緑茶 ¥128',
    total: '合計 ¥686\nお預り ¥1,000\nお釣り ¥314',
  };

  it('3 枚の写真を合わせる', () => {
    expect(parseReceiptParts(photos, TODAY)).toMatchObject({
      amount: 686,
      date: '2026-11-05',
      storeName: 'ローソン新宿西口店',
      items: [
        { name: 'おにぎり鮭', price: 160 },
        { name: 'サンドイッチ', price: 398 },
        { name: '緑茶', price: 128 },
      ],
    });
  });

  it('合計の写真がなければ品目の値段を足す', () => {
    expect(parseReceiptParts({ items: photos.items }, TODAY).amount).toBe(686);
  });

  it('品目の写真に合計の行が写っていればそれを使う', () => {
    expect(parseReceiptParts({ items: `${photos.items}\n値引 -50\n合計 ¥636` }, TODAY).amount).toBe(636);
  });

  it('店名の写真だけでも店名と日付が取れる', () => {
    expect(parseReceiptParts({ store: photos.store }, TODAY)).toMatchObject({
      amount: null,
      date: '2026-11-05',
      storeName: 'ローソン新宿西口店',
      items: [],
    });
  });

  it('何もなければすべて空', () => {
    expect(parseReceiptParts({}, TODAY)).toEqual({
      amount: null,
      date: null,
      storeName: null,
      items: [],
      payment: { method: null, cardLast4: null, brand: null },
    });
  });
});

describe('findPayment', () => {
  const payment = (text: string) => findPayment(text.split('\n').map(normalizeLine).filter(Boolean));

  it('クレジットのマスクされたカード番号から下4桁を取る', () => {
    expect(payment('クレジット VISA\nカード番号 ****-****-****-1234\nお支払 ¥686')).toEqual({
      method: 'credit',
      cardLast4: '1234',
      brand: 'VISA',
    });
  });

  it('いろいろなマスクの書き方', () => {
    expect(payment('XXXXXXXXXXXX5678').cardLast4).toBe('5678');
    expect(payment('会員番号 ＊＊＊＊ ＊＊＊＊ ＊＊＊＊ ９０１２').cardLast4).toBe('9012');
    expect(payment('411111******3456').cardLast4).toBe('3456');
    expect(payment('カード 末尾:7777').cardLast4).toBe('7777');
  });

  it('カードのブランド名だけでもクレジット', () => {
    expect(payment('JCB ¥1,200')).toMatchObject({ method: 'credit', brand: 'JCB' });
  });

  it('電子マネー・QR 決済・デビット', () => {
    expect(payment('交通系IC Suica ¥320')).toMatchObject({ method: 'emoney', brand: 'Suica' });
    expect(payment('PayPay ¥980')).toMatchObject({ method: 'qr', brand: 'PayPay' });
    expect(payment('デビット VISA ****1111')).toMatchObject({ method: 'debit', cardLast4: '1111' });
  });

  it('お預り・お釣りは現金', () => {
    expect(payment('お預り ¥1,000\nお釣り ¥314')).toEqual({ method: 'cash', cardLast4: null, brand: null });
  });

  it('お預りがあってもカード番号があればカード払い', () => {
    expect(payment('お預り ¥686\n************4321')).toEqual({ method: 'credit', cardLast4: '4321', brand: null });
  });

  it('「店舗ID」を電子マネーの iD と間違えない', () => {
    expect(payment('店舗ID 12345').method).toBeNull();
    expect(payment('iD ¥500').method).toBe('emoney');
  });

  it('電話番号や時刻は下4桁にしない', () => {
    expect(payment('TEL 03-1111-2222\n12:34').cardLast4).toBeNull();
  });
});

describe('matchPaymentMethod', () => {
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
  const methods = [
    method({ id: 'cash', name: '現金', kind: 'cash', accountId: 'wallet' }),
    method({ id: 'rakuten', name: '楽天カード', cardLast4: '1234', accountId: 'rakuten-card' }),
    method({ id: 'quic', name: 'QUICPay（JCB）', kind: 'touch', brand: 'QUICPay', accountId: 'jcb-card' }),
    method({ id: 'id', name: 'スマホの iD', kind: 'touch', brand: 'iD', cardLast4: '5678', accountId: 'smbc-card' }),
    method({ id: 'olive-credit', name: 'Olive クレジット', brand: 'Olive', accountId: 'olive-card' }),
    method({ id: 'olive-debit', name: 'Olive デビット', kind: 'debit', brand: 'Olive', accountId: 'smbc-bank' }),
    method({ id: 'paypay', name: 'PayPay', kind: 'qr', accountId: 'paypay-balance' }),
    method({ id: 'old', name: '昔のカード', cardLast4: '9999', archived: true }),
  ];
  const id = (payment: Parameters<typeof matchPaymentMethod>[0], list = methods) =>
    matchPaymentMethod(payment, list)?.id ?? null;

  it('下4桁が登録された支払い方法を選ぶ', () => {
    expect(id({ method: 'credit', cardLast4: '1234', brand: 'VISA' })).toBe('rakuten');
    expect(id({ method: 'credit', cardLast4: '5678', brand: null })).toBe('id');
  });

  it('ブランド（iD・QUICPay）で選ぶ', () => {
    expect(id({ method: 'emoney', cardLast4: null, brand: 'iD' })).toBe('id');
    expect(id({ method: 'emoney', cardLast4: null, brand: 'QUICPay' })).toBe('quic');
  });

  it('ブランドが名前に入っていれば選ぶ', () => {
    expect(id({ method: 'qr', cardLast4: null, brand: 'PayPay' })).toBe('paypay');
  });

  it('同じブランドが複数あれば種類（クレジット・デビット）で選ぶ', () => {
    expect(id({ method: 'credit', cardLast4: null, brand: 'Olive' })).toBe('olive-credit');
    expect(id({ method: 'debit', cardLast4: null, brand: 'Olive' })).toBe('olive-debit');
  });

  it('現金なら現金の支払い方法', () => {
    expect(id({ method: 'cash', cardLast4: null, brand: null })).toBe('cash');
  });

  it('知らない下4桁なら別のカードを勝手に選ばない', () => {
    expect(id({ method: 'credit', cardLast4: '0000', brand: null })).toBeNull();
  });

  it('アーカイブした支払い方法は選ばない', () => {
    expect(id({ method: 'credit', cardLast4: '9999', brand: null })).toBeNull();
  });

  it('番号がなくてもクレジットの支払い方法が1つだけならそれ', () => {
    const one = [methods[0], methods[1]];
    expect(id({ method: 'credit', cardLast4: null, brand: 'VISA' }, one)).toBe('rakuten');
    expect(id({ method: 'credit', cardLast4: null, brand: 'VISA' })).toBeNull();
  });

  it('何も分からなければ null', () => {
    expect(id({ method: null, cardLast4: null, brand: null })).toBeNull();
  });
});

describe('findPaymentMethodByName', () => {
  it('空白の有無に関係なく、長い名前を優先して見つける', () => {
    const methods = [
      {
        id: 'a',
        name: 'Olive',
        kind: 'credit',
        brand: 'Olive',
        accountId: null,
        cardLast4: null,
        sortOrder: 0,
        archived: false,
      },
      {
        id: 'b',
        name: 'Olive デビット',
        kind: 'debit',
        brand: 'Olive',
        accountId: null,
        cardLast4: null,
        sortOrder: 1,
        archived: false,
      },
    ] satisfies PaymentMethod[];
    expect(findPaymentMethodByName('パン 200円 Oliveデビットで', methods)?.id).toBe('b');
    expect(findPaymentMethodByName('パン 200円 Oliveで', methods)?.id).toBe('a');
    expect(findPaymentMethodByName('パン 200円', methods)).toBeNull();
  });
});

describe('parseReceiptParts の支払い', () => {
  it('支払いの写真からカード番号を読む', () => {
    const result = parseReceiptParts({ payment: 'クレジット\n****-****-****-1234\nお支払 ¥686' }, TODAY);
    expect(result.payment).toEqual({ method: 'credit', cardLast4: '1234', brand: null });
    expect(result.amount).toBe(686);
  });

  it('合計の写真に写った支払いの部分も見る', () => {
    expect(parseReceiptParts({ total: '合計 ¥686\nお預り ¥1,000\nお釣り ¥314' }, TODAY).payment.method).toBe('cash');
  });
});

describe('カード番号の読み直し', () => {
  it('カード番号の行を見分ける', () => {
    expect(isCardNumberLine('カー ド 番号 夫 赤寺_丈1 34')).toBe(true);
    expect(isCardNumberLine('会員番号 XXXXXXXXXXXX5678')).toBe(true);
    expect(isCardNumberLine('************4321')).toBe(true);
    expect(isCardNumberLine('承認番号 123456')).toBe(false);
    expect(isCardNumberLine('伝票番号 00123')).toBe(false);
    expect(isCardNumberLine('TEL 03-1111-2222')).toBe(false);
    expect(isCardNumberLine('お支払 ¥686')).toBe(false);
  });

  it('数字だけで読み直した結果から行末の4桁を取る', () => {
    expect(lastFourDigits('1234')).toBe('1234');
    expect(lastFourDigits('**** **** **** 1234')).toBe('1234');
    expect(lastFourDigits('-1234\n')).toBe('1234');
    expect(lastFourDigits('XXXXXXXXXXXX5678')).toBe('5678');
    expect(lastFourDigits('*\n      XXXXXXXXXXXX5678\n1')).toBe('5678');
    expect(lastFourDigits('134')).toBeNull();
    expect(lastFourDigits('12345')).toBeNull();
  });

  it('読み直した行は、崩れたマスク表記より優先される', () => {
    const text = `カード番号 XXX9134\n${cardRereadLine('1234')}`;
    expect(findPayment(text.split('\n').map(normalizeLine))).toMatchObject({ cardLast4: '1234' });
  });
});

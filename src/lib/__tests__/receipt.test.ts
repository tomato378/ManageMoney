import { DEFAULT_CATEGORIES } from '../defaults';
import { buildMemo, findItems, guessCategoryId, normalizeLine, parseReceipt, parseReceiptParts } from '../receipt';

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
    expect(parseReceiptParts(photos, TODAY)).toEqual({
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
    expect(parseReceiptParts({ store: photos.store }, TODAY)).toEqual({
      amount: null,
      date: '2026-11-05',
      storeName: 'ローソン新宿西口店',
      items: [],
    });
  });

  it('何もなければすべて空', () => {
    expect(parseReceiptParts({}, TODAY)).toEqual({ amount: null, date: null, storeName: null, items: [] });
  });
});

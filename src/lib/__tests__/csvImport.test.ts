import { importTransactions, saveAccount, saveTransaction, seedData } from '@/data/state';
import type { Account } from '@/types';
import {
  decodeCsv,
  detectColumns,
  detectFormat,
  guessAccount,
  findDuplicate,
  latestBalance,
  matchStatement,
  unmatchedRecords,
  parseCsv,
  parseDateCell,
  parseMoneyCell,
  readStatement,
  recordFixes,
  rowMemo,
  skipReason,
  suggestTransaction,
} from '../csvImport';
import { DEFAULT_CATEGORIES } from '../defaults';
import { buildTasks } from '../tasks';

const bank: Account = { id: 'bank', name: '三井住友銀行', type: 'bank', balance: 0, sortOrder: 1, archived: false };
const card: Account = { id: 'card', name: '楽天カード', type: 'credit', balance: 0, sortOrder: 2, archived: false };
const cash: Account = { id: 'cash', name: '財布', type: 'cash', balance: 0, sortOrder: 0, archived: false };
const ctx = { accounts: [cash, bank, card], categories: DEFAULT_CATEGORIES };

const read = (text: string, account: Account) => {
  const rows = parseCsv(text);
  return readStatement(rows, detectColumns(rows), account.type);
};

describe('セルの読み取り', () => {
  it('日付', () => {
    expect(parseDateCell('2026/12/9')).toBe('2026-12-09');
    expect(parseDateCell('2026-12-09')).toBe('2026-12-09');
    expect(parseDateCell('20261209')).toBe('2026-12-09');
    expect(parseDateCell('2026年12月9日')).toBe('2026-12-09');
    expect(parseDateCell('２０２６／１２／０９')).toBe('2026-12-09');
    expect(parseDateCell('26/12/09')).toBe('2026-12-09');
    expect(parseDateCell('2026/02/30')).toBeNull();
    expect(parseDateCell('ローソン')).toBeNull();
  });

  it('金額', () => {
    expect(parseMoneyCell('1,200')).toBe(1200);
    expect(parseMoneyCell('¥1,200')).toBe(1200);
    expect(parseMoneyCell('1200円')).toBe(1200);
    expect(parseMoneyCell('-1,200')).toBe(-1200);
    expect(parseMoneyCell('△1,200')).toBe(-1200);
    expect(parseMoneyCell('(1,200)')).toBe(-1200);
    expect(parseMoneyCell('')).toBeNull();
    expect(parseMoneyCell('1回払い')).toBeNull();
  });

  it('CSV："" の中のカンマ・改行・""', () => {
    expect(parseCsv('a,"b,c","d""e"\r\n"f\ng",h\n')).toEqual([
      ['a', 'b,c', 'd"e'],
      ['f\ng', 'h'],
    ]);
  });

  it('Shift_JIS の CSV も読める', () => {
    // テスト環境の TextDecoder は UTF-8 だけなので、ブラウザと同じく Shift_JIS も読める Node のものを使う
    const original = globalThis.TextDecoder;
    globalThis.TextDecoder = jest.requireActual<{ TextDecoder: typeof TextDecoder }>('util').TextDecoder;
    try {
      // 「日付」を Shift_JIS で
      expect(decodeCsv(new Uint8Array([0x93, 0xfa, 0x95, 0x74]))).toBe('日付');
      expect(decodeCsv(new TextEncoder().encode('﻿日付'))).toBe('日付');
    } finally {
      globalThis.TextDecoder = original;
    }
  });
});

describe('銀行の入出金明細', () => {
  it('出金・入金が別の列（見出しあり、残高あり）', () => {
    const csv = [
      '年月日,お引出し,お預入れ,お取り扱い内容,残高,メモ',
      '2026/12/1,"3,000",,ATM,"97,000",',
      '2026/12/5,,"250,000",ｷｭｳﾖ ｶﾌﾞｼｷｶﾞｲｼｬ,"347,000",',
      '2026/12/10,"5,000",,ﾗｸﾃﾝｶｰﾄﾞｻｰﾋﾞｽ,"342,000",',
    ].join('\r\n');
    const rows = read(csv, bank);
    expect(rows.map((r) => [r.date, r.direction, r.amount, r.description, r.balance])).toEqual([
      ['2026-12-01', 'out', 3000, 'ATM', 97000],
      ['2026-12-05', 'in', 250000, 'ｷｭｳﾖ ｶﾌﾞｼｷｶﾞｲｼｬ', 347000],
      ['2026-12-10', 'out', 5000, 'ﾗｸﾃﾝｶｰﾄﾞｻｰﾋﾞｽ', 342000],
    ]);
    expect(latestBalance(rows)).toEqual({ date: '2026-12-10', balance: 342000 });
  });

  it('入出金が 1 つの列（マイナスが出金）、新しい順', () => {
    const csv = [
      '取引日,入出金(円),残高(円),入出金先内容',
      '20261210,-500,99500,ｾﾌﾞﾝｲﾚﾌﾞﾝ',
      '20261201,100000,100000,ﾌﾘｺﾐ',
    ].join('\n');
    const rows = read(csv, bank);
    expect(rows.map((r) => [r.date, r.direction, r.amount])).toEqual([
      ['2026-12-10', 'out', 500],
      ['2026-12-01', 'in', 100000],
    ]);
    expect(latestBalance(rows)).toEqual({ date: '2026-12-10', balance: 99500 });
  });

  it('ATM の引き出しは財布への資金移動、給与は給与、それ以外の出金は支出', () => {
    const [atm, salary, other] = read(
      [
        '年月日,お引出し,お預入れ,お取り扱い内容,残高',
        '2026/12/1,3000,,ATM,1',
        '2026/12/5,,250000,ｷｭｳﾖ,1',
        '2026/12/6,800,,ｺﾝﾋﾞﾆ,1',
      ].join('\n'),
      bank,
    );
    expect(suggestTransaction(atm, bank, ctx)).toMatchObject({
      kind: 'transfer',
      accountId: 'bank',
      toAccountId: 'cash',
    });
    expect(suggestTransaction(salary, bank, ctx)).toMatchObject({
      kind: 'income',
      categoryId: 'salary',
      amount: 250000,
    });
    expect(suggestTransaction(other, bank, ctx)).toMatchObject({ kind: 'expense', accountId: 'bank', memo: 'ｺﾝﾋﾞﾆ' });
  });
});

describe('クレジットカードの利用明細', () => {
  it('見出しあり：利用日・利用店名・利用金額（支払日・支払総額の列は使わない）', () => {
    const csv = [
      '"利用日","利用店名・商品名","利用者","支払方法","利用金額","支払手数料","支払総額","支払月"',
      '"2026/11/20","セブン－イレブン","本人","1回払い","500","0","500","2027/01"',
      '"2026/11/25","返品 ユニクロ","本人","1回払い","-2,000","0","-2,000","2027/01"',
    ].join('\n');
    const rows = read(csv, card);
    expect(rows.map((r) => [r.date, r.direction, r.amount, r.description])).toEqual([
      ['2026-11-20', 'out', 500, 'セブン－イレブン'],
      ['2026-11-25', 'in', 2000, '返品 ユニクロ'],
    ]);
    expect(suggestTransaction(rows[0], card, ctx)).toMatchObject({
      kind: 'expense',
      accountId: 'card',
      categoryId: 'food',
    });
    expect(suggestTransaction(rows[1], card, ctx)).toMatchObject({ kind: 'income', accountId: 'card' });
  });

  it('見出しなし（1 行目は名前、最後は合計）：中身から列を推測する', () => {
    const csv = [
      '山田　太郎　様,4980-****-****-****,三井住友カード',
      '2026/11/20,ローソン,1200,１,１,1200,',
      '2026/11/28,ＪＲ東日本,2500,１,１,2500,',
      ',,,,,3700,',
    ].join('\n');
    const rows = read(csv, card);
    expect(rows.map((r) => [r.date, r.amount, r.description])).toEqual([
      ['2026-11-20', 1200, 'ローソン'],
      ['2026-11-28', 2500, 'ＪＲ東日本'],
    ]);
  });
});

describe('登録済みの取引と重なる行', () => {
  it('同じ口座・日・金額・向きなら重なる（自動の引き落としも）', () => {
    let data = saveAccount(saveAccount(seedData(), bank), card);
    data = saveTransaction(data, null, {
      kind: 'transfer',
      amount: 5000,
      categoryId: null,
      accountId: 'bank',
      toAccountId: 'card',
      date: '2026-12-10',
      memo: '',
    });
    const row = {
      line: 1,
      date: '2026-12-10',
      description: '',
      amount: 5000,
      direction: 'out' as const,
      balance: null,
    };
    expect(findDuplicate(row, 'bank', data.transactions)?.kind).toBe('transfer');
    expect(findDuplicate({ ...row, direction: 'in' }, 'bank', data.transactions)).toBeNull();
    expect(findDuplicate({ ...row, direction: 'in' }, 'card', data.transactions)?.kind).toBe('transfer');
    expect(findDuplicate({ ...row, amount: 5001 }, 'bank', data.transactions)).toBeNull();
    // 同じ取引は 1 行にだけ当てる
    expect(findDuplicate(row, 'bank', data.transactions, new Set([data.transactions[0].id]))).toBeNull();
  });
});

describe('アプリの記録との突き合わせ', () => {
  const row = (line: number, date: string, amount: number) => ({
    line,
    date,
    description: '',
    amount,
    direction: 'out' as const,
    balance: null,
  });
  const tx = (date: string, amount: number, memo = '') => ({
    kind: 'expense' as const,
    amount,
    categoryId: 'food',
    accountId: 'card',
    toAccountId: null,
    date,
    memo,
  });

  it('同じ日付を先に当て、残りは ±3 日までのずれで当てる', () => {
    let data = saveAccount(seedData(), { ...card });
    data = saveTransaction(data, null, tx('2026-12-01', 150, 'a'));
    data = saveTransaction(data, null, tx('2026-12-02', 150, 'b'));
    data = saveTransaction(data, null, tx('2026-12-03', 980, 'レシート'));
    data = saveTransaction(data, null, tx('2026-11-20', 500, '期間外'));
    const rows = [
      row(1, '2026-12-02', 150),
      row(2, '2026-12-01', 150),
      row(3, '2026-12-05', 980),
      row(4, '2026-12-08', 980),
    ];
    const matched = matchStatement(rows, 'card', data.transactions);
    expect(matched.get(1)?.memo).toBe('b');
    expect(matched.get(2)?.memo).toBe('a');
    // 12/3 のレシートは、2 日ずれた 12/5 の行に当たる。12/8 の行（5 日ずれ）は記録が無い
    expect(matched.get(3)?.memo).toBe('レシート');
    expect(matched.has(4)).toBe(false);
    expect(unmatchedRecords(rows, 'card', data.transactions, matched)).toEqual([]);
  });

  it('明細の期間にあって、どの行にも当たらない記録を出す', () => {
    let data = saveAccount(seedData(), { ...card });
    data = saveTransaction(data, null, tx('2026-12-04', 300, '明細に無い'));
    const rows = [row(1, '2026-12-01', 150), row(2, '2026-12-08', 980)];
    const matched = matchStatement(rows, 'card', data.transactions);
    expect(unmatchedRecords(rows, 'card', data.transactions, matched).map((t) => t.memo)).toEqual(['明細に無い']);
  });

  it('店名からカテゴリがわからない支出は「あとで記入」にする', () => {
    expect(suggestTransaction({ ...row(1, '2026-12-01', 1200), description: 'ｶ)ﾅｿﾞﾉﾐｾ' }, card, ctx).categoryId).toBe(
      'unfilled',
    );
  });
});

describe('importTransactions', () => {
  const inputs = [
    {
      kind: 'expense' as const,
      amount: 800,
      categoryId: 'food',
      accountId: 'bank',
      toAccountId: null,
      date: '2026-12-06',
      memo: 'ｺﾝﾋﾞﾆ',
    },
    {
      kind: 'income' as const,
      amount: 250000,
      categoryId: 'salary',
      accountId: 'bank',
      toAccountId: null,
      date: '2026-12-05',
      memo: 'ｷｭｳﾖ',
    },
  ];

  it('取引を登録し、CSV の最後の日付の時点の残高に合わせて確認済みにする', () => {
    const data = importTransactions(saveAccount(seedData(), { ...bank, balance: 1000 }), 'bank', inputs, {
      balance: { amount: 300000, date: '2026-12-06' },
    });
    expect(data.transactions).toHaveLength(2);
    expect(data.accounts.find((a) => a.id === 'bank')).toMatchObject({
      balance: 300000,
      balanceCheckedAt: '2026-12-06',
      balanceCheckedTime: null,
    });
  });

  it('CSV より後のアプリの取引は、CSV の残高に足す', () => {
    let data = saveAccount(seedData(), { ...bank, balance: 1000 });
    data = saveTransaction(data, null, { ...inputs[0], amount: 500, date: '2026-12-08', memo: 'あとの支出' });
    data = importTransactions(data, 'bank', inputs, { balance: { amount: 300000, date: '2026-12-06' } });
    expect(data.accounts.find((a) => a.id === 'bank')!.balance).toBe(300000 - 500);
  });

  it('差額を記録すると、記録していない支出として残り、残高は CSV のとおり', () => {
    const data = importTransactions(saveAccount(seedData(), { ...bank, balance: 1000 }), 'bank', inputs, {
      balance: { amount: 248000, date: '2026-12-06' },
      recordDiff: { categoryId: 'unknown' },
    });
    // 記録では 1000 - 800 + 250000 = 250200。CSV は 248000 なので 2200 足りない
    const diff = data.transactions.find((t) => t.memo.includes('残高の差額'));
    expect(diff).toMatchObject({ kind: 'expense', amount: 2200, categoryId: 'unknown', date: '2026-12-06' });
    expect(data.accounts.find((a) => a.id === 'bank')!.balance).toBe(248000);
  });

  it('残高が無ければ、残高は取引のぶん動き、確認をお願いする', () => {
    const data = importTransactions(
      saveAccount(seedData(), { ...bank, balance: 1000, balanceCheckedAt: '2026-12-01' }),
      'bank',
      inputs,
      { balance: null },
    );
    expect(data.accounts.find((a) => a.id === 'bank')).toMatchObject({
      balance: 1000 - 800 + 250000,
      balanceCheckedAt: '2026-12-01',
      balanceCheckRequested: true,
    });
  });
});

describe('PayPay の取引履歴', () => {
  const paypay: Account = { id: 'paypay', name: 'PayPay', type: 'other', balance: 0, sortOrder: 3, archived: false };
  const sbi: Account = { id: 'sbi', name: 'SBI新生銀行', type: 'bank', balance: 0, sortOrder: 4, archived: false };
  const accounts = [cash, bank, sbi, paypay];
  const ppCtx = { accounts, categories: DEFAULT_CATEGORIES };
  const csv = [
    '\uFEFF取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号',
    '2026/12/09 21:01:14,-,400,-,-,-,JP,受け取った金額,山田花子,PayPay残高,-,-,0001',
    '2026/12/09 16:03:35,870,-,-,-,-,-,送った金額,山田花子,PayPay残高,-,-,0002',
    '2026/12/09 13:01:34,-,"20,000",-,-,-,-,チャージ,PayPay,ＳＢＩ新生銀行 *****59,-,-,0003',
    '2026/12/08 12:00:00,580,-,-,-,-,-,支払い,セブン-イレブン - 横浜店,PayPay残高,-,-,0004',
    '2026/12/07 12:00:00,1200,-,-,-,-,-,支払い,ファミリーマート - 都筑店,クレジット VISA 1234,-,-,0005',
    '2026/12/06 12:00:00,100,-,-,-,-,-,投資,PayPayポイント運用,PayPayポイント,-,-,0006',
    '2026/12/05 12:00:00,-,30,-,-,-,JP,ポイント、残高の獲得,マクドナルド,PayPayポイント,-,-,0007',
  ].join('\n');
  const parsed = parseCsv(csv);
  const mapping = detectColumns(parsed);
  const rows = readStatement(parsed, mapping, 'other');

  it('内容・相手・取引方法の列を見分ける', () => {
    expect(mapping).toMatchObject({ date: 0, withdrawal: 1, deposit: 2, description: 7, counterparty: 8, method: 9 });
    expect(rows).toHaveLength(7);
  });

  it('メモは「送った：相手」、支払いは店名だけ', () => {
    expect(rows.map(rowMemo).slice(0, 4)).toEqual([
      '受け取った：山田花子',
      '送った：山田花子',
      'チャージ：PayPay',
      'セブン-イレブン - 横浜店',
    ]);
    expect(rowMemo({ description: 'カード利用', counterparty: '' })).toBe('カード利用');
  });

  it('店名からカテゴリを選び、送金・受け取りは「あとで記入」', () => {
    expect(suggestTransaction(rows[3], paypay, ppCtx)).toMatchObject({ kind: 'expense', categoryId: 'food' });
    expect(suggestTransaction(rows[1], paypay, ppCtx)).toMatchObject({
      kind: 'expense',
      categoryId: 'unfilled',
      memo: '送った：山田花子',
    });
    expect(suggestTransaction(rows[0], paypay, ppCtx)).toMatchObject({
      kind: 'income',
      accountId: 'paypay',
      categoryId: 'unfilled-income',
    });
  });

  it('チャージは自分で資金移動を入力するので外す。取り込むなら取引方法の銀行からの資金移動', () => {
    expect(skipReason(rows[2], paypay)).toBe('charge');
    expect(suggestTransaction(rows[2], paypay, ppCtx)).toMatchObject({
      kind: 'transfer',
      accountId: 'sbi',
      toAccountId: 'paypay',
      amount: 20000,
    });
  });

  it('カードで払った分とポイントの分は、PayPay の残高が動かないので外す', () => {
    expect(rows.map((r) => skipReason(r, paypay))).toEqual([null, null, 'charge', null, 'card', 'point', 'point']);
    // カードがあれば、そのカードの支出の案にする
    const pm = {
      id: 'pm',
      name: 'PayPayカード',
      kind: 'credit' as const,
      brand: null,
      accountId: 'card',
      cardLast4: '1234',
      sortOrder: 0,
      archived: false,
    };
    const withCard = {
      ...ppCtx,
      accounts: [...accounts, card, { ...card, id: 'card2', name: '別のカード' }],
      paymentMethods: [pm],
    };
    expect(suggestTransaction(rows[4], paypay, withCard)).toMatchObject({ kind: 'expense', accountId: 'card' });
    // 銀行・カードの明細には取引方法の列が無いので、今までどおり
    expect(
      read('日付,摘要,お引出し,お預入れ,残高\n2026/12/01,ｺﾝﾋﾞﾆ,800,,1000', bank).map((r) => skipReason(r, bank)),
    ).toEqual([null]);
  });

  it('前の取り込みで内容だけになったメモを直し、カード払い・ポイント・チャージの記録は消す（手で入れた記録は変えない）', () => {
    let data = saveAccount(saveAccount(seedData(), paypay), sbi);
    const old = (row: (typeof rows)[number], memo = row.description) =>
      ({
        kind: row.direction === 'out' ? 'expense' : 'income',
        amount: row.amount,
        categoryId: row.direction === 'out' ? 'unknown' : 'other-income',
        accountId: 'paypay',
        toAccountId: null,
        paymentMethodId: null,
        date: row.date,
        memo,
      }) as const;
    data = saveTransaction(data, null, old(rows[1]));
    data = saveTransaction(data, null, old(rows[2]));
    data = saveTransaction(data, null, old(rows[3]));
    data = saveTransaction(data, null, old(rows[4]));
    data = saveTransaction(data, null, old(rows[5]));
    data = saveTransaction(data, null, old(rows[0], 'お昼代の返し'));
    const paypayBalance = data.accounts.find((a) => a.id === 'paypay')!.balance;
    const ctxNow = { ...ppCtx, accounts: data.accounts, categories: data.categories };
    const matched = matchStatement(rows, 'paypay', data.transactions);
    const fixes = recordFixes(rows, paypay, matched, data.transactions, ctxNow);
    expect(fixes.map((f) => [f.tx.memo, f.action, f.patch])).toEqual([
      ['送った金額', 'memo', { memo: '送った：山田花子', categoryId: 'unfilled' }],
      ['チャージ', 'remove', {}],
      ['支払い', 'memo', { memo: 'セブン-イレブン - 横浜店', categoryId: 'food' }],
      ['支払い', 'remove', {}],
      ['投資', 'remove', {}],
    ]);

    data = importTransactions(data, 'paypay', [], {
      balance: null,
      fixes: fixes.map((f) => ({ id: f.tx.id, patch: f.action === 'remove' ? null : f.patch })),
    });
    expect(data.transactions.map((t) => t.memo).sort()).toEqual([
      'お昼代の返し',
      'セブン-イレブン - 横浜店',
      '送った：山田花子',
    ]);
    // メモを直しても残高は変わらず、間違って引いていたカード払い・ポイントの分は戻り、収入にしていたチャージの分は減る
    expect(data.accounts.find((a) => a.id === 'paypay')!.balance).toBe(paypayBalance + 1200 + 100 - 20000);
  });
});

describe('あとで記入', () => {
  it('取引があれば「やること」に出る', () => {
    let data = seedData();
    const base = { accountId: 'cash', toAccountId: null, paymentMethodId: null, date: '2026-12-09', memo: '' };
    data = saveTransaction(data, null, { ...base, kind: 'expense', amount: 870, categoryId: 'unfilled' });
    data = saveTransaction(data, null, { ...base, kind: 'income', amount: 400, categoryId: 'unfilled-income' });
    data = saveTransaction(data, null, { ...base, kind: 'expense', amount: 100, categoryId: 'food' });
    const task = buildTasks(data, '2026-12-10').find((t) => t.kind === 'fill');
    expect(task).toMatchObject({ title: '「あとで記入」の取引が 2 件あります', href: '/unfilled' });
  });
});

describe('銀行・電子マネーごとの形式', () => {
  const paypayBank: Account = {
    id: 'ppb',
    name: 'paypay銀行',
    type: 'bank',
    balance: 0,
    sortOrder: 5,
    archived: false,
  };
  const shinsei: Account = { id: 'sbi', name: 'SBI新生銀行', type: 'bank', balance: 0, sortOrder: 4, archived: false };
  const paypay: Account = { id: 'pp', name: 'paypay', type: 'other', balance: 0, sortOrder: 6, archived: false };
  const accounts = [cash, bank, card, shinsei, paypayBank, paypay];
  const load = (text: string, account: Account) => {
    const rows = parseCsv(text);
    const mapping = detectColumns(rows);
    const format = detectFormat(rows, mapping);
    return {
      format: format?.id,
      account: format ? guessAccount(format, accounts)?.id : undefined,
      rows: readStatement(rows, mapping, account.type).map((r) => [r.date, r.direction, r.amount, r.description]),
    };
  };

  it('三井住友銀行', () => {
    const csv =
      '年月日,お引出し,お預入れ,お取り扱い内容,残高,メモ,ラベル\n2026/12/01,800,,ｶ-ﾄﾞ,99200,,\n2026/12/02,,1000,ﾌﾘｺﾐ ﾔﾏﾀﾞ,100200,,';
    expect(load(csv, bank)).toEqual({
      format: 'smbc',
      account: 'bank',
      rows: [
        ['2026-12-01', 'out', 800, 'ｶ-ﾄﾞ'],
        ['2026-12-02', 'in', 1000, 'ﾌﾘｺﾐ ﾔﾏﾀﾞ'],
      ],
    });
  });

  it('SBI新生銀行（お支払金額・お預り金額）', () => {
    const csv =
      '取引日,照会番号,摘要,お支払金額,お預り金額,残高\n2026/12/01,1,振込 ﾔﾏﾀﾞ,800,,99200\n2026/12/02,2,利息,,1,99201';
    expect(load(csv, shinsei)).toEqual({
      format: 'shinsei',
      account: 'sbi',
      rows: [
        ['2026-12-01', 'out', 800, '振込 ﾔﾏﾀﾞ'],
        ['2026-12-02', 'in', 1, '利息'],
      ],
    });
  });

  it('PayPay銀行（日付が年・月・日の列に分かれている）', () => {
    const csv =
      '操作日(年),操作日(月),操作日(日),操作時刻(時),操作時刻(分),操作時刻(秒),取引順番号,摘要,お支払金額,お預り金額,残高,メモ\n' +
      '2026,12,01,10,00,00,1,Vデビット ｾﾌﾞﾝ,800,,99200,\n2026,12,02,10,00,00,2,振込 ﾔﾏﾀﾞ,,1000,100200,';
    expect(load(csv, paypayBank)).toEqual({
      format: 'paypay-bank',
      account: 'ppb',
      rows: [
        ['2026-12-01', 'out', 800, 'Vデビット ｾﾌﾞﾝ'],
        ['2026-12-02', 'in', 1000, '振込 ﾔﾏﾀﾞ'],
      ],
    });
  });

  it('PayPay の取引履歴は PayPay の口座（PayPay銀行ではない）', () => {
    const csv =
      '取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号\n' +
      '2026/12/09 16:03:35,870,-,-,-,-,-,送った金額,山田花子,PayPay残高,-,-,0002';
    expect(load(csv, paypay)).toMatchObject({ format: 'paypay', account: 'pp' });
  });

  it('カードの利用明細は、カードが 1 枚ならそのカード', () => {
    const csv =
      '利用日,利用店名・商品名,利用者,支払区分,利用金額,手数料,支払総額\n2026/12/01,セブン-イレブン,本人,1回,800,0,800';
    expect(load(csv, card)).toEqual({
      format: 'card',
      account: 'card',
      rows: [['2026-12-01', 'out', 800, 'セブン-イレブン']],
    });
  });
});

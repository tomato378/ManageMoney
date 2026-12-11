import { importTransactions, saveAccount, saveTransaction, seedData } from '@/data/state';
import type { Account } from '@/types';
import {
  decodeCsv,
  detectColumns,
  detectFormat,
  findLinked,
  guessAccount,
  mergedTransfer,
  statementTotal,
  findDuplicate,
  latestBalance,
  importKeyOf,
  matchStatement,
  unmatchedRecords,
  parseCsv,
  parseDateCell,
  parseMoneyCell,
  readStatement,
  recordFixes,
  rowMemo,
  skipReason,
  feeRefundLines,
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
    expect(suggestTransaction(other, bank, ctx)).toMatchObject({
      kind: 'expense',
      accountId: 'bank',
      memo: 'コンビニ',
    });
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
    expect(rows.map((r) => rowMemo(r)).slice(0, 4)).toEqual([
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
      ['送った金額', 'memo', { memo: '送った：山田花子', categoryId: 'unfilled', importKey: 'paypay|ref:0002:out' }],
      ['チャージ', 'remove', {}],
      ['支払い', 'memo', { memo: 'セブン-イレブン - 横浜店', categoryId: 'food', importKey: 'paypay|ref:0004:out' }],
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

  it('SBI新生銀行（全欄が "" 囲み、新しい順）', () => {
    const csv =
      '"取引日","摘要","出金金額","入金金額","残高","メモ"\n' +
      '"2026/11/20","ことら ﾔﾏﾀﾞ ﾀﾛｳ","20000","","500000",""\n' +
      '"2026/11/10","振込 ｶ)ｻﾝﾌﾟﾙ1475707","","50000","520000",""';
    expect(load(csv, shinsei)).toEqual({
      format: 'shinsei',
      account: 'sbi',
      rows: [
        ['2026-11-20', 'out', 20000, 'ことら ﾔﾏﾀﾞ ﾀﾛｳ'],
        ['2026-11-10', 'in', 50000, '振込 ｶ)ｻﾝﾌﾟﾙ1475707'],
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

describe('明細CSVの形式メモのとおり', () => {
  const acc = (id: string, name: string, type: Account['type']): Account => ({
    id,
    name,
    type,
    balance: 0,
    sortOrder: 0,
    archived: false,
  });
  const wallet = acc('cash', '財布', 'cash');
  const smbc = acc('smbc', '三井住友銀行', 'bank');
  const sbi = acc('sbi', 'SBI新生銀行', 'bank');
  const teiki = acc('teiki', 'SBI新生 円定期', 'bank');
  const pp = acc('pp', 'paypay', 'other');
  const saison = acc('saison', 'セゾンカード', 'credit');
  const olive = acc('olive', 'Oliveクレジット', 'credit');
  const ppCard = acc('ppc', 'PayPayカード', 'credit');
  const accounts = [wallet, smbc, sbi, teiki, pp, saison, olive, ppCard];
  const categories = [
    ...DEFAULT_CATEGORIES,
    { id: 'fee', name: '手数料', kind: 'expense' as const, icon: 'cash', color: '#000', sortOrder: 20 },
  ];
  const c = { accounts, categories };
  const load = (text: string, account: Account) => {
    const rows = parseCsv(text);
    const mapping = detectColumns(rows);
    const statement = readStatement(rows, mapping, account.type);
    return {
      format: detectFormat(rows, mapping),
      total: statementTotal(rows, mapping),
      statement,
      plans: statement.map((r) => {
        const t = suggestTransaction(r, account, c);
        return [
          rowMemo(r, account.type),
          t.kind,
          t.kind === 'transfer' ? `${t.accountId}->${t.toAccountId}` : t.categoryId,
        ];
      }),
    };
  };

  it('セゾンカード：3 行目の今回ご請求額と合計が合う、QP/ を外す、長音の - を ー に、補足の行は読まない', () => {
    const csv = [
      'カード名称,セゾンパール・アメリカン・エキスプレス・カード　デジタル',
      'お支払日,2026/11/04',
      '今回ご請求額,0000001576',
      '',
      '利用日,ご利用店名及び商品名,本人・家族区分,支払区分名称,締前入金区分,利用金額,備考',
      '2026/09/16,QP/ﾄﾞﾄ-ﾙｺ-ﾋ-,,1回,,570,',
      '2026/09/18,QP/ローソン,,1回,,406,',
      '2026/10/08,ANTHROPIC,,1回,,600,現地通貨額:3.65 USD',
      ',(SAN FRANCISCO),,,,,円換算レート:10/09 164.3637',
    ].join('\n');
    const r = load(csv, saison);
    expect(r.format?.id).toBe('saison');
    expect(guessAccount(r.format!, accounts)?.id).toBe('saison');
    expect(r.total).toBe(1576);
    expect(r.statement.reduce((sum, x) => sum + x.amount, 0)).toBe(1576);
    expect(r.plans).toEqual([
      ['ドトールコーヒー', 'expense', 'food'],
      ['ローソン', 'expense', 'food'],
      ['ANTHROPIC', 'expense', 'unfilled'],
    ]);
  });

  it('Olive クレジット：見出しなし、最後の行は合計、全角・長音の揺れをそろえる', () => {
    const csv = [
      '山田　太郎　様,4980-00**-****-****,Ｏｌｉｖｅ／クレジット',
      '2026/10/01,ローソン,324,１,１,324,',
      '2026/10/03,フアミリ―マ―トツクバ,3308,１,１,3308,',
      ',,,,,3632,',
    ].join('\n');
    const r = load(csv, olive);
    expect(r.format?.id).toBe('olive');
    expect(guessAccount(r.format!, accounts)?.id).toBe('olive');
    expect(r.total).toBe(3632);
    expect(r.plans.map((p) => p[0])).toEqual(['ローソン', 'フアミリーマートツクバ']);
    expect(r.statement.map((x) => x.amount)).toEqual([324, 3308]);
  });

  it('三井住友銀行：デビット（iD）・ATM・カード手数料・Olive の引き落とし、新しい順の残高', () => {
    const csv = [
      '年月日,お引出し,お預入れ,お取り扱い内容,残高,メモ,ラベル',
      '2026/11/9,100,,"V100001",50000,"",',
      '2026/11/6,,20000,"CT ﾔﾏﾀﾞ ﾀﾛｳ",50100,"",',
      '2026/11/4,360,,"V100003　さくら大学　食堂／ｉＤ",30200,"",',
      '2026/10/26,31000,,"ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ",30560,"",',
      '2026/10/2,330,,"カード手数料",61890,"",',
      '2026/10/2,20000,,"カード　ｾﾌﾞﾝXX0000",62220,"",',
    ].join('\n');
    const r = load(csv, smbc);
    expect(r.format?.id).toBe('smbc');
    expect(guessAccount(r.format!, accounts)?.id).toBe('smbc');
    expect(latestBalance(r.statement)).toEqual({ date: '2026-11-09', balance: 50000 });
    expect(r.plans).toEqual([
      ['デビット払い', 'expense', 'unfilled'],
      ['CT ヤマダ タロウ', 'income', 'unfilled-income'],
      ['さくら大学 食堂', 'expense', 'food'],
      ['ミツイスミトモカ-ド (カ', 'transfer', 'smbc->olive'],
      ['カード手数料', 'expense', 'fee'],
      ['カード セブンXX0000', 'transfer', 'smbc->cash'],
    ]);
  });

  it('SBI新生銀行：ことら・振込手数料と返金・振込・定期の満期・セゾン・税・利息・ATM 入金・PayPay・給与', () => {
    const csv = [
      '"取引日","摘要","出金金額","入金金額","残高","メモ"',
      '"2026/11/20","ことら ﾔﾏﾀﾞ ﾀﾛｳ","20000","","500000",""',
      '"2026/11/17","振込手数料","","75","520000",""',
      '"2026/11/17","振込手数料","75","","519925",""',
      '"2026/11/10","振込 ｶ)ｻﾝﾌﾟﾙ1475707","","50000","520000",""',
      '"2026/11/07","満期解約 パワーダイレクト円定期30","","300100","470000",""',
      '"2026/11/04","ｾｿﾞﾝ","18000","","169900",""',
      '"2026/11/01","国税","39","","187900",""',
      '"2026/11/01","税引前利息","","255","187939",""',
      '"2026/10/05","ATM 現金入金（提携取引）","","5000","187684",""',
      '"2026/09/23","PayPay","10000","","182684",""',
      '"2026/09/10","給与 ｶ)ｻﾝﾌﾟﾙｼｮｳｼﾞ","","19833","192684",""',
    ].join('\n');
    const r = load(csv, sbi);
    expect(r.format?.id).toBe('shinsei');
    expect(guessAccount(r.format!, accounts)?.id).toBe('sbi');
    expect(latestBalance(r.statement)).toEqual({ date: '2026-11-20', balance: 500000 });
    expect(r.plans).toEqual([
      ['ことら ヤマダ タロウ', 'expense', 'unfilled'],
      ['振込手数料', 'income', 'other-income'],
      ['振込手数料', 'expense', 'fee'],
      ['振込 カ)サンプル', 'income', 'unfilled-income'],
      ['満期解約 パワーダイレクト円定期30', 'transfer', 'teiki->sbi'],
      ['セゾン', 'transfer', 'sbi->saison'],
      ['国税', 'expense', 'other-expense'],
      ['税引前利息', 'income', 'other-income'],
      ['ATM 現金入金(提携取引)', 'transfer', 'cash->sbi'],
      ['PayPay', 'transfer', 'sbi->pp'],
      ['給与 カ)サンプルショウジ', 'income', 'salary'],
    ]);
    // 同じ日・同じ金額の振込手数料も、残高で別の行として見分ける
    expect(new Set(r.statement.map((x) => x.key)).size).toBe(r.statement.length);
    // 手数料とその返金は差し引き 0 円なので、最初から外す
    const fees = feeRefundLines(r.statement);
    expect(r.statement.map((x) => skipReason(x, sbi, fees))).toEqual([
      null,
      'fee',
      'fee',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('手数料の返金：返金の無い手数料・別の日・別の額は外さない。前に取り込んだ手数料と返金は消す案', () => {
    const csv = [
      '"取引日","摘要","出金金額","入金金額","残高","メモ"',
      '"2026/12/10","振込手数料","","75","1000",""',
      '"2026/12/10","振込手数料","75","","925",""',
      '"2026/12/09","振込手数料","","75","1000",""',
      '"2026/12/08","振込手数料","75","","925",""',
      '"2026/12/05","ATM手数料","110","","1000",""',
      '"2026/12/03","振込手数料","","50","1110",""',
    ].join('\n');
    const r = load(csv, sbi);
    const fees = feeRefundLines(r.statement);
    expect(r.statement.map((x) => skipReason(x, sbi, fees))).toEqual(['fee', 'fee', null, null, null, null]);
    // 前に取り込んだ「振込手数料」と「振込手数料（返金）」は消す案になる
    let data = seedData();
    data = saveAccount(data, sbi);
    for (const row of r.statement.slice(0, 2)) data = saveTransaction(data, null, suggestTransaction(row, sbi, c));
    const matched = matchStatement(r.statement, sbi.id, data.transactions);
    const fixes = recordFixes(r.statement, sbi, matched, data.transactions, c);
    expect(
      fixes
        .filter((f) => f.action === 'remove')
        .map((f) => f.tx.memo)
        .sort(),
    ).toEqual(['振込手数料', '振込手数料（返金）']);
  });

  it('PayPay：PayPayカードの支払い・カードの請求・送金・ポイント', () => {
    const csv = [
      '取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号',
      '2026/11/20 21:23:39,-,"1,557",-,-,-,JP,受け取った金額,たろう,PayPay残高,-,-,001',
      '2026/11/17 19:43:37,"1,180",-,-,-,-,-,支払い,Delivery Shop,クレジット VISA 0000,ー回払い,-,002',
      '2026/11/15 04:49:48,1,-,-,-,-,-,投資,PayPayポイント運用,PayPayポイント,-,-,003',
      '2026/11/08 08:07:03,300,-,-,-,-,-,送った金額,はなこ,PayPay残高,-,-,004',
      '2026/10/06 07:06:02,520,-,-,-,-,-,支払い,PayPayカード請求,PayPay残高,-,-,006',
    ].join('\n');
    const r = load(csv, pp);
    expect(r.format?.id).toBe('paypay');
    expect(r.plans).toEqual([
      ['受け取った：たろう', 'income', 'unfilled-income'],
      ['Delivery Shop', 'expense', 'unfilled'],
      ['投資：PayPayポイント運用', 'expense', 'unfilled'],
      ['送った：はなこ', 'expense', 'unfilled'],
      ['PayPayカード請求', 'transfer', 'pp->ppc'],
    ]);
    // PayPay カードで払った分は PayPay カードの支出、目印は取引番号
    const cardRow = suggestTransaction(r.statement[1], pp, c);
    expect(cardRow).toMatchObject({ accountId: 'ppc', importKey: 'pp|ref:002:out' });
  });

  it('前に取り込んだ行は目印で当てる（同じ金額の別の行には当てない）', () => {
    const rows = read(
      '年月日,お引出し,お預入れ,お取り扱い内容,残高\n2026/11/4,360,,V1,1000\n2026/11/5,360,,V2,640',
      smbc,
    );
    let data = seedData();
    const first = suggestTransaction(rows[0], smbc, c);
    data = saveTransaction(data, null, first);
    const matched = matchStatement(rows, 'smbc', data.transactions);
    expect([...matched.keys()]).toEqual([rows[0].line]);
  });

  it('前の取り込みで入った記録には「明細から」の印を付ける。手で入れた記録には付けない', () => {
    const rows = read(
      '年月日,お引出し,お預入れ,お取り扱い内容,残高\n2026/10/2,330,,カード手数料,61890\n2026/10/3,500,,ｺﾝﾋﾞﾆ,61390',
      smbc,
    );
    let data = seedData();
    const base = { toAccountId: null, paymentMethodId: null, accountId: 'smbc', kind: 'expense' as const };
    // 前の取り込み（メモが明細の内容のまま、目印なし）
    data = saveTransaction(data, null, {
      ...base,
      amount: 330,
      categoryId: 'fee',
      date: '2026-10-02',
      memo: 'カード手数料',
    });
    // 手で入れた記録（メモなし）
    data = saveTransaction(data, null, { ...base, amount: 500, categoryId: 'food', date: '2026-10-03', memo: '' });
    const matched = matchStatement(rows, 'smbc', data.transactions);
    const fixes = recordFixes(rows, smbc, matched, data.transactions, c);
    expect(fixes.map((f) => [f.action, f.patch])).toEqual([
      ['mark', { importKey: importKeyOf('smbc', rows[0]) }],
      ['memo', { memo: 'コンビニ' }],
    ]);
  });

  it('ほかの口座の明細から入った記録（まとめた資金移動など）には、目印が違っても当てる', () => {
    let data = seedData();
    data = saveTransaction(data, null, {
      kind: 'transfer',
      amount: 20000,
      categoryId: null,
      accountId: 'sbi',
      toAccountId: 'smbc',
      paymentMethodId: null,
      date: '2026-11-06',
      memo: 'CT ヤマダ タロウ',
      importKey: 'smbc|2026-11-06:20000:in:ctﾔﾏﾀﾞﾀﾛｳ:50100#1',
    });
    const rows = read(
      '"取引日","摘要","出金金額","入金金額","残高","メモ"\n"2026/11/05","ことら ﾔﾏﾀﾞ ﾀﾛｳ","20000","","500000",""',
      sbi,
    );
    expect(matchStatement(rows, 'sbi', data.transactions).size).toBe(1);
  });

  it('自分あてのことら送金は、2 つの銀行の記録を資金移動 1 件にまとめる。財布の記録は口座を付け替える', () => {
    let data = seedData();
    const base = { toAccountId: null, paymentMethodId: null };
    // SBI新生銀行の明細から先に取り込んだ「ことら」の出金
    data = saveTransaction(data, null, {
      ...base,
      kind: 'expense',
      amount: 20000,
      categoryId: 'unfilled',
      accountId: 'sbi',
      date: '2026-11-05',
      memo: 'ことら ヤマダ タロウ',
      importKey: 'sbi|x',
    });
    // レシートで財布の支出として記録した食堂
    data = saveTransaction(data, null, {
      ...base,
      kind: 'expense',
      amount: 360,
      categoryId: 'food',
      accountId: 'cash',
      date: '2026-11-03',
      memo: '食堂',
    });
    const rows = read(
      '年月日,お引出し,お預入れ,お取り扱い内容,残高\n2026/11/6,,20000,CT ﾔﾏﾀﾞ ﾀﾛｳ,50100\n2026/11/4,360,,V100003 食堂／ｉＤ,30200',
      smbc,
    );
    const used = new Set<string>();
    const ct = findLinked(rows[0], smbc, data.transactions, accounts, used);
    expect(ct).toMatchObject({ mode: 'merge', tx: { accountId: 'sbi', amount: 20000 } });
    expect(mergedTransfer(suggestTransaction(rows[0], smbc, c), rows[0], smbc, ct!.tx)).toMatchObject({
      kind: 'transfer',
      accountId: 'sbi',
      toAccountId: 'smbc',
      // 日付はお金が出た日（SBI の 11/5）
      date: '2026-11-05',
    });
    const debit = findLinked(rows[1], smbc, data.transactions, accounts, used);
    expect(debit).toMatchObject({ mode: 'relink', tx: { accountId: 'cash', memo: '食堂' } });
  });
});

import { importTransactions, saveAccount, saveTransaction, seedData } from '@/data/state';
import type { Account } from '@/types';
import {
  decodeCsv,
  detectColumns,
  findDuplicate,
  latestBalance,
  parseCsv,
  parseDateCell,
  parseMoneyCell,
  readStatement,
  suggestTransaction,
} from '../csvImport';
import { DEFAULT_CATEGORIES } from '../defaults';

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

  it('取引を登録し、CSV の残高に合わせて確認済みにする', () => {
    const data = importTransactions(saveAccount(seedData(), { ...bank, balance: 1000 }), 'bank', inputs, {
      balance: 300000,
      today: '2026-12-09',
    });
    expect(data.transactions).toHaveLength(2);
    expect(data.accounts.find((a) => a.id === 'bank')).toMatchObject({
      balance: 300000,
      balanceCheckedAt: '2026-12-09',
    });
  });

  it('残高が無ければ、残高は取引のぶん動き、確認をお願いする', () => {
    const data = importTransactions(
      saveAccount(seedData(), { ...bank, balance: 1000, balanceCheckedAt: '2026-12-01' }),
      'bank',
      inputs,
      { balance: null, today: '2026-12-09' },
    );
    expect(data.accounts.find((a) => a.id === 'bank')).toMatchObject({
      balance: 1000 - 800 + 250000,
      balanceCheckedAt: null,
    });
  });
});

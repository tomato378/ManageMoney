import { saveAccount, saveTransaction, seedData } from '@/data/state';
import { DEFAULT_CATEGORIES } from '@/lib/defaults';
import type { Account } from '@/types';
import {
  detectColumns,
  fxAccount,
  isFxRow,
  matchStatement,
  parseCsv,
  readStatement,
  recordFixes,
  suggestTransaction,
} from '../csvImport';

const acc = (id: string, name: string, type: Account['type']): Account => ({
  id,
  name,
  type,
  balance: 0,
  sortOrder: 0,
  archived: false,
});
const sbi = acc('sbi', 'SBI新生銀行', 'bank');
const smbc = acc('smbc', '三井住友銀行', 'bank');
const fx = acc('fx', 'ハネウマ', 'securities');
const stock = acc('stock', '株の口座', 'securities');
const saison = acc('saison', 'セゾンカード', 'credit');
const accounts = [acc('cash', '財布', 'cash'), sbi, smbc, fx, stock, saison];
const ctx = { accounts, categories: DEFAULT_CATEGORIES };

const csv = [
  '"取引日","摘要","出金金額","入金金額","残高","メモ"',
  '"2026/10/13","振込 ｶ)ﾈﾂﾄﾌﾟﾛﾂｸｽ","30000","","470000",""',
  '"2026/10/15","振込 ｶ)ﾏｽﾀ-ﾏｲﾝﾄﾞｸﾞﾙ-ﾌﾟ","45000","","425000",""',
  '"2026/11/10","振込 ｶ)ﾌﾛﾝﾃｲｱ","","153500","578500",""',
  '"2026/11/17","HFM","45000","","533500",""',
  '"2026/12/04","XM入金","50000","","483500",""',
  '"2026/12/05","振込 ｶ)ﾌﾛﾝﾃｲｱ ｾｲｿｳ","30000","","453500",""',
  '"2026/12/06","マクドナルド","500","","453000",""',
].join('\n');
const read = () => {
  const rows = parseCsv(csv);
  return readStatement(rows, detectColumns(rows), 'bank');
};

describe('FX の入出金は資金移動', () => {
  it('FX の入金・出金か（決済会社の名前・XM・HFM。フロンティアは入った側だけ）', () => {
    const rows = read();
    expect(rows.map((r) => isFxRow(r, sbi))).toEqual([true, true, true, true, true, false, false]);
    // クレジットカードの口座では見ない
    expect(isFxRow(rows[0], saison)).toBe(false);
  });

  it('FX の口座は、名前に「ハネウマ」「FX」などが入った証券・その他の口座（ふつうの株の口座は選ばない）', () => {
    expect(fxAccount(sbi, ctx)?.id).toBe('fx');
    expect(fxAccount(sbi, { accounts: [sbi, stock], categories: DEFAULT_CATEGORIES })).toBeNull();
  });

  it('銀行から出たものは FX 口座への、入ったものは FX 口座からの資金移動にする', () => {
    const rows = read();
    const s = rows.map((r) => suggestTransaction(r, sbi, ctx));
    expect(s.slice(0, 5).map((t) => [t.kind, t.accountId, t.toAccountId, t.categoryId, t.amount])).toEqual([
      ['transfer', 'sbi', 'fx', null, 30000],
      ['transfer', 'sbi', 'fx', null, 45000],
      ['transfer', 'fx', 'sbi', null, 153500],
      ['transfer', 'sbi', 'fx', null, 45000],
      ['transfer', 'sbi', 'fx', null, 50000],
    ]);
    // フロンティアへの出金（ふつうの支払い）や、ほかの店は今までどおり支出
    expect(s[5].kind).toBe('expense');
    expect(s[6].kind).toBe('expense');
  });

  it('FX の口座が無ければ、今までどおり（支出・収入）', () => {
    const t = suggestTransaction(read()[0], sbi, { accounts: [sbi, smbc], categories: DEFAULT_CATEGORIES });
    expect(t.kind).toBe('expense');
  });

  it('前に支出・収入（あとで記入・特別な支出）として入った FX の入出金は、取り込み直すと資金移動に直す', () => {
    let data = seedData();
    for (const a of accounts.slice(1)) data = saveAccount(data, a);
    const add = (kind: 'expense' | 'income', date: string, amount: number, memo: string, special = false) => {
      data = saveTransaction(data, null, {
        kind,
        amount,
        categoryId: kind === 'income' ? 'unfilled-income' : special ? 'special' : 'unfilled',
        accountId: 'sbi',
        toAccountId: null,
        date,
        memo,
        ...(special ? { special: true } : {}),
      });
    };
    add('expense', '2026-10-13', 30000, '振込 カ)ネツトプロツクス');
    add('income', '2026-11-10', 153500, '振込 カ)フロンテイア');
    add('expense', '2026-11-17', 45000, 'HFM', true);
    add('expense', '2026-12-04', 50000, 'XM入金', true);
    const rows = read();
    const fixes = recordFixes(rows, sbi, matchStatement(rows, 'sbi', data.transactions), data.transactions, ctx);
    expect(
      fixes.map((f) => [f.action, f.tx.amount, f.patch.kind, f.patch.accountId, f.patch.toAccountId, f.patch.special]),
    ).toEqual([
      ['transfer', 30000, 'transfer', 'sbi', 'fx', undefined],
      ['transfer', 153500, 'transfer', 'fx', 'sbi', undefined],
      ['transfer', 45000, 'transfer', 'sbi', 'fx', undefined],
      ['transfer', 50000, 'transfer', 'sbi', 'fx', undefined],
    ]);
  });
});

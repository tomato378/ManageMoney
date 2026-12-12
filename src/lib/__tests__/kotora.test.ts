import { saveAccount, saveTransaction, seedData } from '@/data/state';
import { DEFAULT_CATEGORIES } from '@/lib/defaults';
import type { Account } from '@/types';
import {
  detectColumns,
  kotoraPartner,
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
const ppBank = acc('ppb', 'PayPay銀行', 'bank');
const saison = acc('saison', 'セゾンカード', 'credit');
const accounts = [acc('cash', '財布', 'cash'), sbi, smbc, ppBank, saison];
const csv = [
  '"取引日","摘要","出金金額","入金金額","残高","メモ"',
  '"2026/10/03","ことら ﾐﾅﾜ ﾄｳﾏ","50000","","400000",""',
  '"2026/10/02","ことら ﾐﾅﾜ ﾄｳﾏ","20000","","450000",""',
].join('\n');
const read = () => {
  const rows = parseCsv(csv);
  return readStatement(rows, detectColumns(rows), 'bank');
};

describe('ことら送金は資金移動', () => {
  // 前に「SBI新生銀行 → 三井住友銀行」のことら（三井住友銀行の明細では CT）をまとめた資金移動がある
  const withHistory = () => {
    let data = seedData();
    for (const a of accounts.slice(1)) data = saveAccount(data, a);
    return saveTransaction(data, null, {
      kind: 'transfer',
      amount: 20000,
      categoryId: null,
      accountId: 'sbi',
      toAccountId: 'smbc',
      date: '2026-11-06',
      memo: 'CT ミナワ トウマ',
    });
  };

  it('相手の口座は、前のことらの資金移動から選ぶ。無ければ選んでもらう（銀行が 1 つだけならそれ）', () => {
    const data = withHistory();
    const ctx = { accounts, categories: DEFAULT_CATEGORIES, transactions: data.transactions };
    expect(kotoraPartner(sbi, ctx)?.id).toBe('smbc');
    const t = suggestTransaction(read()[0], sbi, ctx);
    expect([t.kind, t.accountId, t.toAccountId, t.categoryId]).toEqual(['transfer', 'sbi', 'smbc', null]);
    // 前の資金移動が無く、銀行がほかに 2 つ → わからない（取り込む画面で選ぶ）
    expect(kotoraPartner(sbi, { accounts, categories: DEFAULT_CATEGORIES })).toBeNull();
    const unknown = suggestTransaction(read()[0], sbi, { accounts, categories: DEFAULT_CATEGORIES });
    expect([unknown.kind, unknown.toAccountId]).toEqual(['transfer', null]);
    // ほかの銀行が 1 つだけならそれ
    expect(kotoraPartner(sbi, { accounts: [sbi, smbc, saison], categories: DEFAULT_CATEGORIES })?.id).toBe('smbc');
  });

  it('前に「あとで記入」の支出として入ったことらは、取り込み直すと資金移動に直す', () => {
    let data = withHistory();
    for (const [date, amount] of [
      ['2026-10-03', 50000],
      ['2026-10-02', 20000],
    ] as const) {
      data = saveTransaction(data, null, {
        kind: 'expense',
        amount,
        categoryId: 'unfilled',
        accountId: 'sbi',
        toAccountId: null,
        date,
        memo: 'ことら ミナワ トウマ',
      });
    }
    const rows = read();
    const ctx = { accounts, categories: DEFAULT_CATEGORIES };
    const fixes = recordFixes(rows, sbi, matchStatement(rows, 'sbi', data.transactions), data.transactions, ctx);
    expect(fixes.map((f) => [f.action, f.tx.amount, f.patch.kind, f.patch.accountId, f.patch.toAccountId])).toEqual([
      ['transfer', 50000, 'transfer', 'sbi', 'smbc'],
      ['transfer', 20000, 'transfer', 'sbi', 'smbc'],
    ]);
  });
});

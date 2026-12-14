import {
  deleteLoan,
  deleteLoanRepayment,
  recordLoanRepayment,
  saveAccount,
  saveLoan,
  saveLoanMonth,
  seedData,
  type AppData,
} from '@/data/state';
import { summarizeTransactions, totalAssets } from '../calc';
import { mergeAppData } from '../merge';
import { normalizeData, parseBackup, serializeBackup } from '../backup';
import { loanSummary, monthDue } from '../loan';
import type { Loan } from '@/types';

const loan = (extra: Partial<Loan> = {}): Omit<Loan, 'id'> => ({
  name: 'ハネウマの元手',
  lender: 'たろう',
  principal: 260000,
  startDate: '2026-09-01',
  shareRatio: 0.5,
  accountId: null,
  months: [],
  repayments: [],
  note: '',
  sortOrder: 0,
  ...extra,
});

function setup(): { data: AppData; id: string } {
  let data = saveAccount(seedData(), {
    id: 'bank',
    name: '銀行',
    type: 'bank',
    balance: 100000,
    sortOrder: 1,
    archived: false,
  });
  data = saveLoan(data, { id: 'l1', ...loan() });
  return { data, id: 'l1' };
}

describe('返済の目安', () => {
  it('利益（プラスだけ）× 割合 ＋ 利子', () => {
    expect(monthDue({ profit: 50000, interest: null }, 0.5)).toEqual({ share: 25000, interest: 0, total: 25000 });
    expect(monthDue({ profit: 50000, interest: 1300 }, 0.5)).toEqual({ share: 25000, interest: 1300, total: 26300 });
    expect(monthDue({ profit: -8000, interest: null }, 0.5).total).toBe(0);
    expect(monthDue({ profit: -8000, interest: 500 }, 0.5).total).toBe(500);
    expect(monthDue({ profit: 333, interest: null }, 0.5).share).toBe(166);
  });
});

describe('借金', () => {
  it('総資産・月の収支には入らない', () => {
    const { data } = setup();
    expect(totalAssets(data.accounts)).toBe(totalAssets(seedData().accounts) + 100000);
    expect(summarizeTransactions(data.transactions)).toMatchObject({ income: 0, expense: 0 });
  });

  it('月の利益を入れると目安の合計に入り、上書き・削除もできる', () => {
    let { data, id } = setup();
    data = saveLoanMonth(data, id, { month: '2026-10', profit: 40000, interest: null });
    data = saveLoanMonth(data, id, { month: '2026-11', profit: 20000, interest: 1000 });
    expect(loanSummary(data.loans[0]).due).toBe(20000 + 11000);
    data = saveLoanMonth(data, id, { month: '2026-10', profit: 60000, interest: null });
    expect(data.loans[0].months).toHaveLength(2);
    expect(loanSummary(data.loans[0]).due).toBe(30000 + 11000);
    data = saveLoanMonth(data, id, null, '2026-11');
    expect(data.loans[0].months.map((m) => m.month)).toEqual(['2026-10']);
  });

  it('返済を記録すると元金が減る（利子の分は元金に入れない）', () => {
    let { data, id } = setup();
    data = saveLoanMonth(data, id, { month: '2026-10', profit: 40000, interest: 800 });
    data = recordLoanRepayment(data, id, { date: '2026-11-05', amount: 12000, interest: 800, fromAccountId: null });
    const s = loanSummary(data.loans[0]);
    expect(s).toMatchObject({ repaid: 12000, interestPaid: 800, principalPaid: 11200, remaining: 248800, due: 20800 });
    expect(s.shortfall).toBe(8800);
    // 口座は記録しなければ、銀行の残高は動かない
    expect(data.accounts.find((a) => a.id === 'bank')!.balance).toBe(100000);
    expect(data.transactions).toHaveLength(0);
  });

  it('口座を選ぶと特別な支出（普段の収支に入らない）を作り、返済を消すとその支出も消える', () => {
    let { data, id } = setup();
    data = recordLoanRepayment(data, id, { date: '2026-12-14', amount: 20000, interest: 0, fromAccountId: 'bank' });
    const repayment = data.loans[0].repayments[0];
    const tx = data.transactions.find((t) => t.id === repayment.txId)!;
    expect(tx).toMatchObject({
      kind: 'expense',
      amount: 20000,
      accountId: 'bank',
      special: true,
      memo: '借金の返済：ハネウマの元手',
    });
    expect(data.accounts.find((a) => a.id === 'bank')!.balance).toBe(80000);
    data = deleteLoanRepayment(data, id, repayment.id);
    expect(data.loans[0].repayments).toHaveLength(0);
    expect(data.transactions).toHaveLength(0);
    expect(data.accounts.find((a) => a.id === 'bank')!.balance).toBe(100000);
  });

  it('借金を消すと、口座からの支払いとして記録した支出も消える', () => {
    let { data, id } = setup();
    data = recordLoanRepayment(data, id, { date: '2026-12-14', amount: 5000, interest: 0, fromAccountId: 'bank' });
    data = deleteLoan(data, id);
    expect(data.loans).toHaveLength(0);
    expect(data.transactions).toHaveLength(0);
    expect(data.accounts.find((a) => a.id === 'bank')!.balance).toBe(100000);
  });

  it('利子は返した額より大きくならない・0 円以下の返済は記録しない', () => {
    let { data, id } = setup();
    data = recordLoanRepayment(data, id, { date: '2026-12-14', amount: 1000, interest: 5000, fromAccountId: null });
    expect(data.loans[0].repayments[0].interest).toBe(1000);
    const same = recordLoanRepayment(data, id, { date: '2026-12-14', amount: 0, interest: 0, fromAccountId: null });
    expect(same).toBe(data);
  });
});

describe('保存・同期', () => {
  it('バックアップの往復で借金が残る。借金のない古いデータは空で読む', () => {
    let { data, id } = setup();
    data = saveLoanMonth(data, id, { month: '2026-10', profit: 40000, interest: null });
    const restored = parseBackup(serializeBackup(data));
    expect(restored.ok && restored.data.loans).toEqual(data.loans);
    const { loans: _loans, ...old } = data;
    const migrated = normalizeData(JSON.parse(JSON.stringify(old)));
    expect(migrated?.loans).toEqual([]);
  });

  it('別の端末で足した借金・返済を統合する', () => {
    const { data: base } = setup();
    const local = recordLoanRepayment(base, 'l1', {
      date: '2026-12-01',
      amount: 1000,
      interest: 0,
      fromAccountId: null,
    });
    const remote = saveLoan(base, { id: 'l2', ...loan({ name: 'もう 1 つ', sortOrder: 1 }) });
    const merged = mergeAppData(base, local, remote);
    expect(merged.loans.map((l) => l.id).sort()).toEqual(['l1', 'l2']);
    expect(merged.loans.find((l) => l.id === 'l1')!.repayments).toHaveLength(1);
  });
});

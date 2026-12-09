import {
  confirmBalance,
  deleteTransaction,
  saveAccount,
  saveTransaction,
  seedData,
  settleCardPayments,
  withBillingStart,
  type AppData,
} from '@/data/state';
import { movesBalance, recordOnlyAccountIds } from '@/lib/balanceEffect';
import { paymentDateFor } from '@/lib/cardBilling';
import type { Account, TransactionInput } from '@/types';

const bank: Account = { id: 'bank', name: '銀行', type: 'bank', balance: 0, sortOrder: 1, archived: false };
const card: Account = { id: 'card', name: 'カード', type: 'credit', balance: 0, sortOrder: 2, archived: false };

const expense = (patch: Partial<TransactionInput>): TransactionInput => ({
  kind: 'expense',
  amount: 1000,
  categoryId: 'food',
  accountId: 'bank',
  toAccountId: null,
  paymentMethodId: null,
  date: '2026-12-09',
  memo: '',
  ...patch,
});

const balanceOf = (data: AppData, id: string) => data.accounts.find((a) => a.id === id)!.balance;
const NOON = new Date('2026-12-09T12:00:00+09:00').getTime();

/** 12/9 の昼に、銀行の残高 100,000 円を入力した */
function withBank(): AppData {
  let data = saveAccount(seedData(), { ...bank });
  data = confirmBalance(data, 'bank', 100000, '2026-12-09', { time: NOON });
  return data;
}

describe('残高の基準日', () => {
  it('基準日より前の取引は記録されるが、残高は動かさない', () => {
    const data = saveTransaction(withBank(), null, expense({ date: '2026-09-10' }), NOON + 1);
    expect(data.transactions).toHaveLength(1);
    expect(balanceOf(data, 'bank')).toBe(100000);
    expect(recordOnlyAccountIds(data, data.transactions[0])).toEqual(['bank']);
  });

  it('前の取引の金額を直しても、消しても残高は動かない', () => {
    let data = saveTransaction(withBank(), null, expense({ date: '2026-09-10' }), NOON + 1);
    data = saveTransaction(data, data.transactions[0], { ...data.transactions[0], amount: 5000 });
    expect(balanceOf(data, 'bank')).toBe(100000);
    data = deleteTransaction(data, data.transactions[0]);
    expect(balanceOf(data, 'bank')).toBe(100000);
  });

  it('基準日より後の取引は残高を動かす', () => {
    const data = saveTransaction(withBank(), null, expense({ date: '2026-12-10' }), NOON + 1);
    expect(balanceOf(data, 'bank')).toBe(99000);
  });

  it('前の取引の日付を基準日より後に直すと、残高が動く', () => {
    let data = saveTransaction(withBank(), null, expense({ date: '2026-09-10' }), NOON + 1);
    data = saveTransaction(data, data.transactions[0], { ...data.transactions[0], date: '2026-12-11' });
    expect(balanceOf(data, 'bank')).toBe(99000);
  });

  it('同じ日付：残高を入れたあとに記録したものは動かし、「残高を入力したあと」をオフにすると動かさない', () => {
    let data = saveTransaction(withBank(), null, expense({}), NOON + 1);
    expect(balanceOf(data, 'bank')).toBe(99000);
    data = saveTransaction(withBank(), null, expense({ afterBalanceCheck: false }), NOON + 1);
    expect(balanceOf(data, 'bank')).toBe(100000);
  });

  it('同じ日付で、残高を入れる前に記録した取引は、確認した残高に含まれる', () => {
    let data = saveAccount(seedData(), { ...bank, balance: 5000 });
    data = saveTransaction(data, null, expense({}), NOON - 1000);
    data = confirmBalance(data, 'bank', 100000, '2026-12-09', { time: NOON });
    data = saveTransaction(data, data.transactions[0], { ...data.transactions[0], amount: 3000 });
    expect(balanceOf(data, 'bank')).toBe(100000);
  });

  it('基準日を確認した時刻が無い（CSV の残高）なら、その日の取引はすべて含まれる', () => {
    expect(
      movesBalance({ ...bank, balanceCheckedAt: '2026-12-09', balanceCheckedTime: null }, { date: '2026-12-09' }),
    ).toBe(false);
    expect(
      movesBalance({ ...bank, balanceCheckedAt: '2026-12-09' }, { date: '2026-12-09', afterBalanceCheck: true }),
    ).toBe(true);
  });

  it('時刻の無い前のバージョンの確認日は、同じ日の取引を動かす', () => {
    expect(movesBalance({ ...bank, balanceCheckedAt: '2026-12-09' }, { date: '2026-12-09', createdAt: 1 })).toBe(true);
    expect(movesBalance({ ...bank, balanceCheckedAt: '2026-12-09' }, { date: '2026-12-08', createdAt: 1 })).toBe(false);
  });

  it('残高を確認していない口座は、今までどおりすべて動かす', () => {
    let data = saveAccount(seedData(), { ...bank, balance: 5000 });
    data = saveTransaction(data, null, expense({ date: '2025-01-01' }));
    expect(balanceOf(data, 'bank')).toBe(4000);
  });

  it('資金移動は、口座ごとに基準日で決める', () => {
    let data = withBank();
    data = saveAccount(data, { ...bank, id: 'wallet', type: 'cash', name: '財布', balance: 0 });
    data = saveTransaction(
      data,
      null,
      expense({ kind: 'transfer', accountId: 'bank', toAccountId: 'wallet', categoryId: null, date: '2026-11-01' }),
    );
    expect(balanceOf(data, 'bank')).toBe(100000);
    expect(balanceOf(data, 'wallet')).toBe(1000);
  });
});

describe('残高の確認（confirmBalance）', () => {
  it('過去の日付を基準日にすると、それより後の取引を足した額になる', () => {
    let data = saveAccount(seedData(), { ...bank, balance: 0 });
    data = saveTransaction(data, null, expense({ date: '2026-12-08', amount: 700 }));
    data = confirmBalance(data, 'bank', 50000, '2026-12-05');
    expect(balanceOf(data, 'bank')).toBe(49300);
    expect(data.accounts[1]).toMatchObject({ balanceCheckedAt: '2026-12-05', balanceCheckedTime: null });
  });

  it('差額を「不明」として記録すると、支出が残り、残高は入力どおり', () => {
    let data = saveAccount(seedData(), { ...bank, balance: 10000 });
    data = confirmBalance(data, 'bank', 8000, '2026-12-09', { time: NOON, record: { categoryId: 'unknown' } });
    expect(balanceOf(data, 'bank')).toBe(8000);
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0]).toMatchObject({ kind: 'expense', amount: 2000, categoryId: 'unknown' });
    // その支出を直しても残高は動かない（確認した残高に含まれる）
    data = deleteTransaction(data, data.transactions[0]);
    expect(balanceOf(data, 'bank')).toBe(8000);
  });

  it('多かったときは収入として記録できる。差額が無ければ何も作らない', () => {
    let data = saveAccount(seedData(), { ...bank, balance: 10000 });
    data = confirmBalance(data, 'bank', 10500, '2026-12-09', { time: NOON, record: { categoryId: 'other-income' } });
    expect(data.transactions[0]).toMatchObject({ kind: 'income', amount: 500 });
    data = confirmBalance(data, 'bank', 10500, '2026-12-09', { time: NOON + 1, record: { categoryId: 'unknown' } });
    expect(data.transactions).toHaveLength(1);
  });
});

describe('カード払いの反映（締め日・支払日）', () => {
  // 15日締め・翌月10日払い。12/9 に設定（11/10 までは処理済み）
  const billing = withBillingStart(
    { closingDay: 15, paymentDay: 10, paymentMonthOffset: 1, fromAccountId: 'bank' },
    '2026-12-09',
  );

  function setup(): AppData {
    let data = withBank();
    data = saveAccount(data, { ...card, billing });
    return data;
  }

  it('支払日の計算', () => {
    expect(paymentDateFor(billing, '2026-11-10')).toBe('2026-12-10');
    expect(paymentDateFor(billing, '2026-12-15')).toBe('2027-01-10');
    expect(paymentDateFor(billing, '2026-12-16')).toBe('2027-02-10');
  });

  it('引き落とし前の期間のレシートは、カードの未払いに足し、支払日に銀行から引く', () => {
    let data = saveTransaction(setup(), null, expense({ accountId: 'card', date: '2026-11-10', amount: 3000 }));
    expect(balanceOf(data, 'card')).toBe(-3000);
    expect(balanceOf(data, 'bank')).toBe(100000);
    data = settleCardPayments(data, '2026-12-10').data;
    expect(balanceOf(data, 'card')).toBe(0);
    expect(balanceOf(data, 'bank')).toBe(97000);
  });

  it('引き落としを設定する前の期間（もう支払い済み）のレシートは、カードも銀行も動かさない', () => {
    const data = saveTransaction(setup(), null, expense({ accountId: 'card', date: '2026-10-01', amount: 3000 }));
    expect(balanceOf(data, 'card')).toBe(0);
    expect(balanceOf(data, 'bank')).toBe(100000);
    expect(recordOnlyAccountIds(data, data.transactions[0])).toEqual(['card']);
  });

  it('引き落とし済みの期間のレシートを後から入れると、引き落としの額を直す', () => {
    let data = saveTransaction(setup(), null, expense({ accountId: 'card', date: '2026-11-10', amount: 3000 }));
    data = settleCardPayments(data, '2026-12-10', NOON + 10).data;
    // 12/10 の引き落とし（10/16〜11/15 の分）のあとに、11/12 のレシートが出てきた
    data = saveTransaction(data, null, expense({ accountId: 'card', date: '2026-11-12', amount: 500 }));
    const auto = data.transactions.find((t) => t.auto)!;
    expect(auto.amount).toBe(3500);
    expect(balanceOf(data, 'card')).toBe(0);
    expect(balanceOf(data, 'bank')).toBe(96500);
    // 消すと戻る
    data = deleteTransaction(data, data.transactions.find((t) => t.amount === 500)!);
    expect(data.transactions.find((t) => t.auto)!.amount).toBe(3000);
    expect(balanceOf(data, 'bank')).toBe(97000);
  });

  it('引き落としのあとに銀行の残高を確認していれば、額を直しても銀行は動かない', () => {
    let data = saveTransaction(setup(), null, expense({ accountId: 'card', date: '2026-11-10', amount: 3000 }));
    data = settleCardPayments(data, '2026-12-10', NOON + 10).data;
    data = confirmBalance(data, 'bank', 97000, '2026-12-11', { time: NOON + 20 });
    data = confirmBalance(data, 'card', 0, '2026-12-11', { time: NOON + 20 });
    data = saveTransaction(data, null, expense({ accountId: 'card', date: '2026-11-12', amount: 500 }));
    expect(data.transactions.find((t) => t.auto)!.amount).toBe(3500);
    expect(balanceOf(data, 'bank')).toBe(97000);
    expect(balanceOf(data, 'card')).toBe(0);
  });

  it('利用分がすべて消えたら、その引き落としも消す', () => {
    let data = saveTransaction(setup(), null, expense({ accountId: 'card', date: '2026-11-10', amount: 3000 }));
    data = settleCardPayments(data, '2026-12-10').data;
    data = deleteTransaction(data, data.transactions.find((t) => !t.auto)!);
    expect(data.transactions).toHaveLength(0);
    expect(balanceOf(data, 'bank')).toBe(100000);
    expect(balanceOf(data, 'card')).toBe(0);
  });
});

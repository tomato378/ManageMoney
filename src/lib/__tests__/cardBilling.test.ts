import type { CardBilling, Transaction } from '@/types';
import {
  dayOf,
  formatPeriod,
  lastPaymentDateOnOrBefore,
  nextPayment,
  paymentDatesBetween,
  statementAmount,
  statementPeriod,
} from '../cardBilling';

// 15日締め・翌月10日払い
const B15: CardBilling = {
  closingDay: 15,
  paymentDay: 10,
  paymentMonthOffset: 1,
  fromAccountId: 'bank',
  settledThrough: '2026-12-10',
};
// 月末締め・翌々月4日払い
const BEND: CardBilling = { ...B15, closingDay: 31, paymentDay: 4, paymentMonthOffset: 2 };

describe('dayOf', () => {
  it('その月に無い日は月末', () => {
    expect(dayOf('2026-02', 31)).toBe('2026-02-28');
    expect(dayOf('2028-02', 30)).toBe('2028-02-29');
    expect(dayOf('2026-04', 31)).toBe('2026-04-30');
    expect(dayOf('2026-12', 10)).toBe('2026-12-10');
  });
});

describe('支払日', () => {
  it('after より後〜until 以前の支払日（何か月分でも）', () => {
    expect(paymentDatesBetween(B15, '2026-12-10', '2027-01-09')).toEqual([]);
    expect(paymentDatesBetween(B15, '2026-12-10', '2027-01-10')).toEqual(['2027-01-10']);
    expect(paymentDatesBetween(B15, '2026-12-10', '2027-03-15')).toEqual(['2027-01-10', '2027-02-10', '2027-03-10']);
  });

  it('月末払いは各月の月末', () => {
    const billing = { ...B15, paymentDay: 31 };
    expect(paymentDatesBetween(billing, '2027-01-31', '2027-04-30')).toEqual([
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
  });

  it('今日以前で最後の支払日', () => {
    expect(lastPaymentDateOnOrBefore(B15, '2026-12-06')).toBe('2026-11-10');
    expect(lastPaymentDateOnOrBefore(B15, '2026-12-10')).toBe('2026-12-10');
    expect(lastPaymentDateOnOrBefore(B15, '2027-01-03')).toBe('2026-12-10');
  });
});

describe('statementPeriod', () => {
  it('15日締め・翌月10日：1/10 は 11/16〜12/15 の分', () => {
    expect(statementPeriod(B15, '2027-01-10')).toEqual({ start: '2026-11-16', end: '2026-12-15' });
  });

  it('月末締め・翌々月4日：2/4 は 12/1〜12/31 の分（2 月をまたいでも途切れない）', () => {
    expect(statementPeriod(BEND, '2027-02-04')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(statementPeriod(BEND, '2027-05-04')).toEqual({ start: '2027-03-01', end: '2027-03-31' });
    expect(statementPeriod(BEND, '2027-04-04')).toEqual({ start: '2027-02-01', end: '2027-02-28' });
  });

  it('続けて並べると隙間も重なりもない', () => {
    const a = statementPeriod(B15, '2027-01-10');
    const b = statementPeriod(B15, '2027-02-10');
    expect(b.start).toBe('2026-12-16');
    expect(a.end).toBe('2026-12-15');
  });

  it('表示用', () => {
    expect(formatPeriod({ start: '2026-11-16', end: '2026-12-15' })).toBe('11/16〜12/15');
  });
});

describe('statementAmount', () => {
  const tx = (t: Partial<Transaction>): Transaction => ({
    id: Math.random().toString(),
    kind: 'expense',
    amount: 0,
    categoryId: null,
    accountId: 'card',
    toAccountId: null,
    date: '2026-12-01',
    memo: '',
    createdAt: 0,
    ...t,
  });
  const period = { start: '2026-11-16', end: '2026-12-15' };

  it('期間内のカードの支出とカードからの振替を足し、返金を引く', () => {
    const txs = [
      tx({ amount: 1000, date: '2026-11-16' }),
      tx({ amount: 2000, date: '2026-12-15' }),
      tx({ kind: 'transfer', amount: 500, toAccountId: 'suica' }), // カードから Suica へチャージ
      tx({ kind: 'income', amount: 300 }), // 返金
    ];
    expect(statementAmount(txs, 'card', period)).toBe(3200);
  });

  it('期間外・別の口座・カードへの支払い（振替）は含めない', () => {
    const txs = [
      tx({ amount: 1000, date: '2026-11-15' }),
      tx({ amount: 1000, date: '2026-12-16' }),
      tx({ amount: 1000, accountId: 'other' }),
      tx({ kind: 'transfer', amount: 9999, accountId: 'bank', toAccountId: 'card' }),
    ];
    expect(statementAmount(txs, 'card', period)).toBe(0);
  });
});

describe('nextPayment', () => {
  const txs: Transaction[] = [
    {
      id: '1',
      kind: 'expense',
      amount: 1200,
      categoryId: null,
      accountId: 'card',
      toAccountId: null,
      date: '2026-12-01',
      memo: '',
      createdAt: 0,
    },
  ];

  it('次の支払日・対象期間・今の時点の金額', () => {
    expect(nextPayment(B15, '2026-12-06', txs, 'card')).toEqual({
      date: '2027-01-10',
      period: { start: '2026-11-16', end: '2026-12-15' },
      amount: 1200,
    });
  });

  it('支払日当日でまだ処理していなければ今日', () => {
    const billing = { ...B15, settledThrough: '2026-11-10' };
    expect(nextPayment(billing, '2026-12-10', [], 'card').date).toBe('2026-12-10');
  });
});

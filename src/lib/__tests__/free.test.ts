import { saveAccount, saveReserve, seedData, deleteReserve } from '@/data/state';
import { normalizeData } from '../backup';
import { freeMoney, isInvestment, reserveProgress } from '../free';
import { mergeAppData } from '../merge';
import type { Account, Reserve } from '@/types';

const acc = (id: string, type: Account['type'], balance: number, extra: Partial<Account> = {}): Account => ({
  id,
  name: id,
  type,
  balance,
  sortOrder: 0,
  archived: false,
  ...extra,
});
const reserve = (id: string, amount: number, extra: Partial<Reserve> = {}): Reserve => ({
  id,
  name: id,
  amount,
  targetAmount: null,
  targetDate: null,
  sortOrder: 0,
  ...extra,
});

describe('自由に使えるお金', () => {
  it('証券・暗号資産は自動で投資用。印があればそれが先', () => {
    expect(isInvestment(acc('a', 'securities', 0))).toBe(true);
    expect(isInvestment(acc('a', 'crypto', 0))).toBe(true);
    expect(isInvestment(acc('a', 'bank', 0))).toBe(false);
    expect(isInvestment(acc('a', 'bank', 0, { investment: true }))).toBe(true);
    expect(isInvestment(acc('a', 'securities', 0, { investment: false }))).toBe(false);
    expect(isInvestment(acc('a', 'bank', 0, { investment: null }))).toBe(false);
  });

  it('総資産から、投資用の口座と取り置きを引く（カードの未払いは自由なお金から引かれる）', () => {
    const accounts = [
      acc('財布', 'cash', 8000),
      acc('SBI', 'bank', 470000),
      acc('円定期', 'bank', 800000, { investment: true }),
      acc('ハイパー', 'bank', 300000, { investment: true }),
      acc('ハネウマ', 'securities', 100000),
      acc('カード', 'credit', -11000),
      acc('消した口座', 'bank', 999999, { archived: true }),
    ];
    const f = freeMoney(accounts, [reserve('NISA', 300000), reserve('旅行', 50000, { targetAmount: 1500000 })]);
    expect(f).toEqual({
      total: 1667000,
      investment: 1200000,
      usable: 467000,
      reserved: 350000,
      free: 117000,
    });
  });

  it('取り置きが多すぎるとマイナスになる（足りないことが見える）', () => {
    expect(freeMoney([acc('a', 'bank', 10000)], [reserve('x', 30000)]).free).toBe(-20000);
    expect(freeMoney([], []).free).toBe(0);
  });

  it('貯まり具合：目標との割合・残り・期日までの 1 か月の目安', () => {
    const r = reserve('旅行', 300000, { targetAmount: 1500000, targetDate: '2027-06-20' });
    // 2026-12-18 → 2027-06-20：6 か月
    expect(reserveProgress(r, '2026-12-18')).toEqual({ ratio: 0.2, remaining: 1200000, perMonth: 200000 });
    // 目標なし
    expect(reserveProgress(reserve('NISA', 300000), '2026-12-18')).toEqual({
      ratio: null,
      remaining: null,
      perMonth: null,
    });
    // 貯まった・期日が過ぎた
    expect(
      reserveProgress(reserve('x', 2000000, { targetAmount: 1500000, targetDate: '2027-06-20' }), '2026-12-18'),
    ).toEqual({
      ratio: 1,
      remaining: 0,
      perMonth: null,
    });
    expect(
      reserveProgress(reserve('x', 1, { targetAmount: 100, targetDate: '2026-01-01' }), '2026-12-18').perMonth,
    ).toBeNull();
  });

  it('取り置きの追加・変更・削除、バックアップ・同期で消えない', () => {
    let data = saveAccount(seedData(), acc('bank', 'bank', 100000, { investment: true }));
    data = saveReserve(data, {
      id: 'r1',
      name: 'NISA用',
      amount: 300000,
      targetAmount: null,
      targetDate: null,
      sortOrder: 0,
    });
    data = saveReserve(data, {
      id: 'r1',
      name: 'NISA用',
      amount: 250000,
      targetAmount: null,
      targetDate: null,
      sortOrder: 0,
    });
    expect(data.reserves.map((r) => r.amount)).toEqual([250000]);
    const restored = normalizeData(JSON.parse(JSON.stringify(data)));
    expect(restored?.reserves).toEqual(data.reserves);
    expect(restored?.accounts.find((a) => a.id === 'bank')?.investment).toBe(true);
    // 古いバックアップ（取り置きなし）でも読める
    const { reserves: _r, ...old } = JSON.parse(JSON.stringify(data));
    expect(normalizeData(old)?.reserves).toEqual([]);
    // 同期：片方で足した取り置きは、もう片方の変更とそろう
    const remote = saveReserve(data, {
      id: 'r2',
      name: '旅行',
      amount: 1,
      targetAmount: 10,
      targetDate: null,
      sortOrder: 1,
    });
    expect(
      mergeAppData(data, data, remote)
        .reserves.map((r) => r.id)
        .sort(),
    ).toEqual(['r1', 'r2']);
    expect(deleteReserve(data, 'r1').reserves).toEqual([]);
  });
});

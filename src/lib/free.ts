import type { Account, Reserve } from '@/types';

/** 投資用など、自由には使えない口座か（印があればそれ。無ければ種類で決める：証券・暗号資産は投資用） */
export function isInvestment(account: Account): boolean {
  return account.investment ?? (account.type === 'securities' || account.type === 'crypto');
}

export interface FreeMoney {
  /** 総資産（削除していない口座の残高の合計） */
  total: number;
  /** 投資用の口座の合計 */
  investment: number;
  /** 自由に使える口座の合計（クレジットカードの未払いはここから引く） */
  usable: number;
  /** 取り置きの合計 */
  reserved: number;
  /** 自由に使えるお金 ＝ 自由に使える口座の合計 − 取り置き（マイナスになることもある） */
  free: number;
}

/** 自由に使えるお金：総資産から、投資用の口座と取り置きを除いた額 */
export function freeMoney(accounts: Account[], reserves: Reserve[]): FreeMoney {
  const live = accounts.filter((a) => !a.archived);
  const total = live.reduce((sum, a) => sum + a.balance, 0);
  const investment = live.filter(isInvestment).reduce((sum, a) => sum + a.balance, 0);
  const usable = total - investment;
  const reserved = reserves.reduce((sum, r) => sum + Math.max(0, r.amount), 0);
  return { total, investment, usable, reserved, free: usable - reserved };
}

export interface ReserveProgress {
  /** 0〜1（目標額が無ければ null） */
  ratio: number | null;
  /** 目標までの残り（目標額が無ければ null。超えたら 0） */
  remaining: number | null;
  /** 期日までの 1 か月あたりの目安（期日が無い・過ぎた・もう貯まっているときは null） */
  perMonth: number | null;
}

/** 取り置きの貯まり具合。today は YYYY-MM-DD */
export function reserveProgress(reserve: Reserve, today: string): ReserveProgress {
  const target = reserve.targetAmount;
  if (!target || target <= 0) return { ratio: null, remaining: null, perMonth: null };
  const remaining = Math.max(0, target - reserve.amount);
  const ratio = Math.min(1, Math.max(0, reserve.amount) / target);
  let perMonth: number | null = null;
  if (remaining > 0 && reserve.targetDate && reserve.targetDate > today) {
    const months =
      (Number(reserve.targetDate.slice(0, 4)) - Number(today.slice(0, 4))) * 12 +
      (Number(reserve.targetDate.slice(5, 7)) - Number(today.slice(5, 7))) +
      (Number(reserve.targetDate.slice(8, 10)) >= Number(today.slice(8, 10)) ? 0 : -1);
    perMonth = Math.ceil(remaining / Math.max(1, months));
  }
  return { ratio, remaining, perMonth };
}

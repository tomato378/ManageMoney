import type { AppData } from '@/data/state';
import type { Account, AccountType, Transaction } from '@/types';
import { advanceSummary, advanceTitle, openAdvances, peopleLabel } from './advance';
import { dayOf, lastPaymentDateOnOrBefore } from './cardBilling';
import { addDays, addMonths, monthOf } from './date';
import { isUnfilled } from './defaults';
import { formatYen } from './money';

/**
 * ホームの「やること」（純粋関数）。
 * - 登録の警告：銀行・カード・支払い方法が無い、引き落とし口座や引き落とし日が設定されていない
 * - 残高の確認：前回の確認から 1 か月たった、またはカードの引き落としが終わった口座
 * - 立替の回収待ち：精算していない立替
 * - あとで記入：明細から取り込んで、カテゴリが「あとで記入」のままの取引
 */
export interface Task {
  id: string;
  kind: 'setup' | 'balance' | 'advance' | 'fill';
  title: string;
  detail: string;
  /** 残高の確認の対象 */
  accountId?: string;
  /** 登録の警告・立替で開く画面 */
  href?: string;
  /** 「不要」で消せる（カードを持っていない人など） */
  dismissible?: boolean;
}

/** 残高の確認をお願いする口座の種類（証券・暗号資産など値動きのあるものは対象外） */
export const BALANCE_CHECK_TYPES: AccountType[] = ['bank', 'cash', 'credit'];

function short(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 前回の確認日の 1 か月後（同じ日。無ければ月末） */
export function nextMonthlyCheck(checkedAt: string): string {
  return dayOf(addMonths(monthOf(checkedAt), 1), Number(checkedAt.slice(8, 10)));
}

/** クレジットの支払い方法を、カード以外（銀行など）の口座に結びつけたときの注意 */
export function creditMethodWarning(accountName: string): string {
  return `使った日にすぐ${accountName}の残高が減り、あとで銀行から引き落とされるカードの請求と二重になります。クレジットカードの口座（資産タブ → 口座を追加 → クレジットカード）に結びつけてください。デビットカードなら、種類を「デビット」にしてください`;
}

/** 残高の確認が必要なら、その理由（不要なら null） */
export function balanceCheckReason(account: Account, accounts: Account[], today: string): string | null {
  if (account.archived || !BALANCE_CHECK_TYPES.includes(account.type)) return null;
  const checkedAt = account.balanceCheckedAt;
  if (!checkedAt) return 'まだ残高を確認していません';
  if (account.balanceCheckRequested) return '明細を取り込みました（残高はまだ合わせていません）';

  // カードの引き落としが終わった（支払日の翌日から）：引き落とし口座とカード自身
  const yesterday = addDays(today, -1);
  for (const card of accounts) {
    if (card.archived || !card.billing) continue;
    if (card.id !== account.id && card.billing.fromAccountId !== account.id) continue;
    const paid = lastPaymentDateOnOrBefore(card.billing, yesterday);
    if (paid > checkedAt) return `${card.name}の引き落とし（${short(paid)}）が終わりました`;
  }

  if (today >= nextMonthlyCheck(checkedAt)) return `前回の確認（${short(checkedAt)}）から 1 か月たちました`;
  return null;
}

export function buildTasks(
  data: Pick<AppData, 'accounts' | 'paymentMethods' | 'settings'> &
    Partial<Pick<AppData, 'transactions' | 'categories'>>,
  today: string,
): Task[] {
  const accounts = data.accounts.filter((a) => !a.archived);
  const methods = data.paymentMethods.filter((m) => !m.archived);
  const dismissed = new Set(data.settings.dismissedTaskIds ?? []);
  const tasks: Task[] = [];

  for (const account of accounts) {
    const reason = balanceCheckReason(account, data.accounts, today);
    if (!reason) continue;
    tasks.push({
      id: `balance:${account.id}`,
      kind: 'balance',
      title:
        account.type === 'credit'
          ? `${account.name}の未払い額（ご利用残高）を確認してください`
          : `${account.name}の残高を確認してください`,
      detail: reason,
      accountId: account.id,
    });
  }

  const transactions = data.transactions ?? [];
  // 同じ内容の立替（毎日の大学朝食など）は 1 つにまとめて出す
  const open = openAdvances(transactions);
  const byMemo = new Map<string, Transaction[]>();
  for (const tx of open) {
    if (!tx.memo || (tx.advance?.people.length ?? 0) > 0) continue;
    byMemo.set(tx.memo, [...(byMemo.get(tx.memo) ?? []), tx]);
  }
  const grouped = new Set<string>();
  for (const [memo, list] of byMemo) {
    if (list.length < 2) continue;
    list.forEach((t) => grouped.add(t.id));
    const reimbursed = list.reduce((sum, t) => sum + advanceSummary(t, transactions).reimbursed, 0);
    const total = list.reduce((sum, t) => sum + t.amount, 0);
    const day = (t: Transaction) => `${Number(t.date.slice(5, 7))}/${Number(t.date.slice(8, 10))}`;
    tasks.push({
      id: `advance-group:${memo}`,
      kind: 'advance',
      title: `立替の回収待ち：${memo} ${list.length} 件 ${formatYen(total)}`,
      detail: [
        `${day(list[0])}〜${day(list[list.length - 1])}`,
        reimbursed > 0 ? `回収済み ${formatYen(reimbursed)}` : null,
        'まとめて返してもらったら、その入金を「立替の回収」にしてください',
      ]
        .filter(Boolean)
        .join('・'),
      href: `/advance/${list[0].id}`,
    });
  }
  for (const tx of open) {
    if (grouped.has(tx.id)) continue;
    const summary = advanceSummary(tx, transactions);
    const category = data.categories?.find((c) => c.id === tx.categoryId)?.name;
    const people = peopleLabel(tx);
    tasks.push({
      id: `advance:${tx.id}`,
      kind: 'advance',
      title: `立替の回収待ち：${advanceTitle(tx, category)} ${formatYen(tx.amount)}`,
      detail: [
        people ? `${people}から` : null,
        `回収済み ${formatYen(summary.reimbursed)}`,
        summary.expected > 0 ? `予定 ${formatYen(summary.expected)}` : null,
      ]
        .filter(Boolean)
        .join('・'),
      href: `/advance/${tx.id}`,
    });
  }

  const unfilled = transactions.filter((t) => t.kind !== 'transfer' && isUnfilled(t.categoryId));
  if (unfilled.length > 0) {
    tasks.push({
      id: 'fill',
      kind: 'fill',
      title: `「あとで記入」の取引が ${unfilled.length} 件あります`,
      detail: `何に使ったか・何のお金かを記入してください（合計 ${formatYen(unfilled.reduce((sum, t) => sum + t.amount, 0))}）`,
      href: '/unfilled',
    });
  }

  const setup: Task[] = [];
  if (!accounts.some((a) => a.type === 'bank')) {
    setup.push({
      id: 'setup:no-bank',
      kind: 'setup',
      title: '銀行口座が登録されていません',
      detail: 'カードの引き落としや振込・給料の入金を記録するのに使います',
      href: '/account/new?type=bank',
      dismissible: true,
    });
  }
  if (!accounts.some((a) => a.type === 'credit')) {
    setup.push({
      id: 'setup:no-credit',
      kind: 'setup',
      title: 'クレジットカードが登録されていません',
      detail: 'カードの未払い額と、引き落とし日の自動振替を管理できます',
      href: '/account/new?type=credit',
      dismissible: true,
    });
  }
  if (!methods.some((m) => m.kind !== 'cash')) {
    setup.push({
      id: 'setup:no-method',
      kind: 'setup',
      title: 'カード・QUICPay・iD などの支払い方法が登録されていません',
      detail: '支出の入力やレシートの登録で「何で払ったか」を選べるようになります',
      href: '/payment-method/new',
      dismissible: true,
    });
  }
  for (const method of methods) {
    if (accounts.some((a) => a.id === method.accountId)) continue;
    setup.push({
      id: `setup:method-account:${method.id}`,
      kind: 'setup',
      title: `${method.name}の引き落とし口座が設定されていません`,
      detail: '支払った金額がどの口座の残高から減るかを決めます',
      href: `/payment-method/${method.id}`,
    });
  }
  for (const method of methods) {
    const linked = accounts.find((a) => a.id === method.accountId);
    if (method.kind !== 'credit' || !linked || linked.type === 'credit') continue;
    setup.push({
      id: `setup:credit-method:${method.id}`,
      kind: 'setup',
      title: `支払い方法「${method.name}」（クレジット）が${linked.name}に結びついています`,
      detail: creditMethodWarning(linked.name),
      href: `/payment-method/${method.id}`,
      dismissible: true,
    });
  }
  for (const card of accounts.filter((a) => a.type === 'credit')) {
    if (!card.billing) {
      setup.push({
        id: `setup:billing:${card.id}`,
        kind: 'setup',
        title: `${card.name}の引き落とし日が設定されていません`,
        detail: '締め日・支払日・引き落とし口座を設定すると、引き落としを自動で記録します',
        href: `/account/${card.id}`,
        dismissible: true,
      });
    } else if (!accounts.some((a) => a.id === card.billing?.fromAccountId)) {
      setup.push({
        id: `setup:billing-from:${card.id}`,
        kind: 'setup',
        title: `${card.name}の引き落とし口座が見つかりません`,
        detail: '引き落とし口座が削除されているため、自動振替を止めています',
        href: `/account/${card.id}`,
      });
    }
  }
  return [...tasks, ...setup.filter((t) => !dismissed.has(t.id))];
}

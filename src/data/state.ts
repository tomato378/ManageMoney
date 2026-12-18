import { ownShare, reimbursedAdvanceIds, reimbursedTotal } from '@/lib/advance';
import { effectiveDeltas, settledPayment } from '@/lib/balanceEffect';
import {
  formatPeriod,
  lastPaymentDateOnOrBefore,
  paymentDatesBetween,
  statementAmount,
  statementPeriod,
  type StatementPeriod,
} from '@/lib/cardBilling';
import { addDays, addMonths, monthOf, monthRange } from '@/lib/date';
import { DEFAULT_ACCOUNT, DEFAULT_CATEGORIES, DEFAULT_PAYMENT_METHOD, DEFAULT_SETTINGS } from '@/lib/defaults';
import { dueDateInMonth, dueDatesBetween, lastDueDateOnOrBefore } from '@/lib/subscription';
import {
  TOTAL_BUDGET_ID,
  type Account,
  type AppSettings,
  type Budget,
  type CardBilling,
  type Category,
  type Goal,
  type Reserve,
  type Loan,
  type LoanMonth,
  type LoanRepayment,
  type PaymentMethod,
  type Subscription,
  type Transaction,
  type TransactionInput,
} from '@/types';

/** ブラウザに保存するデータ全体。変更は常に新しいオブジェクトを返す（元は書き換えない） */
export interface AppData {
  accounts: Account[];
  paymentMethods: PaymentMethod[];
  categories: Category[];
  transactions: Transaction[];
  budgets: Budget[];
  goals: Goal[];
  /** 定期の支払い（サブスク） */
  subscriptions: Subscription[];
  /** 借金（総資産・収支には入れない） */
  loans: Loan[];
  /** 取り置き（自由に使えるお金から引く） */
  reserves: Reserve[];
  settings: AppSettings;
}

type WithOptionalId<T extends { id: string }> = Omit<T, 'id'> & { id?: string };

export function newId(): string {
  return crypto.randomUUID();
}

/** 初めて開いたときのデータ（カテゴリ・「財布」口座・設定） */
export function seedData(): AppData {
  return {
    accounts: [{ ...DEFAULT_ACCOUNT }],
    paymentMethods: [{ ...DEFAULT_PAYMENT_METHOD }],
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    transactions: [],
    budgets: [],
    goals: [],
    subscriptions: [],
    loans: [],
    reserves: [],
    settings: {
      ...DEFAULT_SETTINGS,
      quickCategoryIds: [...DEFAULT_SETTINGS.quickCategoryIds],
      dismissedTaskIds: [],
    },
  };
}

function upsert<T extends { id: string }>(items: T[], item: T): T[] {
  return items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item];
}

// ---- 口座 ----

export interface ConfirmBalanceOptions {
  /** 確認した時刻（ミリ秒）。null なら基準日の取引はすべて確認した残高に含まれている（CSV の残高など） */
  time?: number | null;
  /** 記録との差額を、記録していなかった支出・収入として残す（カテゴリ。null は未分類） */
  record?: { categoryId: string | null } | null;
  now?: number;
}

/** 記録上の、基準日（date・time）時点のその口座の残高（今の残高から、それより後の取引の分を戻す） */
export function expectedBalanceAt(data: AppData, accountId: string, date: string, time: number | null): number {
  const account = data.accounts.find((a) => a.id === accountId);
  if (!account) return 0;
  const asOf = withAsOf(data, accountId, date, time);
  return account.balance - laterDelta(asOf, accountId);
}

export interface AssetPoint {
  /** YYYY-MM */
  month: string;
  /** その月の終わり（今月は今日）の総資産 */
  total: number;
}

/**
 * 総資産の推移：月の終わりごとの総資産（今の残高から、それより後の取引を戻して計算する）。
 * 特別な支出・収入も、資金移動も、口座の残高と同じように入る
 */
export function assetTrend(data: AppData, todayDate: string, months = 12): AssetPoint[] {
  const thisMonth = monthOf(todayDate);
  const accounts = data.accounts.filter((a) => !a.archived);
  const result: AssetPoint[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const month = addMonths(thisMonth, -i);
    const date = month === thisMonth ? todayDate : addDays(monthRange(month).end, -1);
    const total = accounts.reduce((sum, a) => sum + expectedBalanceAt(data, a.id, date, null), 0);
    result.push({ month, total });
  }
  return result;
}

function withAsOf(data: AppData, accountId: string, date: string, time: number | null): AppData {
  return {
    ...data,
    accounts: data.accounts.map((a) =>
      a.id === accountId ? { ...a, balanceCheckedAt: date, balanceCheckedTime: time, balanceCheckRequested: false } : a,
    ),
  };
}

/** 基準日より後の（残高を動かす）取引による、その口座の増減の合計 */
function laterDelta(data: AppData, accountId: string): number {
  return data.transactions.reduce((sum, t) => sum + (effectiveDeltas(data, t)[accountId] ?? 0), 0);
}

/**
 * 実際の残高を確認して入力した。date（と time）をその口座の残高の基準日にし、
 * 残高は「確認した額 ＋ 基準日より後の取引」にする（基準日は過去の日付でもよい：CSV の最後の日付など）。
 * record を渡すと、記録との差額を基準日の支出・収入として残す（その取引は確認した残高に含まれる）。
 */
export function confirmBalance(
  data: AppData,
  accountId: string,
  balance: number,
  date: string,
  options: ConfirmBalanceOptions = {},
): AppData {
  const time = options.time ?? null;
  const account = data.accounts.find((a) => a.id === accountId);
  if (!account) return data;
  let next = withAsOf(data, accountId, date, time);
  const later = laterDelta(next, accountId);
  const diff = balance - (account.balance - later);
  if (options.record && diff !== 0) {
    next = saveTransaction(
      next,
      null,
      {
        kind: diff < 0 ? 'expense' : 'income',
        amount: Math.abs(diff),
        categoryId: options.record.categoryId,
        accountId,
        toAccountId: null,
        paymentMethodId: null,
        date,
        memo: diff < 0 ? '記録していない支出（残高の差額）' : '記録していない入金（残高の差額）',
        afterBalanceCheck: false,
      },
      options.now,
    );
  }
  return {
    ...next,
    accounts: next.accounts.map((a) => (a.id === accountId ? { ...a, balance: balance + later } : a)),
  };
}

/**
 * 削除（アーカイブ）した口座を戻す。カードの自動振替は、戻した日より前の支払日をさかのぼって記録しない
 */
function restartBilling(billing: CardBilling, todayDate: string): CardBilling {
  const started = withBillingStart(billing, todayDate);
  return started.settledThrough > billing.settledThrough ? started : billing;
}

export function restoreAccount(data: AppData, id: string, todayDate: string): AppData {
  return {
    ...data,
    accounts: data.accounts.map((a) =>
      a.id === id
        ? {
            ...a,
            archived: false,
            billing: a.billing ? restartBilling(a.billing, todayDate) : a.billing,
          }
        : a,
    ),
  };
}

export function saveAccount(data: AppData, account: WithOptionalId<Account>): AppData {
  return { ...data, accounts: upsert(data.accounts, { ...account, id: account.id ?? newId() }) };
}

/** 取引から参照されている可能性があるので、口座は消さずにアーカイブする */
export function archiveAccount(data: AppData, id: string): AppData {
  return { ...data, accounts: data.accounts.map((a) => (a.id === id ? { ...a, archived: true } : a)) };
}

// ---- 支払い方法 ----

export function savePaymentMethod(data: AppData, method: WithOptionalId<PaymentMethod>): AppData {
  return { ...data, paymentMethods: upsert(data.paymentMethods, { ...method, id: method.id ?? newId() }) };
}

/** 過去の取引から参照されているので、支払い方法も消さずにアーカイブする */
export function archivePaymentMethod(data: AppData, id: string): AppData {
  return {
    ...data,
    paymentMethods: data.paymentMethods.map((m) => (m.id === id ? { ...m, archived: true } : m)),
    settings:
      data.settings.defaultPaymentMethodId === id ? { ...data.settings, defaultPaymentMethodId: null } : data.settings,
  };
}

type LegacyData = Omit<AppData, 'paymentMethods' | 'settings' | 'subscriptions' | 'loans' | 'reserves'> & {
  paymentMethods?: PaymentMethod[];
  subscriptions?: Subscription[];
  loans?: Loan[];
  reserves?: Reserve[];
  settings: Partial<AppSettings> & { defaultAccountId?: string | null };
};

/**
 * 支払い方法がなかった頃のデータを今の形にする（読み込むたびに呼んでよい。2 回目以降は何もしない）。
 * - 現金の口座に結びつけた「現金」を作る
 * - 口座に登録していたカード番号の下4桁を、同じ名前の支払い方法（クレジットカード）に移す
 * - 「入力時のデフォルト口座」を、その口座に結びついた支払い方法に置き換える
 */
export function migratePaymentMethods(data: LegacyData): AppData {
  const { defaultAccountId, ...settings } = data.settings;
  const subscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : [];
  const loans = Array.isArray(data.loans) ? data.loans : [];
  const reserves = Array.isArray(data.reserves) ? data.reserves : [];
  if (Array.isArray(data.paymentMethods)) {
    return {
      ...data,
      paymentMethods: data.paymentMethods,
      subscriptions,
      loans,
      reserves,
      settings: { ...DEFAULT_SETTINGS, ...settings },
    };
  }
  const methods: PaymentMethod[] = [];
  const cash = data.accounts.find((a) => a.type === 'cash' && !a.archived);
  if (cash) methods.push({ ...DEFAULT_PAYMENT_METHOD, accountId: cash.id });
  for (const account of data.accounts) {
    if (!account.cardLast4) continue;
    methods.push({
      id: newId(),
      name: account.name,
      kind: 'credit',
      brand: null,
      accountId: account.id,
      cardLast4: account.cardLast4,
      sortOrder: methods.length,
      archived: account.archived,
    });
  }
  const defaultMethod = methods.find((m) => m.accountId === defaultAccountId);
  return {
    ...data,
    accounts: data.accounts.map(({ cardLast4: _cardLast4, ...a }) => a),
    paymentMethods: methods,
    subscriptions,
    loans,
    reserves,
    settings: { ...DEFAULT_SETTINGS, ...settings, defaultPaymentMethodId: defaultMethod?.id ?? null },
  };
}

// ---- カテゴリ ----

export function saveCategory(data: AppData, category: WithOptionalId<Category>): AppData {
  return { ...data, categories: upsert(data.categories, { ...category, id: category.id ?? newId() }) };
}

/** 過去の取引は残し（「未分類」表示になる）、クイック入力のボタンからは外す */
export function deleteCategory(data: AppData, id: string): AppData {
  return {
    ...data,
    categories: data.categories.filter((c) => c.id !== id),
    settings: { ...data.settings, quickCategoryIds: data.settings.quickCategoryIds.filter((c) => c !== id) },
  };
}

// ---- 取引 ----

/** 口座残高を増減する。存在しない口座への増減は無視する */
function applyBalanceDeltas(accounts: Account[], deltas: Record<string, number>): Account[] {
  return accounts.map((a) => (deltas[a.id] ? { ...a, balance: a.balance + deltas[a.id] } : a));
}

/**
 * 取引を before から after に変え（新規は before = null、削除は after = null）、残高を動かす。
 * 残高は、変える時点の口座の基準日で「残高を動かす」取引の分だけ動く（balanceEffect.ts）。
 */
function applyChange(data: AppData, before: Transaction | null, after: Transaction | null): AppData {
  const deltas: Record<string, number> = {};
  const add = (from: Record<string, number>, sign: number) => {
    for (const [id, amount] of Object.entries(from)) deltas[id] = (deltas[id] ?? 0) + sign * amount;
  };
  if (before) add(effectiveDeltas(data, before), -1);
  if (after) add(effectiveDeltas(data, after), 1);
  let transactions = data.transactions;
  if (before && !after) transactions = transactions.filter((t) => t.id !== before.id);
  if (after) transactions = upsert(transactions, after);
  return { ...data, transactions, accounts: applyBalanceDeltas(data.accounts, deltas) };
}

/**
 * 引き落とし済みの期間のカードの利用を後から追加・変更・削除したら、その支払日の自動引き落としの額を直す
 * （0 円以下になったら消す）。銀行とカードの残高は、それぞれの基準日のルールで動く。
 */
function resyncCardPayments(data: AppData, changed: (Transaction | null)[]): AppData {
  let next = data;
  const done = new Set<string>();
  for (const tx of changed) {
    if (!tx || tx.auto || !tx.accountId) continue;
    const card = next.accounts.find((a) => a.id === tx.accountId && a.billing);
    if (!card?.billing) continue;
    const settled = settledPayment(tx, card, next.transactions);
    if (!settled?.auto || done.has(settled.auto.id)) continue;
    done.add(settled.auto.id);
    const auto = settled.auto;
    const amount = statementAmount(next.transactions, card.id, statementPeriod(card.billing, settled.paymentDate));
    if (amount === auto.amount) continue;
    next = applyChange(next, auto, amount > 0 ? { ...auto, amount } : null);
  }
  return next;
}

/**
 * 取引を保存し、関係する口座の残高も同時に増減する。
 * before は編集前の取引（新規なら null）。
 */
export function saveTransaction(
  data: AppData,
  before: Transaction | null,
  input: TransactionInput,
  now = Date.now(),
): AppData {
  const tx: Transaction = {
    ...input,
    // 借りたお金の入金は収入だけ。つなぎ先の借金が無ければ外す
    ...(input.borrowing &&
    (input.kind !== 'income' || !(data.loans ?? []).some((l) => l.id === input.borrowing!.loanId))
      ? { borrowing: null }
      : {}),
    id: before?.id ?? newId(),
    createdAt: before?.createdAt ?? now,
  };
  const next = resyncCardPayments(applyChange(ensureAdvance(data, input), before, tx), [before, tx]);
  const synced = resyncAdvances(next, [tx.id, ...reimbursedAdvanceIds(before ?? {}), ...reimbursedAdvanceIds(input)]);
  return settleCoveredAdvances(synced, input);
}

/**
 * 取引を削除し、口座残高を戻す。
 * 立替を消したときは、その回収の記録をつながりの無い普通の収入に戻す（お金は実際に入っているので）。
 */
export function deleteTransaction(data: AppData, tx: Transaction): AppData {
  const removed = applyChange(data, tx, null);
  const transactions = removed.transactions.map((t) => {
    if (!tx.advance || !t.reimbursement || !reimbursedAdvanceIds(t).includes(tx.id)) return t;
    // まとめて回収した記録は、ほかの立替とのつながりを残す
    const rest = (t.reimbursement.split ?? []).filter((s) => s.advanceId !== tx.id);
    if (rest.length === 0) return { ...t, reimbursement: null };
    return { ...t, reimbursement: { ...t.reimbursement, advanceId: rest[0].advanceId, split: rest } };
  });
  const next = resyncCardPayments({ ...removed, transactions }, [tx]);
  return resyncAdvances(next, reimbursedAdvanceIds(tx));
}

// ---- 明細（CSV）の取り込み ----

export interface ImportOptions {
  /** CSV の残高に合わせる：いちばん新しい取引のあとの残高と、その日付（その日を残高の基準日にする） */
  balance: { amount: number; date: string } | null;
  /** CSV の残高と記録の差額を、記録していない支出・収入として残す（カテゴリ） */
  recordDiff?: { categoryId: string | null } | null;
  /** 登録済みの記録を直す（patch）・消す（null）。前の取り込みでメモが足りなかった記録など */
  fixes?: { id: string; patch: Partial<TransactionInput> | null }[];
  /** 定期の支払いの金額を変える（明細で値上げがわかったとき。これから記録する分から） */
  subscriptionUpdates?: { id: string; amount: number }[];
  /** 先に作る口座（銀行の明細のクレジット支払いで、アプリにまだ無いカードの口座） */
  newAccounts?: Account[];
}

/**
 * 明細の取引をまとめて登録する（残高もふつうの入力と同じく動く）。
 * CSV に残高があればその日の時点の残高として合わせ、無ければ「やること」で残高の確認をお願いする。
 */
export function importTransactions(
  data: AppData,
  accountId: string,
  inputs: TransactionInput[],
  options: ImportOptions,
  now = Date.now(),
): AppData {
  let next = data;
  for (const account of options.newAccounts ?? []) next = saveAccount(next, account);
  for (const fix of options.fixes ?? []) {
    const before = next.transactions.find((t) => t.id === fix.id);
    if (!before) continue;
    if (fix.patch === null) {
      next = deleteTransaction(next, before);
    } else {
      const { id: _id, createdAt: _createdAt, ...input } = before;
      next = saveTransaction(next, before, { ...input, ...fix.patch });
    }
  }
  inputs.forEach((input, i) => {
    next = saveTransaction(next, null, input, now + i);
  });
  for (const update of options.subscriptionUpdates ?? []) {
    next = {
      ...next,
      subscriptions: next.subscriptions.map((s) => (s.id === update.id ? { ...s, amount: update.amount } : s)),
    };
  }
  if (options.balance) {
    return confirmBalance(next, accountId, options.balance.amount, options.balance.date, {
      time: null,
      record: options.recordDiff ?? null,
      now: now + inputs.length,
    });
  }
  return {
    ...next,
    accounts: next.accounts.map((a) => (a.id === accountId ? { ...a, balanceCheckRequested: true } : a)),
  };
}

// ---- 立替 ----

/**
 * 回収としてつないだ支出が、ふつうの支出（立替にしていない）なら立替にする。回収した相手がわかれば立替の相手にする。
 * 立替の印だけを付けるので、残高は動かない。もう立替のものは変えない。
 */
function ensureAdvance(data: AppData, input: TransactionInput): AppData {
  const link = input.kind === 'income' ? input.reimbursement : null;
  if (!link) return data;
  const ids = new Set(reimbursedAdvanceIds(input));
  const person = link.person?.trim();
  const advance = { people: person ? [{ name: person, expected: null }] : [], settled: false, ownAmount: null };
  let changed = false;
  const transactions = data.transactions.map((t) => {
    if (!ids.has(t.id) || t.kind !== 'expense' || t.advance) return t;
    changed = true;
    return { ...t, advance };
  });
  return changed ? { ...data, transactions } : data;
}

/**
 * まとめて回収した立替のうち、全額を回収できたものは精算済みにする（自分の分は 0 円）。
 * 毎日の立替を 1 件ずつ精算しなくて済むように。
 */
function settleCoveredAdvances(data: AppData, input: TransactionInput): AppData {
  if (input.kind !== 'income' || !input.reimbursement?.split?.length) return data;
  const ids = new Set(reimbursedAdvanceIds(input));
  let changed = false;
  const transactions = data.transactions.map((t) => {
    if (!ids.has(t.id) || !t.advance || t.advance.settled) return t;
    if (reimbursedTotal(data.transactions, t.id) < t.amount) return t;
    changed = true;
    return { ...t, advance: { ...t.advance, settled: true, ownAmount: 0 } };
  });
  return changed ? { ...data, transactions } : data;
}

/** 精算済みの立替の自分の分を、今の回収額・立替額で計算し直す（回収や立替額を直した・消したとき） */
function resyncAdvances(data: AppData, advanceIds: (string | null | undefined)[]): AppData {
  const ids = new Set(advanceIds.filter((id): id is string => !!id));
  let changed = false;
  const transactions = data.transactions.map((t) => {
    if (!ids.has(t.id) || !t.advance?.settled) return t;
    const ownAmount = ownShare(t.amount, reimbursedTotal(data.transactions, t.id));
    if (ownAmount === t.advance.ownAmount) return t;
    changed = true;
    return { ...t, advance: { ...t.advance, ownAmount } };
  });
  return changed ? { ...data, transactions } : data;
}

export interface ReimbursementInput {
  amount: number;
  /** 入金先の口座 */
  accountId: string | null;
  date: string;
  person: string | null;
}

/** 立替の回収を、その立替につながった収入として記録する（家計簿の収入には入らない） */
export function recordReimbursement(
  data: AppData,
  advanceId: string,
  input: ReimbursementInput,
  now = Date.now(),
): AppData {
  const advance = data.transactions.find((t) => t.id === advanceId);
  if (!advance?.advance) return data;
  return saveTransaction(
    data,
    null,
    {
      kind: 'income',
      amount: input.amount,
      categoryId: null,
      accountId: input.accountId,
      toAccountId: null,
      paymentMethodId: null,
      date: input.date,
      memo: `立替の回収：${advance.memo || '立替'}${input.person ? `（${input.person}）` : ''}`,
      reimbursement: { advanceId, person: input.person },
    },
    now,
  );
}

/** 精算する：自分の分（立替額 − 回収額）を、選んだカテゴリで立て替えた日の支出にする */
export function settleAdvance(data: AppData, advanceId: string, categoryId: string | null): AppData {
  return {
    ...data,
    transactions: data.transactions.map((t) =>
      t.id === advanceId && t.advance
        ? {
            ...t,
            categoryId: categoryId ?? t.categoryId,
            advance: {
              ...t.advance,
              settled: true,
              ownAmount: ownShare(t.amount, reimbursedTotal(data.transactions, t.id)),
            },
          }
        : t,
    ),
  };
}

/** 精算を取り消す（家計簿の支出は全額に戻る） */
export function reopenAdvance(data: AppData, advanceId: string): AppData {
  return {
    ...data,
    transactions: data.transactions.map((t) =>
      t.id === advanceId && t.advance ? { ...t, advance: { ...t.advance, settled: false, ownAmount: null } } : t,
    ),
  };
}

// ---- 予算 ----

/** 予算は1対象1件なので、カテゴリIDを ID にする（全体予算は TOTAL_BUDGET_ID） */
export function saveBudget(data: AppData, categoryId: string | null, monthlyAmount: number): AppData {
  return { ...data, budgets: upsert(data.budgets, { id: categoryId ?? TOTAL_BUDGET_ID, categoryId, monthlyAmount }) };
}

export function deleteBudget(data: AppData, id: string): AppData {
  return { ...data, budgets: data.budgets.filter((b) => b.id !== id) };
}

// ---- 目標 ----

export function saveGoal(data: AppData, goal: WithOptionalId<Goal>): AppData {
  return { ...data, goals: upsert(data.goals, { ...goal, id: goal.id ?? newId() }) };
}

export function deleteGoal(data: AppData, id: string): AppData {
  return { ...data, goals: data.goals.filter((g) => g.id !== id) };
}

// ---- 設定 ----

export function updateSettings(data: AppData, patch: Partial<AppSettings>): AppData {
  return { ...data, settings: { ...data.settings, ...patch } };
}

/** ホームの「やること」の登録の警告を「不要」にする */
export function dismissTask(data: AppData, taskId: string): AppData {
  if (data.settings.dismissedTaskIds.includes(taskId)) return data;
  return updateSettings(data, { dismissedTaskIds: [...data.settings.dismissedTaskIds, taskId] });
}

// ---- 定期の支払い（サブスク） ----

export function saveSubscription(data: AppData, sub: WithOptionalId<Subscription>): AppData {
  return { ...data, subscriptions: upsert(data.subscriptions, { ...sub, id: sub.id ?? newId() }) };
}

/** 定期の支払いを消す。記録済みの支出は残し、定期の印だけ外す */
export function deleteSubscription(data: AppData, id: string): AppData {
  return {
    ...data,
    subscriptions: data.subscriptions.filter((s) => s.id !== id),
    transactions: data.transactions.map((t) => (t.recurring?.subscriptionId === id ? { ...t, recurring: null } : t)),
  };
}

/**
 * 定期の支払いを登録するときの「記録済みの最後の支払日」。
 * 今日以前の最後の支払日までは記録済みにして、過去の分はさかのぼって作らない。
 * includeLatest なら、その最後の支払日の分（今月の分など）だけは記録する。
 */
export function withSubscriptionStart(
  rule: Pick<Subscription, 'cycle' | 'day' | 'month'>,
  today: string,
  includeLatest = false,
): string {
  const last = lastDueDateOnOrBefore(rule, today);
  return includeLatest ? addDays(last, -1) : last;
}

export interface SubscriptionNotice {
  transactionId: string;
  name: string;
  amount: number;
  /** 支払日 YYYY-MM-DD */
  date: string;
  /** 払った口座・支払い方法の名前 */
  paidWith: string | null;
}

/**
 * 支払日を過ぎた定期の支払いを、支出として記録する（何か月か開かなかったら、その分をまとめて）。
 * 何回呼んでも同じ支払日の分は 1 回だけ（settledThrough と、同じ支払日の記録の有無で判断）。
 */
export function settleSubscriptions(
  data: AppData,
  today: string,
  now = Date.now(),
): { data: AppData; created: SubscriptionNotice[] } {
  let next = data;
  const created: SubscriptionNotice[] = [];
  for (const sub of data.subscriptions ?? []) {
    if (!sub.active) continue;
    const dates = dueDatesBetween(sub, sub.settledThrough, today);
    if (dates.length === 0) continue;
    const method = next.paymentMethods.find((m) => m.id === sub.paymentMethodId && !m.archived) ?? null;
    const accountId = method ? method.accountId : sub.accountId;
    const paidWith = method?.name ?? next.accounts.find((a) => a.id === accountId)?.name ?? null;
    for (const date of dates) {
      const already = next.transactions.some(
        (t) => t.recurring?.subscriptionId === sub.id && t.recurring.dueDate === date,
      );
      if (already) continue;
      next = saveTransaction(
        next,
        null,
        {
          kind: 'expense',
          amount: sub.amount,
          categoryId: sub.categoryId,
          accountId,
          toAccountId: null,
          paymentMethodId: method?.id ?? null,
          date,
          memo: sub.name,
          recurring: { subscriptionId: sub.id, dueDate: date },
        },
        now,
      );
      const tx = next.transactions[next.transactions.length - 1];
      created.push({ transactionId: tx.id, name: sub.name, amount: sub.amount, date, paidWith });
    }
    const settledThrough = dates[dates.length - 1];
    next = {
      ...next,
      subscriptions: next.subscriptions.map((s) => (s.id === sub.id ? { ...s, settledThrough } : s)),
    };
  }
  return { data: next, created };
}

/**
 * 今ある支出から定期の支払いを登録する。その支出を最初の記録にして（定期の印を付ける）、
 * その支払日までは記録済みにする（同じ月の分を二重に作らない）。古い支出から登録しても、記録の無い月はさかのぼって作らない。
 */
export function subscribeFromTransaction(
  data: AppData,
  txId: string,
  sub: WithOptionalId<Omit<Subscription, 'settledThrough'>>,
  today: string,
): AppData {
  const tx = data.transactions.find((t) => t.id === txId);
  const id = sub.id ?? newId();
  if (!tx) return saveSubscription(data, { ...sub, id, settledThrough: withSubscriptionStart(sub, today) });
  // 記録した日に近い支払日（支払日の前後に記録していることが多いので、その月の支払日）
  const dueDate = dueDateInMonth(sub, monthOf(tx.date)) ?? tx.date;
  // その支払日と、今日までの最後の支払日の新しい方まで記録済みにする（記録の無い月をさかのぼって作らない）
  const settledThrough = [dueDate, tx.date, withSubscriptionStart(sub, today)].sort().pop()!;
  const next = saveSubscription(data, { ...sub, id, settledThrough });
  return {
    ...next,
    transactions: next.transactions.map((t) =>
      t.id === txId ? { ...t, recurring: { subscriptionId: id, dueDate } } : t,
    ),
  };
}

// ---- カードの引き落とし（自動振替） ----

/**
 * 自動振替を設定・変更したときの初期値。今日以前で最後の支払日までは処理済みにして、
 * 過去の分をさかのぼって振替しない。
 */
export function withBillingStart(billing: Omit<CardBilling, 'settledThrough'>, today: string): CardBilling {
  return { ...billing, settledThrough: lastPaymentDateOnOrBefore(billing, today) };
}

export interface CardPaymentNotice {
  transactionId: string;
  cardName: string;
  fromName: string;
  amount: number;
  /** 支払日 YYYY-MM-DD */
  date: string;
  period: StatementPeriod;
}

/**
 * 支払日を過ぎたカードの引き落としを、「引き落とし口座 → カード」の振替として記録する。
 * 何回呼んでも同じ支払日の振替は 1 回だけ（settledThrough と、同じ支払日の自動振替の有無で判断）。
 * 引き落とし口座が見つからないときは作らず、次に呼ばれたときにやり直す。
 */
export function settleCardPayments(
  data: AppData,
  today: string,
  now = Date.now(),
): { data: AppData; created: CardPaymentNotice[] } {
  let next = data;
  const created: CardPaymentNotice[] = [];
  for (const card of data.accounts) {
    const billing = card.billing;
    if (!billing || card.archived) continue;
    const dates = paymentDatesBetween(billing, billing.settledThrough, today);
    if (dates.length === 0) continue;
    const from = next.accounts.find((a) => a.id === billing.fromAccountId && !a.archived);
    if (!from) continue;

    for (const date of dates) {
      const already = next.transactions.some(
        (t) => t.auto?.type === 'cardPayment' && t.auto.cardAccountId === card.id && t.auto.paymentDate === date,
      );
      const period = statementPeriod(billing, date);
      const amount = statementAmount(next.transactions, card.id, period);
      if (already || amount <= 0) continue;
      next = saveTransaction(
        next,
        null,
        {
          kind: 'transfer',
          amount,
          categoryId: null,
          accountId: from.id,
          toAccountId: card.id,
          paymentMethodId: null,
          date,
          memo: `${card.name} 引き落とし（${formatPeriod(period)} 利用分）`,
          auto: { type: 'cardPayment', cardAccountId: card.id, paymentDate: date },
        },
        now,
      );
      const tx = next.transactions[next.transactions.length - 1];
      created.push({ transactionId: tx.id, cardName: card.name, fromName: from.name, amount, date, period });
    }
    const settledThrough = dates[dates.length - 1];
    next = {
      ...next,
      accounts: next.accounts.map((a) =>
        a.id === card.id && a.billing ? { ...a, billing: { ...a.billing, settledThrough } } : a,
      ),
    };
  }
  return { data: next, created };
}

// ---- 取り置き（自由に使えるお金から引く） ----

export function saveReserve(data: AppData, reserve: WithOptionalId<Reserve>): AppData {
  const reserves = data.reserves ?? [];
  return { ...data, reserves: upsert(reserves, { ...reserve, id: reserve.id ?? newId() }) };
}

export function deleteReserve(data: AppData, id: string): AppData {
  return { ...data, reserves: (data.reserves ?? []).filter((r) => r.id !== id) };
}

// ---- 借金（総資産・収支には入れない） ----

export function saveLoan(data: AppData, loan: WithOptionalId<Loan>): AppData {
  const loans = data.loans ?? [];
  return { ...data, loans: upsert(loans, { ...loan, id: loan.id ?? newId() }) };
}

/** 借金を消す。口座からの支払いとして記録した返済の支出も消す */
export function deleteLoan(data: AppData, id: string): AppData {
  const loan = (data.loans ?? []).find((l) => l.id === id);
  let next = data;
  for (const r of loan?.repayments ?? []) {
    const tx = r.txId ? next.transactions.find((t) => t.id === r.txId) : null;
    if (tx) next = deleteTransaction(next, tx);
  }
  return {
    ...next,
    // つないでいた借りたお金の入金は、ふつうの収入に戻る
    transactions: next.transactions.map((t) => (t.borrowing?.loanId === id ? { ...t, borrowing: null } : t)),
    loans: (next.loans ?? []).filter((l) => l.id !== id),
  };
}

/**
 * 収入を借りたお金の入金として借金につなぐ（loanId が null ならはずす）。
 * 口座の残高は動かさない。カテゴリ・特別な収入は外す。立替の回収・収入でない取引は変えない
 */
export function setBorrowing(data: AppData, txId: string, loanId: string | null): AppData {
  if (loanId && !(data.loans ?? []).some((l) => l.id === loanId)) return data;
  let changed = false;
  const transactions = data.transactions.map((t) => {
    if (t.id !== txId || t.kind !== 'income') return t;
    if (loanId && (t.reimbursement || t.special)) return t;
    if ((t.borrowing?.loanId ?? null) === loanId) return t;
    changed = true;
    if (!loanId) return { ...t, borrowing: null };
    return { ...t, borrowing: { loanId }, categoryId: null };
  });
  return changed ? { ...data, transactions } : data;
}

/** 月の利益・利子を入れる（同じ月は上書き。利益が空・0 で利子も無ければ行を消す） */
export function saveLoanMonth(data: AppData, loanId: string, month: LoanMonth | null, removeMonth?: string): AppData {
  return {
    ...data,
    loans: (data.loans ?? []).map((l) => {
      if (l.id !== loanId) return l;
      const rest = l.months.filter((m) => m.month !== (month?.month ?? removeMonth));
      return { ...l, months: month ? [...rest, month] : rest };
    }),
  };
}

export interface LoanRepaymentInput {
  date: string;
  /** 返した額（利子込み） */
  amount: number;
  interest: number;
  /** 口座からの支払いも記録するなら、その口座（特別な支出を 1 件作る） */
  fromAccountId: string | null;
}

/** 返済を記録する。口座を選んだときは、その口座の特別な支出（普段の収支に入れない）も作る */
export function recordLoanRepayment(
  data: AppData,
  loanId: string,
  input: LoanRepaymentInput,
  now = Date.now(),
): AppData {
  const loan = (data.loans ?? []).find((l) => l.id === loanId);
  if (!loan || input.amount <= 0) return data;
  let next = data;
  let txId: string | null = null;
  if (input.fromAccountId) {
    const knownIds = new Set(next.transactions.map((t) => t.id));
    next = saveTransaction(
      next,
      null,
      {
        kind: 'expense',
        amount: input.amount,
        categoryId: next.categories.some((c) => c.id === 'other-expense') ? 'other-expense' : null,
        accountId: input.fromAccountId,
        toAccountId: null,
        paymentMethodId: null,
        date: input.date,
        memo: `借金の返済：${loan.name}`,
        special: true,
      },
      now,
    );
    // saveTransaction は取引の ID を自分で作るので、いま増えた取引（自動の振替ではないもの）の ID を結ぶ
    txId = next.transactions.find((t) => !knownIds.has(t.id) && !t.auto)?.id ?? null;
  }
  const repayment: LoanRepayment = {
    id: newId(),
    date: input.date,
    amount: input.amount,
    interest: Math.min(Math.max(0, input.interest), input.amount),
    txId,
  };
  return {
    ...next,
    loans: (next.loans ?? []).map((l) => (l.id === loanId ? { ...l, repayments: [...l.repayments, repayment] } : l)),
  };
}

/** 返済の記録を消す。口座からの支払いとして記録した支出も消す */
export function deleteLoanRepayment(data: AppData, loanId: string, repaymentId: string): AppData {
  const loan = (data.loans ?? []).find((l) => l.id === loanId);
  const repayment = loan?.repayments.find((r) => r.id === repaymentId);
  if (!loan || !repayment) return data;
  const tx = repayment.txId ? data.transactions.find((t) => t.id === repayment.txId) : null;
  const next = tx ? deleteTransaction(data, tx) : data;
  return {
    ...next,
    loans: (next.loans ?? []).map((l) =>
      l.id === loanId ? { ...l, repayments: l.repayments.filter((r) => r.id !== repaymentId) } : l,
    ),
  };
}

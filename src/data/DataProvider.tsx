import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';

import { activeAccounts, sortCategories } from '@/lib/calc';
import { monthOf, today as todayString } from '@/lib/date';
import type { Account, AppSettings, Budget, Category, Goal, PaymentMethod, Transaction } from '@/types';
import { runCardPayments } from './cardPayments';
import { getSnapshot, subscribe } from './store';
import { startSyncEngine } from './sync';

interface DataState {
  /** アーカイブ済みも含むすべての口座 */
  allAccounts: Account[];
  /** 表示用（アーカイブ除外・並び順どおり） */
  accounts: Account[];
  /** 支払い方法（アーカイブ除外・並び順どおり） */
  paymentMethods: PaymentMethod[];
  /** アーカイブ済みも含むすべての支払い方法（過去の取引の表示用） */
  allPaymentMethods: PaymentMethod[];
  /** 新しく支出を入力するときの最初の支払い方法と、その引き落とし先の口座 */
  entryDefaults: EntryDefaults;
  categories: Category[];
  transactions: Transaction[];
  budgets: Budget[];
  goals: Goal[];
  settings: AppSettings;
  /** 今日（YYYY-MM-DD。開いたまま日付が変わったら更新） */
  today: string;
  /** 今月の取引（ホーム・予算用） */
  thisMonth: string;
  thisMonthTransactions: Transaction[];
}

export interface EntryDefaults {
  paymentMethodId: string | null;
  accountId: string | null;
}

const DataContext = createContext<DataState | null>(null);

/** 指定した月の取引を新しい順に並べる */
function transactionsOfMonth(transactions: Transaction[], month: string): Transaction[] {
  return transactions
    .filter((tx) => monthOf(tx.date) === month)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

/** 日付が変わったら今日を更新する（開いたまま日付・月をまたいだとき用） */
function useToday(): string {
  const [day, setDay] = useState(todayString);
  useEffect(() => {
    const timer = setInterval(() => setDay(todayString()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return day;
}

/** カードの引き落とし日を過ぎていたら振替を記録する（開いたとき・開いたまま日付が変わったとき） */
function useCardPaymentSettlement() {
  useEffect(() => {
    runCardPayments();
    const timer = setInterval(() => runCardPayments(), 60_000);
    return () => clearInterval(timer);
  }, []);
}

/** 別の端末との同期（同期コードを設定していれば、変更を送り、ほかの端末の変更を受け取る） */
function useSync() {
  useEffect(() => startSyncEngine(), []);
}

export function DataProvider({ children }: { children: ReactNode }) {
  const data = useSyncExternalStore(subscribe, getSnapshot);
  const today = useToday();
  const thisMonth = monthOf(today);
  useCardPaymentSettlement();
  useSync();

  const value = useMemo<DataState>(() => {
    const paymentMethods = data.paymentMethods.filter((m) => !m.archived).sort((a, b) => a.sortOrder - b.sortOrder);
    const defaultMethod = paymentMethods.find((m) => m.id === data.settings.defaultPaymentMethodId) ?? null;
    return {
      allAccounts: data.accounts,
      accounts: activeAccounts(data.accounts),
      paymentMethods,
      allPaymentMethods: data.paymentMethods,
      entryDefaults: { paymentMethodId: defaultMethod?.id ?? null, accountId: defaultMethod?.accountId ?? null },
      categories: sortCategories(data.categories),
      transactions: data.transactions,
      budgets: data.budgets,
      goals: data.goals,
      settings: data.settings,
      today,
      thisMonth,
      thisMonthTransactions: transactionsOfMonth(data.transactions, thisMonth),
    };
  }, [data, today, thisMonth]);

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData(): DataState {
  const value = useContext(DataContext);
  if (!value) throw new Error('useData は DataProvider の中で使ってください');
  return value;
}

/** 指定した月の取引を新しい順に返す */
export function useMonthTransactions(month: string): Transaction[] {
  const { transactions } = useData();
  return useMemo(() => transactionsOfMonth(transactions, month), [transactions, month]);
}

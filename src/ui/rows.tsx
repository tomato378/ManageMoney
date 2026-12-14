import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { isCardPayment, type BudgetStatus, type GoalProgress } from '@/lib/calc';
import { formatDate } from '@/lib/date';
import { peopleLabel } from '@/lib/advance';
import { recordOnlyAccountIds } from '@/lib/balanceEffect';
import { formatYen } from '@/lib/money';
import { cycleLabel, nextDueDate } from '@/lib/subscription';
import type { Account, Category, Goal, Subscription, Transaction } from '@/types';
import { Amount, IconBadge, ProgressBar, Row } from './components';
import { colors } from './theme';

export function TransactionRow({
  tx,
  categories,
  accounts,
  showDate = false,
}: {
  tx: Transaction;
  categories: Category[];
  accounts: Account[];
  showDate?: boolean;
}) {
  const { allPaymentMethods, allAccounts, transactions, loans } = useData();
  // 残高の基準日より前などで、残高を動かしていない取引
  const recordOnly = recordOnlyAccountIds({ accounts: allAccounts, transactions }, tx);
  const category = categories.find((c) => c.id === tx.categoryId);
  // 支払い方法で払った支出は、口座ではなく支払い方法の名前（QUICPay など）を出す
  const methodName = allPaymentMethods.find((m) => m.id === tx.paymentMethodId)?.name;
  const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name;
  const typeOf = (id: string | null) => accounts.find((a) => a.id === id)?.type;
  const title =
    tx.kind === 'transfer'
      ? isCardPayment(tx, typeOf)
        ? `クレジット支払い ${accountName(tx.accountId) ?? '?'} → ${accountName(tx.toAccountId) ?? '?'}`
        : `資金移動 ${accountName(tx.accountId) ?? '?'} → ${accountName(tx.toAccountId) ?? '?'}`
      : tx.reimbursement
        ? '立替の回収'
        : tx.borrowing
          ? '借りたお金'
          : (category?.name ?? '未分類');
  const subtitle = [
    showDate ? formatDate(tx.date) : null,
    tx.memo || null,
    tx.kind !== 'transfer' ? (methodName ?? accountName(tx.accountId)) : null,
    tx.auto ? '自動' : null,
    tx.recurring ? '定期' : null,
    tx.special ? (tx.kind === 'income' ? '特別な収入' : '特別な支出') : null,
    tx.importKey ? '明細から' : null,
    recordOnly.length > 0
      ? tx.kind === 'transfer' && recordOnly.length === 1
        ? `${accountName(recordOnly[0])}は記録のみ`
        : '記録のみ（残高は動かさない）'
      : null,
    tx.reimbursement?.split?.length ? `まとめて回収（${tx.reimbursement.split.length} 件）` : null,
    tx.borrowing ? `借金：${loans.find((l) => l.id === tx.borrowing?.loanId)?.name ?? '?'}` : null,
    tx.advance
      ? tx.advance.settled
        ? `立替・精算済み（自分の分 ${formatYen(tx.advance.ownAmount ?? 0)}）`
        : `立替・回収待ち（${peopleLabel(tx)}）`
      : null,
  ]
    .filter(Boolean)
    .join('・');
  const color = tx.kind === 'income' ? colors.income : tx.kind === 'expense' ? colors.text : colors.transfer;

  return (
    <Row
      onPress={() => router.push({ pathname: '/transaction/[id]', params: { id: tx.id } })}
      left={
        tx.kind === 'transfer' ? (
          <IconBadge icon="swap-horizontal" color={colors.transfer} />
        ) : (
          <IconBadge
            icon={tx.reimbursement ? 'return-down-back' : tx.borrowing ? 'cash' : (category?.icon ?? 'help')}
            color={tx.reimbursement || tx.borrowing ? colors.income : (category?.color ?? colors.subText)}
          />
        )
      }
      title={title}
      subtitle={subtitle || undefined}
      right={
        <Amount value={tx.kind === 'expense' ? -tx.amount : tx.amount} color={color} signed={tx.kind === 'income'} />
      }
    />
  );
}

export function BudgetRow({ status, category }: { status: BudgetStatus; category?: Category }) {
  const name = status.budget.categoryId === null ? '全体' : (category?.name ?? '削除されたカテゴリ');
  const over = status.remaining < 0;
  return (
    <View style={styles.planRow}>
      <View style={styles.planHeader}>
        <Text style={styles.planName}>{name}</Text>
        <Text style={[styles.planValue, over && { color: colors.danger }]}>
          {over ? `${formatYen(-status.remaining)} オーバー` : `残り ${formatYen(status.remaining)}`}
        </Text>
      </View>
      <ProgressBar ratio={status.ratio} color={category?.color ?? colors.primary} />
      <Text style={styles.planCaption}>
        {formatYen(status.spent)} / {formatYen(status.budget.monthlyAmount)}
      </Text>
    </View>
  );
}

export function GoalRow({ goal, progress }: { goal: Goal; progress: GoalProgress }) {
  return (
    <View style={styles.planRow}>
      <View style={styles.planHeader}>
        <Text style={styles.planName}>{goal.name}</Text>
        <Text style={styles.planValue}>{Math.floor(progress.ratio * 100)}%</Text>
      </View>
      <ProgressBar ratio={progress.ratio} color={colors.income} />
      <Text style={styles.planCaption}>
        {formatYen(progress.current)} / {formatYen(goal.targetAmount)}
        {goal.targetDate ? `（${formatDate(goal.targetDate)}まで）` : ''}
        {progress.monthlyNeeded !== null ? `・毎月 ${formatYen(progress.monthlyNeeded)}` : ''}
        {progress.remaining === 0 ? '・達成！' : ''}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  planRow: { gap: 6, paddingVertical: 6 },
  planHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  planName: { fontSize: 15, fontWeight: '600', color: colors.text },
  planValue: { fontSize: 14, fontWeight: '600', color: colors.text },
  planCaption: { fontSize: 12, color: colors.subText },
});

/** 定期の支払いの行：名前・金額・「毎月 15 日・楽天カード」・次の記録日 */
export function SubscriptionRow({ sub, today }: { sub: Subscription; today: string }) {
  const { categories, allAccounts, allPaymentMethods } = useData();
  const category = categories.find((c) => c.id === sub.categoryId);
  const paidWith =
    allPaymentMethods.find((m) => m.id === sub.paymentMethodId)?.name ??
    allAccounts.find((a) => a.id === sub.accountId)?.name;
  const next = nextDueDate(sub, today);
  const subtitle = [
    cycleLabel(sub),
    paidWith ?? null,
    sub.active ? `次は ${Number(next.slice(5, 7))}/${Number(next.slice(8, 10))}` : '止めています',
  ]
    .filter(Boolean)
    .join('・');
  return (
    <Row
      onPress={() => router.push({ pathname: '/subscription/[id]', params: { id: sub.id } })}
      left={
        <IconBadge
          icon={category?.icon ?? 'repeat'}
          color={sub.active ? (category?.color ?? colors.subText) : colors.border}
        />
      }
      title={sub.name}
      subtitle={subtitle}
      right={<Amount value={-sub.amount} color={sub.active ? colors.text : colors.subText} />}
    />
  );
}

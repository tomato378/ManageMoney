import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { dismissCardPaymentNotice, useCardPaymentNotices } from '@/data/cardPayments';
import { dismissSubscriptionNotice, useSubscriptionNotices } from '@/data/subscriptions';
import { useData } from '@/data/DataProvider';
import { useReceiptInbox } from '@/data/receiptInbox';
import {
  budgetStatuses,
  goalProgress,
  overallBudgetRemaining,
  specialTotals,
  summarizeTransactions,
  totalAssets,
} from '@/lib/calc';
import { formatPeriod } from '@/lib/cardBilling';
import { formatMonth, today } from '@/lib/date';
import { formatYen } from '@/lib/money';
import { Amount, Card, Empty, Fab, Screen, SectionTitle, TextLink } from '@/ui/components';
import type { Category } from '@/types';
import { BudgetRow, GoalRow, TransactionRow } from '@/ui/rows';
import { FreeMoneyHero } from '@/ui/FreeMoneyCard';
import { TaskList } from '@/ui/TaskList';
import { colors, spacing } from '@/ui/theme';

export default function HomeScreen() {
  const { accounts, categories, budgets, goals, settings, thisMonth, thisMonthTransactions } = useData();
  const summary = summarizeTransactions(thisMonthTransactions);
  const special = specialTotals(thisMonthTransactions);
  const remaining = overallBudgetRemaining(budgets, thisMonthTransactions);
  const statuses = budgetStatuses(budgets, thisMonthTransactions).sort((a, b) => b.ratio - a.ratio);
  const recent = thisMonthTransactions.slice(0, 5);
  const quickCategories = settings.quickCategoryIds
    .map((id) => categories.find((c) => c.id === id && c.kind === 'expense'))
    .filter((c): c is Category => !!c);
  const pending = useReceiptInbox();
  const cardNotices = useCardPaymentNotices();
  const subscriptionNotices = useSubscriptionNotices();

  return (
    <View style={styles.flex}>
      <Screen>
        {subscriptionNotices.map((n) => (
          <Card key={n.transactionId} style={styles.notice}>
            <Text style={styles.noticeTitle}>
              {n.name} {formatYen(n.amount)} を記録しました
            </Text>
            <Text style={styles.noticeText}>
              定期の支払い（{Number(n.date.slice(5, 7))}/{Number(n.date.slice(8, 10))}
              {n.paidWith ? `・${n.paidWith}` : ''}）。金額が違うときは「確認する」から直せます。
            </Text>
            <View style={styles.noticeActions}>
              <TextLink
                title="確認する"
                onPress={() => {
                  dismissSubscriptionNotice(n.transactionId);
                  router.push({ pathname: '/transaction/[id]', params: { id: n.transactionId } });
                }}
              />
              <TextLink title="閉じる" onPress={() => dismissSubscriptionNotice(n.transactionId)} />
            </View>
          </Card>
        ))}
        {cardNotices.map((n) => (
          <Card key={n.transactionId} style={styles.notice}>
            <Text style={styles.noticeTitle}>
              {n.cardName}の引き落とし {formatYen(n.amount)} を記録しました
            </Text>
            <Text style={styles.noticeText}>
              {Number(n.date.slice(5, 7))}/{Number(n.date.slice(8, 10))}・{n.fromName}から（{formatPeriod(n.period)}{' '}
              利用分）。金額が違うときは「確認する」から直せます。
            </Text>
            <View style={styles.noticeActions}>
              <TextLink
                title="確認する"
                onPress={() => {
                  dismissCardPaymentNotice(n.transactionId);
                  router.push({ pathname: '/transaction/[id]', params: { id: n.transactionId } });
                }}
              />
              <TextLink title="閉じる" onPress={() => dismissCardPaymentNotice(n.transactionId)} />
            </View>
          </Card>
        ))}
        <TaskList />
        <Card style={styles.hero}>
          <Text style={styles.heroLabel}>総資産</Text>
          <Amount value={totalAssets(accounts)} size={32} color="#FFFFFF" />
          <Text style={styles.heroCaption}>{accounts.length}口座</Text>
        </Card>
        <FreeMoneyHero />

        <Card>
          <View style={styles.quickRow}>
            <QuickButton label="－ 支出" color={colors.expense} filled onPress={() => quickAdd({ kind: 'expense' })} />
            <QuickButton label="＋ 収入" color={colors.income} filled onPress={() => quickAdd({ kind: 'income' })} />
            <QuickButton
              label="⇄ 資金移動"
              color={colors.transfer}
              filled
              onPress={() => quickAdd({ kind: 'transfer' })}
            />
          </View>
          <View style={styles.quickRow}>
            <QuickButton label="📷 撮っておく" color={colors.primary} filled onPress={() => router.push('/capture')} />
            <QuickButton
              label={`🧾 未登録 ${pending?.length ?? 0}`}
              color={colors.primary}
              filled={(pending?.length ?? 0) > 0}
              onPress={() => router.push('/inbox')}
            />
            <QuickButton
              label="🎤 音声"
              color={colors.primary}
              filled
              onPress={() => router.push({ pathname: '/quick-add', params: { kind: 'expense', voice: '1' } })}
            />
          </View>
          {quickCategories.length > 0 ? (
            <View style={styles.quickRow}>
              {quickCategories.map((c) => (
                <QuickButton
                  key={c.id}
                  label={c.name}
                  color={c.color}
                  onPress={() => quickAdd({ kind: 'expense', categoryId: c.id })}
                />
              ))}
            </View>
          ) : null}
        </Card>

        <Card>
          <SectionTitle title={`${formatMonth(thisMonth)}の収支`} />
          <View style={styles.summaryRow}>
            <SummaryItem label="収入" value={summary.income} color={colors.income} />
            <SummaryItem label="支出" value={summary.expense} color={colors.expense} />
            <SummaryItem label="差額" value={summary.net} color={summary.net < 0 ? colors.expense : colors.text} />
          </View>
          {special.items.length > 0 ? (
            <Text style={styles.special}>
              {[
                special.expense > 0 ? `特別な支出 ${formatYen(special.expense)}` : null,
                special.income > 0 ? `特別な収入 ${formatYen(special.income)}` : null,
              ]
                .filter(Boolean)
                .join('・')}
              は普段の収支とは別にしています（収支タブで見られます）
            </Text>
          ) : null}
          {remaining !== null ? (
            <Text style={[styles.remaining, remaining < 0 && { color: colors.danger }]}>
              {remaining < 0 ? `予算を ${formatYen(-remaining)} オーバー` : `今月あと ${formatYen(remaining)} 使えます`}
            </Text>
          ) : null}
        </Card>

        {statuses.length > 0 ? (
          <Card>
            <SectionTitle title="予算" action={<TextLink title="すべて" onPress={() => router.navigate('/plan')} />} />
            {statuses.slice(0, 3).map((s) => (
              <BudgetRow key={s.budget.id} status={s} category={categories.find((c) => c.id === s.budget.categoryId)} />
            ))}
          </Card>
        ) : null}

        {goals.length > 0 ? (
          <Card>
            <SectionTitle title="目標" />
            {goals.map((g) => (
              <GoalRow key={g.id} goal={g} progress={goalProgress(g, accounts, today())} />
            ))}
          </Card>
        ) : null}

        <Card>
          <SectionTitle
            title="最近の取引"
            action={<TextLink title="すべて" onPress={() => router.navigate('/transactions')} />}
          />
          {recent.length === 0 ? <Empty message="今月の取引はまだありません" /> : null}
          {recent.map((tx) => (
            <TransactionRow key={tx.id} tx={tx} categories={categories} accounts={accounts} showDate />
          ))}
        </Card>
      </Screen>
      <Fab onPress={() => router.push({ pathname: '/transaction/[id]', params: { id: 'new' } })} label="取引を追加" />
    </View>
  );
}

function quickAdd(params: { kind: 'expense' | 'income' | 'transfer'; categoryId?: string }) {
  router.push({ pathname: '/quick-add', params });
}

function QuickButton({
  label,
  color,
  filled = false,
  onPress,
}: {
  label: string;
  color: string;
  filled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.quickButton,
        { backgroundColor: filled ? color : `${color}22`, opacity: pressed ? 0.75 : 1 },
      ]}
      accessibilityRole="button"
    >
      <Text style={[styles.quickLabel, { color: filled ? '#FFFFFF' : color }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function SummaryItem({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <View style={styles.summaryItem}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Amount value={value} color={color} size={17} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  notice: { backgroundColor: '#ECFDF5', borderColor: colors.income, borderWidth: 1, gap: spacing.xs },
  noticeTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  noticeText: { fontSize: 13, color: colors.subText, lineHeight: 19 },
  noticeActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.lg },
  hero: { backgroundColor: colors.primary, gap: spacing.xs },
  heroLabel: { color: '#DBEAFE', fontSize: 14 },
  heroCaption: { color: '#DBEAFE', fontSize: 12 },
  quickRow: { flexDirection: 'row', gap: spacing.sm },
  quickButton: { flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
  quickLabel: { fontSize: 14, fontWeight: '700' },
  summaryRow: { flexDirection: 'row' },
  summaryItem: { flex: 1, gap: 2 },
  summaryLabel: { fontSize: 12, color: colors.subText },
  special: { marginTop: spacing.sm, fontSize: 12, color: colors.subText },
  remaining: { fontSize: 14, color: colors.income, fontWeight: '600', marginTop: spacing.xs },
});

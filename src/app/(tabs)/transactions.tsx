import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { PieChart } from 'react-native-gifted-charts';

import { useData, useMonthTransactions } from '@/data/DataProvider';
import { expenseByCategory, summarizeTransactions } from '@/lib/calc';
import { addMonths, formatDate, formatMonth, monthOf } from '@/lib/date';
import { formatYen } from '@/lib/money';
import type { Account, Category, Transaction } from '@/types';
import { Amount, Card, CONTENT_MAX_WIDTH, Empty, Fab, Loading, Screen, SectionTitle } from '@/ui/components';
import { TransactionRow } from '@/ui/rows';
import { colors, spacing } from '@/ui/theme';

export default function TransactionsScreen() {
  const { thisMonth, accounts, categories, transactions } = useData();
  const [month, setMonth] = useState(thisMonth);
  const txs = useMonthTransactions(month);
  const trend = monthlyExpenses(transactions, trendEnd(month, thisMonth));

  return (
    <View style={styles.flex}>
      <View style={styles.monthBarOuter}>
        <View style={styles.monthBar}>
          <Pressable onPress={() => setMonth(addMonths(month, -1))} hitSlop={12} accessibilityLabel="前の月">
            <Ionicons name="chevron-back" size={24} color={colors.text} />
          </Pressable>
          <Pressable onPress={() => setMonth(thisMonth)}>
            <Text style={styles.monthText}>{formatMonth(month)}</Text>
          </Pressable>
          <Pressable onPress={() => setMonth(addMonths(month, 1))} hitSlop={12} accessibilityLabel="次の月">
            <Ionicons name="chevron-forward" size={24} color={colors.text} />
          </Pressable>
        </View>
      </View>

      {txs === null ? (
        <Loading />
      ) : (
        <MonthDetail
          txs={txs}
          categories={categories}
          accounts={accounts}
          trend={<MonthlyBars trend={trend} month={month} onSelect={setMonth} />}
        />
      )}

      <Fab onPress={() => router.push({ pathname: '/transaction/[id]', params: { id: 'new' } })} label="取引を追加" />
    </View>
  );
}

/** 棒グラフに出す 12 か月の最後の月（今月まで。選んだ月がそれより前なら、選んだ月が入るようにずらす） */
function trendEnd(month: string, thisMonth: string): string {
  const end = month > thisMonth ? month : thisMonth;
  return month < addMonths(end, -11) ? addMonths(month, 11) : end;
}

/** end までの 12 か月の、月ごとの支出（家計簿の金額） */
function monthlyExpenses(transactions: Transaction[], end: string): { month: string; expense: number }[] {
  const months = Array.from({ length: 12 }, (_, i) => addMonths(end, i - 11));
  const byMonth = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    const m = monthOf(tx.date);
    if (m < months[0] || m > end) continue;
    byMonth.set(m, [...(byMonth.get(m) ?? []), tx]);
  }
  return months.map((m) => ({ month: m, expense: summarizeTransactions(byMonth.get(m) ?? []).expense }));
}

/** 月ごとの支出の棒グラフ。棒を押すとその月を表示する */
function MonthlyBars({
  trend,
  month,
  onSelect,
}: {
  trend: { month: string; expense: number }[];
  month: string;
  onSelect: (month: string) => void;
}) {
  const max = Math.max(...trend.map((t) => t.expense), 1);
  const withData = trend.filter((t) => t.expense > 0);
  const average = withData.length > 0 ? Math.round(withData.reduce((s, t) => s + t.expense, 0) / withData.length) : 0;
  return (
    <Card>
      <SectionTitle title="月ごとの支出" />
      <View style={styles.bars}>
        {trend.map((t) => {
          const selected = t.month === month;
          return (
            <Pressable
              key={t.month}
              style={styles.barColumn}
              onPress={() => onSelect(t.month)}
              accessibilityRole="button"
              accessibilityLabel={`${formatMonth(t.month)}の支出 ${formatYen(t.expense)}`}
            >
              <View style={styles.barArea}>
                <View
                  style={[
                    styles.bar,
                    { height: `${(t.expense / max) * 100}%`, backgroundColor: selected ? colors.expense : '#FCA5A5' },
                  ]}
                />
              </View>
              <Text style={[styles.barLabel, selected && styles.barLabelSelected]}>
                {Number(t.month.slice(5, 7))}月
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.trendNote}>
        {formatMonth(month)}：{formatYen(trend.find((t) => t.month === month)?.expense ?? 0)}
        {average > 0 ? `（記録のある月の平均 ${formatYen(average)}）` : ''}
      </Text>
    </Card>
  );
}

function MonthDetail({
  txs,
  categories,
  accounts,
  trend,
}: {
  txs: Transaction[];
  categories: Category[];
  accounts: Account[];
  trend: React.ReactNode;
}) {
  const summary = summarizeTransactions(txs);
  const byCategory = expenseByCategory(txs);
  const pieData = byCategory.map((t) => {
    const category = categories.find((c) => c.id === t.categoryId);
    return { value: t.amount, color: category?.color ?? colors.subText, name: category?.name ?? '未分類' };
  });
  const days = groupByDate(txs);

  return (
    <Screen>
      <Card>
        <View style={styles.summaryRow}>
          <View style={styles.summaryItem}>
            <Text style={styles.label}>収入</Text>
            <Amount value={summary.income} color={colors.income} />
          </View>
          <View style={styles.summaryItem}>
            <Text style={styles.label}>支出</Text>
            <Amount value={summary.expense} color={colors.expense} />
          </View>
          <View style={styles.summaryItem}>
            <Text style={styles.label}>差額</Text>
            <Amount value={summary.net} />
          </View>
        </View>
      </Card>

      {trend}

      {pieData.length > 0 ? (
        <Card>
          <SectionTitle title="支出の内訳" />
          <View style={styles.chartRow}>
            <PieChart
              data={pieData}
              donut
              radius={70}
              innerRadius={45}
              centerLabelComponent={() => <Text style={styles.chartCenter}>{formatYen(summary.expense)}</Text>}
            />
            <View style={styles.legend}>
              {pieData.map((d) => (
                <View key={d.name} style={styles.legendRow}>
                  <View style={[styles.legendDot, { backgroundColor: d.color }]} />
                  <Text style={styles.legendName} numberOfLines={1}>
                    {d.name}
                  </Text>
                  <Text style={styles.legendAmount}>{formatYen(d.value)}</Text>
                  <Text style={styles.legendValue}>{Math.round((d.value / summary.expense) * 100)}%</Text>
                </View>
              ))}
            </View>
          </View>
        </Card>
      ) : null}

      {days.length === 0 ? <Empty message="この月の取引はありません" /> : null}
      {days.map(([date, items]) => (
        <Card key={date}>
          <Text style={styles.dateHeader}>{formatDate(date)}</Text>
          {items.map((tx) => (
            <TransactionRow key={tx.id} tx={tx} categories={categories} accounts={accounts} />
          ))}
        </Card>
      ))}
    </Screen>
  );
}

function groupByDate(txs: Transaction[]): [string, Transaction[]][] {
  const groups = new Map<string, Transaction[]>();
  for (const tx of txs) {
    const list = groups.get(tx.date) ?? [];
    list.push(tx);
    groups.set(tx.date, list);
  }
  return [...groups.entries()];
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  monthBarOuter: {
    backgroundColor: colors.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  monthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
  },
  monthText: { fontSize: 17, fontWeight: '700', color: colors.text },
  summaryRow: { flexDirection: 'row' },
  summaryItem: { flex: 1, gap: 2 },
  label: { fontSize: 12, color: colors.subText },
  chartRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  chartCenter: { fontSize: 12, fontWeight: '700', color: colors.text },
  legend: { flex: 1, gap: 6 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendName: { flex: 1, fontSize: 13, color: colors.text },
  legendAmount: { fontSize: 13, color: colors.text },
  legendValue: { fontSize: 13, color: colors.subText, width: 36, textAlign: 'right' },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 120 },
  barColumn: { flex: 1, alignItems: 'center', gap: 4, height: '100%' },
  barArea: { flex: 1, width: '100%', justifyContent: 'flex-end' },
  bar: { width: '100%', borderTopLeftRadius: 3, borderTopRightRadius: 3, minHeight: 1 },
  barLabel: { fontSize: 10, color: colors.subText },
  barLabelSelected: { color: colors.text, fontWeight: '700' },
  trendNote: { fontSize: 12, color: colors.subText },
  dateHeader: { fontSize: 13, fontWeight: '600', color: colors.subText },
});

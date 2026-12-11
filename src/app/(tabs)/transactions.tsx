import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { PieChart } from 'react-native-gifted-charts';

import { useData, useMonthTransactions } from '@/data/DataProvider';
import { cardPaymentTotals, expenseByCategory, specialTotals, summarizeTransactions } from '@/lib/calc';
import { addMonths, formatDate, formatMonth, monthOf } from '@/lib/date';
import { isUnfilled } from '@/lib/defaults';
import { formatYen } from '@/lib/money';
import type { Account, Category, Transaction } from '@/types';
import {
  Amount,
  Card,
  Chip,
  ChipRow,
  CONTENT_MAX_WIDTH,
  Empty,
  Fab,
  Loading,
  Screen,
  SectionTitle,
  TextLink,
} from '@/ui/components';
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
          unfilledTotal={transactions.filter(isUnfilledTx).length}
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
  unfilledTotal,
}: {
  txs: Transaction[];
  categories: Category[];
  accounts: Account[];
  trend: React.ReactNode;
  /** すべての月の「あとで記入」の件数 */
  unfilledTotal: number;
}) {
  const [source, setSource] = useState<Source>('all');
  const summary = summarizeTransactions(txs);
  // その月のクレジット支払い（銀行からカードへ。収支には入れない）
  const cardTotals = cardPaymentTotals(txs, accounts);
  // 特別な支出・収入（普段の収支とは別に出す）
  const special = specialTotals(txs);
  const hasSpecial = special.items.length > 0;
  const byCategory = expenseByCategory(txs);
  const pieData = byCategory.map((t) => {
    const category = categories.find((c) => c.id === t.categoryId);
    return { value: t.amount, color: category?.color ?? colors.subText, name: category?.name ?? '未分類' };
  });
  const filter = SOURCES.find((s) => s.value === source)!;
  const days = groupByDate(txs.filter(filter.test));

  return (
    <Screen>
      {unfilledTotal > 0 ? (
        <Card>
          <View style={styles.unfilledRow}>
            <Text style={styles.unfilledText}>
              「あとで記入」が {unfilledTotal}{' '}
              件あります。明細から取り込んで、何に使ったか・何のお金かをまだ書いていない取引です。
            </Text>
            <TextLink title="記入する" onPress={() => router.push('/unfilled')} />
          </View>
        </Card>
      ) : null}

      <Card>
        <View style={styles.summaryRow}>
          <View style={styles.summaryItem}>
            <Text style={styles.label}>{hasSpecial ? '普段の収入' : '収入'}</Text>
            <Amount value={summary.income} color={colors.income} />
          </View>
          <View style={styles.summaryItem}>
            <Text style={styles.label}>{hasSpecial ? '普段の支出' : '支出'}</Text>
            <Amount value={summary.expense} color={colors.expense} />
          </View>
          <View style={styles.summaryItem}>
            <Text style={styles.label}>差額</Text>
            <Amount value={summary.net} />
          </View>
        </View>
        {hasSpecial ? (
          <View style={styles.special}>
            {special.expense > 0 ? (
              <Text style={styles.specialLine}>
                {`特別な支出 ${formatYen(special.expense)}（${special.items
                  .filter((t) => t.kind === 'expense')
                  .map((t) => `${t.memo || '支出'} ${formatYen(t.amount)}`)
                  .join('・')}）`}
              </Text>
            ) : null}
            {special.income > 0 ? (
              <Text style={styles.specialLine}>
                {`特別な収入 ${formatYen(special.income)}（${special.items
                  .filter((t) => t.kind === 'income')
                  .map((t) => `${t.memo || '収入'} ${formatYen(t.amount)}`)
                  .join('・')}）`}
              </Text>
            ) : null}
            <Text style={styles.specialTotal}>
              {`全部込みの差額 ${formatYen(summary.net + special.income - special.expense)}`}
            </Text>
            <Text style={styles.cardPayment}>
              特別な支出・収入は口座の残高と総資産には入りますが、普段の収支・カテゴリの内訳・予算・月ごとの支出には入れていません。
            </Text>
          </View>
        ) : null}
        {cardTotals.length > 0 ? (
          <Text style={styles.cardPayment}>
            {`クレジット支払い ${formatYen(cardTotals.reduce((sum, t) => sum + t.amount, 0))}（${cardTotals
              .map((t) => `${accounts.find((a) => a.id === t.cardAccountId)?.name ?? 'カード'} ${formatYen(t.amount)}`)
              .join(
                '・',
              )}）。銀行からカードに払った額で、収支には入れていません（使った内容はカードの支出として入ります）。`}
          </Text>
        ) : null}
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

      {txs.length > 0 ? (
        <ChipRow>
          {SOURCES.map((s) => {
            const count = txs.filter(s.test).length;
            return (
              <Chip
                key={s.value}
                label={`${s.label} ${count}`}
                selected={s.value === source}
                onPress={() => setSource(s.value)}
              />
            );
          })}
        </ChipRow>
      ) : null}
      {days.length === 0 ? (
        <Empty
          message={source === 'all' ? 'この月の取引はありません' : `この月の「${filter.label}」の取引はありません`}
        />
      ) : null}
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

/** 「あとで記入」の取引（明細から取り込んで、何に使ったか・何のお金かをまだ書いていない） */
const isUnfilledTx = (t: Transaction) => t.kind !== 'transfer' && isUnfilled(t.categoryId);

type Source = 'all' | 'manual' | 'import' | 'unfilled';

/** 一覧の絞り込み：自分で入力した記録・明細から取り込んだ記録・あとで記入 */
const SOURCES: { value: Source; label: string; test: (t: Transaction) => boolean }[] = [
  { value: 'all', label: 'すべて', test: () => true },
  { value: 'manual', label: '自分で入力', test: (t) => !t.importKey && !t.auto && !t.recurring },
  { value: 'import', label: '明細から', test: (t) => !!t.importKey },
  { value: 'unfilled', label: 'あとで記入', test: isUnfilledTx },
];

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
  special: { marginTop: spacing.sm, gap: 2 },
  specialLine: { fontSize: 13, color: colors.text, lineHeight: 19 },
  specialTotal: { fontSize: 13, fontWeight: '600', color: colors.text },
  cardPayment: { marginTop: spacing.sm, fontSize: 12, color: colors.subText, lineHeight: 18 },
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
  unfilledRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  unfilledText: { flex: 1, minWidth: 0, fontSize: 13, color: colors.text, lineHeight: 19 },
});

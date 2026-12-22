import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { PieChart } from 'react-native-gifted-charts';

import { useData, useMonthTransactions } from '@/data/DataProvider';
import {
  cardPaymentTotals,
  expenseByCategory,
  monthlySummaries,
  specialTotals,
  summarizeTransactions,
  type MonthlySummary,
} from '@/lib/calc';
import { addMonths, formatDate, formatMonth } from '@/lib/date';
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
  const trend = monthlySummaries(transactions, trendEnd(month, thisMonth));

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

/** 月ごとの収入・支出（棒を 2 本ずつ並べる）と、差額を月ごとに一覧にしたもの。月を押すとその月を表示する */
function MonthlyBars({
  trend,
  month,
  onSelect,
}: {
  trend: MonthlySummary[];
  month: string;
  onSelect: (month: string) => void;
}) {
  const max = Math.max(...trend.flatMap((t) => [t.income, t.expense]), 1);
  const total = trend.reduce((sum, t) => ({ income: sum.income + t.income, expense: sum.expense + t.expense }), {
    income: 0,
    expense: 0,
  });
  // 新しい月が上
  const rows = [...trend].reverse();
  return (
    <Card>
      <SectionTitle title="月ごとの収支" />
      <View style={styles.legendBar}>
        <View style={styles.legendRow}>
          <View style={[styles.legendDot, { backgroundColor: colors.income }]} />
          <Text style={styles.label}>収入</Text>
        </View>
        <View style={styles.legendRow}>
          <View style={[styles.legendDot, { backgroundColor: colors.expense }]} />
          <Text style={styles.label}>支出</Text>
        </View>
      </View>
      <View style={styles.bars}>
        {trend.map((t) => {
          const selected = t.month === month;
          return (
            <Pressable
              key={t.month}
              style={styles.barColumn}
              onPress={() => onSelect(t.month)}
              accessibilityRole="button"
              accessibilityLabel={`${formatMonth(t.month)}のグラフ 収入 ${formatYen(t.income)} 支出 ${formatYen(t.expense)}`}
            >
              <View style={styles.barArea}>
                <View style={styles.barPair}>
                  <View
                    style={[
                      styles.bar,
                      styles.barHalf,
                      { height: `${(t.income / max) * 100}%`, backgroundColor: selected ? colors.income : '#86EFAC' },
                    ]}
                  />
                  <View
                    style={[
                      styles.bar,
                      styles.barHalf,
                      { height: `${(t.expense / max) * 100}%`, backgroundColor: selected ? colors.expense : '#FCA5A5' },
                    ]}
                  />
                </View>
              </View>
              <Text style={[styles.barLabel, selected && styles.barLabelSelected]}>
                {Number(t.month.slice(5, 7))}月
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.tableHeader}>
        <Text style={[styles.cellMonth, styles.th]}>月</Text>
        <Text style={[styles.cell, styles.th]}>収入</Text>
        <Text style={[styles.cell, styles.th]}>支出</Text>
        <Text style={[styles.cell, styles.th]}>差額</Text>
      </View>
      {rows.map((t) => {
        const net = t.income - t.expense;
        const empty = t.income === 0 && t.expense === 0;
        return (
          <Pressable
            key={t.month}
            onPress={() => onSelect(t.month)}
            accessibilityRole="button"
            accessibilityLabel={`${formatMonth(t.month)} 収入 ${formatYen(t.income)} 支出 ${formatYen(t.expense)} 差額 ${formatYen(net)}`}
            style={[styles.tableRow, t.month === month && styles.tableRowSelected]}
          >
            <Text style={[styles.cellMonth, t.month === month && styles.barLabelSelected]}>
              {t.month.slice(0, 4)}/{Number(t.month.slice(5, 7))}
            </Text>
            <Text style={[styles.cell, { color: empty ? colors.subText : colors.income }]}>{formatYen(t.income)}</Text>
            <Text style={[styles.cell, { color: empty ? colors.subText : colors.expense }]}>
              {formatYen(t.expense)}
            </Text>
            <Text
              style={[
                styles.cell,
                styles.cellNet,
                { color: empty ? colors.subText : net < 0 ? colors.expense : colors.text },
              ]}
            >
              {net > 0 ? '+' : ''}
              {formatYen(net)}
            </Text>
          </Pressable>
        );
      })}
      <View style={[styles.tableRow, styles.tableTotal]}>
        <Text style={[styles.cellMonth, styles.th]}>12か月計</Text>
        <Text style={[styles.cell, { color: colors.income }]}>{formatYen(total.income)}</Text>
        <Text style={[styles.cell, { color: colors.expense }]}>{formatYen(total.expense)}</Text>
        <Text
          style={[
            styles.cell,
            styles.cellNet,
            { color: total.income - total.expense < 0 ? colors.expense : colors.text },
          ]}
        >
          {total.income - total.expense > 0 ? '+' : ''}
          {formatYen(total.income - total.expense)}
        </Text>
      </View>
      <Text style={styles.trendNote}>特別な支出・収入と、借りたお金・立替の回収は入っていません。</Text>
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
              特別な支出・収入は口座の残高と総資産には入りますが、普段の収支・カテゴリの内訳・予算・月ごとの収支には入れていません。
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
  barPair: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 1 },
  barHalf: { flex: 1, width: undefined },
  legendBar: { flexDirection: 'row', gap: spacing.md },
  tableHeader: {
    flexDirection: 'row',
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  tableRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, paddingHorizontal: 2, borderRadius: 6 },
  tableRowSelected: { backgroundColor: '#EFF6FF' },
  tableTotal: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    borderRadius: 0,
    marginTop: 2,
  },
  th: { fontSize: 11, fontWeight: '600', color: colors.subText },
  cellMonth: { width: 62, fontSize: 12, color: colors.text, fontVariant: ['tabular-nums'] },
  cell: { flex: 1, textAlign: 'right', fontSize: 12, color: colors.text, fontVariant: ['tabular-nums'] },
  cellNet: { fontWeight: '700' },
  barLabel: { fontSize: 10, color: colors.subText },
  barLabelSelected: { color: colors.text, fontWeight: '700' },
  trendNote: { fontSize: 12, color: colors.subText },
  dateHeader: { fontSize: 13, fontWeight: '600', color: colors.subText },
  unfilledRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  unfilledText: { flex: 1, minWidth: 0, fontSize: 13, color: colors.text, lineHeight: 19 },
});

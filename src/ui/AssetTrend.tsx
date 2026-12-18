import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { assetTrend, type AppData } from '@/data/state';
import { formatMonth, today } from '@/lib/date';
import { formatYen } from '@/lib/money';
import { Card, SectionTitle } from './components';
import { colors } from './theme';

/**
 * 総資産の推移（月の終わりごと、12 か月）。棒を押すとその月の総資産と前の月からの増減を出す。
 * 今の残高から記録を戻して計算するので、特別な支出・収入で減った・増えた月もわかる
 */
export function AssetTrendCard() {
  const data = useData();
  const date = today();
  const trend = useMemo(() => {
    const appData: AppData = {
      accounts: data.allAccounts,
      paymentMethods: data.allPaymentMethods,
      categories: data.categories,
      transactions: data.transactions,
      budgets: data.budgets,
      goals: data.goals,
      subscriptions: data.subscriptions,
      loans: data.loans,
      reserves: data.reserves,
      settings: data.settings,
    };
    return assetTrend(appData, date);
  }, [data, date]);
  const [selected, setSelected] = useState<string | null>(null);
  const month = selected ?? trend[trend.length - 1]?.month;
  if (trend.length === 0) return null;
  const values = trend.map((t) => t.total);
  const max = Math.max(...values);
  const min = Math.min(...values);
  // 差が見えるように、いちばん少ない月の少し下から描く（0 以上のときは 0 を下にしない）
  const range = Math.max(max - min, Math.abs(max) * 0.05, 1);
  const floor = min >= 0 ? Math.max(0, min - range * 0.6) : min - range * 0.6;
  const index = trend.findIndex((t) => t.month === month);
  const point = trend[index];
  const prev = index > 0 ? trend[index - 1] : null;
  const change = prev ? point.total - prev.total : null;

  return (
    <Card>
      <SectionTitle title="総資産の推移" />
      <View style={styles.bars}>
        {trend.map((t) => {
          const isSelected = t.month === month;
          const ratio = (t.total - floor) / (max - floor || 1);
          return (
            <Pressable
              key={t.month}
              style={styles.barColumn}
              onPress={() => setSelected(t.month)}
              accessibilityRole="button"
              accessibilityLabel={`${formatMonth(t.month)}末の総資産 ${formatYen(t.total)}`}
            >
              <View style={styles.barArea}>
                <View
                  style={[
                    styles.bar,
                    {
                      height: `${Math.max(2, ratio * 100)}%`,
                      backgroundColor: isSelected ? colors.primary : '#BFDBFE',
                    },
                  ]}
                />
              </View>
              <Text style={[styles.barLabel, isSelected && styles.barLabelSelected]}>
                {Number(t.month.slice(5, 7))}月
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.note}>
        {`${formatMonth(point.month)}${index === trend.length - 1 ? '（今日）' : '末'}：${formatYen(point.total)}`}
        {change !== null ? `（前の月から ${change >= 0 ? '+' : ''}${formatYen(change)}）` : ''}
      </Text>
      <Text style={styles.hint}>
        今の残高から記録を戻して計算しています。資金移動では変わらず、特別な支出・収入も含みます。証券・暗号資産は今の評価額のままです。
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 120 },
  barColumn: { flex: 1, alignItems: 'center', gap: 4, height: '100%' },
  barArea: { flex: 1, width: '100%', justifyContent: 'flex-end' },
  bar: { width: '100%', borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  barLabel: { fontSize: 10, color: colors.subText },
  barLabelSelected: { color: colors.text, fontWeight: '700' },
  note: { fontSize: 13, color: colors.text },
  hint: { fontSize: 11, color: colors.subText, lineHeight: 16 },
});

import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { formatMonth } from '@/lib/date';
import { formatYen } from '@/lib/money';
import { loanSummary } from '@/lib/loan';
import { accountPerformance } from '@/lib/performance';
import type { Account } from '@/types';
import { Card, TextLink } from './components';
import { colors, spacing } from './theme';

const signed = (amount: number) => (amount > 0 ? `＋${formatYen(amount)}` : formatYen(amount));

/**
 * 証券・暗号資産の口座（FX など）の運用成績：入れた額・出した額・今の評価額と、そこから出る損益。
 * 資金移動の記録を日付に関係なく全部数える（残高の基準日より前の記録も入る）
 */
export function PerformanceCard({ account }: { account: Account }) {
  const { transactions, loans } = useData();
  const p = accountPerformance(account, transactions);
  const linked = loans.filter((l) => l.accountId === account.id);

  return (
    <Card style={styles.card}>
      <Text style={styles.title}>運用成績</Text>
      {p.count === 0 ? (
        <Text style={styles.hint}>
          この口座への入金・出金の記録がまだありません。取引の入力で「資金移動」を選んで、入れたお金・出したお金を記録すると、損益がわかります（過去の日付なら残高は動きません）。
        </Text>
      ) : (
        <>
          <View style={styles.sum}>
            <Line label="入金計（入れた額）" value={formatYen(p.deposits)} />
            <Line label="出金計（出した額）" value={formatYen(p.withdrawals)} />
            <Line label="今の評価額" value={formatYen(p.value)} />
            <Line
              label="損益（評価額＋出金計−入金計）"
              value={signed(p.profit)}
              strong
              color={p.profit < 0 ? colors.expense : colors.income}
            />
          </View>
          <Text style={styles.subTitle}>月ごとの入出金</Text>
          {[...p.months].reverse().map((m) => (
            <View key={m.month} style={styles.line}>
              <Text style={styles.lineLabel}>{formatMonth(m.month)}</Text>
              <Text style={styles.lineValue}>
                {[
                  m.deposit ? `入金 ${formatYen(m.deposit)}` : null,
                  m.withdrawal ? `出金 ${formatYen(m.withdrawal)}` : null,
                ]
                  .filter(Boolean)
                  .join('　')}
              </Text>
            </View>
          ))}
        </>
      )}
      <Text style={styles.hint}>
        評価額は「現在の残高・評価額」に入れた額です。値動きは自動では反映されないので、ときどき実際の額に書き換えてください。
      </Text>
      {linked.map((l) => (
        <TextLink
          key={l.id}
          title={`借金「${l.name}」：元金の残り ${formatYen(loanSummary(l).remaining)} →`}
          onPress={() => router.push({ pathname: '/loan/[id]', params: { id: l.id } })}
        />
      ))}
    </Card>
  );
}

function Line({ label, value, strong, color }: { label: string; value: string; strong?: boolean; color?: string }) {
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.strong]}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.strong, color ? { color } : null]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  title: { fontSize: 15, fontWeight: '700', color: colors.text },
  sum: { gap: 4 },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  lineLabel: { flex: 1, fontSize: 13, color: colors.text },
  lineValue: { fontSize: 13, color: colors.text, fontVariant: ['tabular-nums'] },
  strong: { fontWeight: '700' },
  subTitle: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});

import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { balanceBreakdown, type BreakdownItem } from '@/lib/balanceEffect';
import { formatDate } from '@/lib/date';
import { formatYen } from '@/lib/money';
import type { Account } from '@/types';
import { Card } from './components';
import { TransactionRow } from './rows';
import { colors, spacing } from './theme';

const PREVIEW = 8;
const signed = (amount: number) => (amount > 0 ? `+${formatYen(amount)}` : formatYen(amount));

/**
 * 口座の残高の内訳：基準日に確かめた残高 ＋ それより後の取引 ＝ 今の残高。
 * 実際の残高とずれたときに、どこで違ったかを探せるように、基準日以前の「記録のみ」の取引も出す
 */
export function BalanceBreakdownCard({ account }: { account: Account }) {
  const { allAccounts, transactions, categories } = useData();
  const [showAll, setShowAll] = useState(false);
  const b = balanceBreakdown({ accounts: allAccounts, transactions }, account.id);
  const movedSum = b.moved.reduce((sum, i) => sum + i.amount, 0);
  const credit = account.type === 'credit';

  const list = (items: BreakdownItem[], label: string) =>
    items.length > 0 ? (
      <View style={styles.list} accessibilityLabel={label}>
        {(showAll ? items : items.slice(0, PREVIEW)).map((i) => (
          <View key={i.tx.id}>
            <TransactionRow tx={i.tx} categories={categories} accounts={allAccounts} showDate />
            <Text style={[styles.delta, { color: i.amount > 0 ? colors.income : colors.text }]}>
              {account.name} {signed(i.amount)}
            </Text>
          </View>
        ))}
      </View>
    ) : null;
  const hidden = Math.max(0, b.moved.length - PREVIEW) + Math.max(0, b.recordOnly.length - PREVIEW);

  return (
    <Card style={styles.card}>
      <Text style={styles.title}>残高の内訳</Text>
      <View style={styles.sum}>
        <Line
          label={b.asOf ? `${formatDate(b.asOf)} 時点で確かめた残高（基準日）` : '入力した残高'}
          value={formatYen(b.base)}
        />
        <Line label={`＋ 基準日より後の取引 ${b.moved.length} 件`} value={signed(movedSum)} />
        <Line
          label={`＝ 今の${credit ? '残高（未払いはマイナス）' : '残高'}`}
          value={formatYen(account.balance)}
          strong
        />
      </View>
      <Text style={styles.hint}>
        アプリの残高は「基準日に確かめた額」に、基準日より後の日付の取引を足し引きしたものです。基準日以前の日付の取引は、確かめた額にもう入っているとみなして残高を動かしません（記録のみ）。
        実際の残高と違うときは、基準日の額が違っているか、下の取引に足りない・多いものがあります。
      </Text>

      <Text style={styles.subTitle}>残高を動かした取引（{b.asOf ? `${formatDate(b.asOf)} より後` : 'すべて'}）</Text>
      {list(b.moved, '残高を動かした取引') ?? <Text style={styles.hint}>ありません。</Text>}

      {b.asOf ? (
        <>
          <Text style={styles.subTitle}>記録のみ（{formatDate(b.asOf)} 以前なので残高を動かしていない取引）</Text>
          {list(b.recordOnly, '記録のみの取引') ?? <Text style={styles.hint}>この 45 日ほどはありません。</Text>}
          {b.recordOnly.length > 0 ? (
            <Text style={styles.hint}>
              この中に、{formatDate(b.asOf)}
              に確かめた残高にまだ入っていなかった入出金（基準日のあとに実際に動いたお金）があると、その分ずれます。そのときは取引の日付を実際に動いた日に直すか、銀行の
              CSV を取り込み直して、CSV の日付の残高に合わせ直してください。
            </Text>
          ) : null}
        </>
      ) : null}
      {hidden > 0 && !showAll ? (
        <Pressable onPress={() => setShowAll(true)} accessibilityRole="button">
          <Text style={styles.more}>ほか {hidden} 件も見る</Text>
        </Pressable>
      ) : null}
    </Card>
  );
}

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.strong]}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.strong]}>{value}</Text>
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
  list: { gap: 2 },
  delta: { fontSize: 12, textAlign: 'right', fontVariant: ['tabular-nums'] },
  more: { fontSize: 13, color: colors.primary, fontWeight: '600' },
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});

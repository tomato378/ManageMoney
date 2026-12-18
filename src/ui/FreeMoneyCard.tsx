import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { freeMoney, isInvestment, reserveProgress } from '@/lib/free';
import { formatDate, today } from '@/lib/date';
import { formatYen } from '@/lib/money';
import type { Reserve } from '@/types';
import { Amount, Card, Empty, ProgressBar, SectionTitle, TextLink } from './components';
import { colors, spacing } from './theme';

/** ホーム：総資産の下に出す「自由に使えるお金」（投資用の口座と取り置きを除いた額）。押すと資産タブへ */
export function FreeMoneyHero() {
  const { accounts, reserves } = useData();
  const f = freeMoney(accounts, reserves);
  const color = f.free < 0 ? colors.danger : colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`自由に使えるお金 ${formatYen(f.free)}`}
      onPress={() => router.push('/accounts')}
    >
      <Card style={styles.hero}>
        <Text style={styles.label}>自由に使えるお金</Text>
        <Amount value={f.free} size={32} color={color} />
        <Text style={styles.caption}>
          総資産から、投資用 {formatYen(f.investment)}・取り置き {formatYen(f.reserved)} を除いた額
        </Text>
      </Card>
    </Pressable>
  );
}

/** 資産タブ：自由に使えるお金の内訳と、投資用の口座・取り置きの一覧 */
export function FreeMoneyCard() {
  const { accounts, reserves } = useData();
  const f = freeMoney(accounts, reserves);
  const investAccounts = accounts.filter(isInvestment);
  const color = f.free < 0 ? colors.danger : colors.text;
  return (
    <>
      <Card style={styles.hero}>
        <Text style={styles.label}>自由に使えるお金</Text>
        <Amount value={f.free} size={28} color={color} />
        <View style={styles.lines}>
          <Line label="総資産" value={f.total} />
          <Line
            label={`− 投資用の口座${investAccounts.length > 0 ? `（${investAccounts.map((a) => a.name).join('・')}）` : ''}`}
            value={f.investment}
          />
          <Line label="− 取り置き" value={f.reserved} />
        </View>
        <Text style={styles.caption}>
          投資用にする口座は、口座の編集で「投資用」にします（証券・暗号資産は最初から投資用）。口座の中の一部だけ投資用・貯金用のお金は、下の「取り置き」に入れます。
        </Text>
      </Card>

      <Card>
        <SectionTitle
          title="取り置き"
          action={
            <TextLink
              title="＋ 追加"
              onPress={() => router.push({ pathname: '/reserve/[id]', params: { id: 'new' } })}
            />
          }
        />
        {reserves.length === 0 ? (
          <Empty message="「NISA 用 30万円」「卒業旅行 目標150万円」など、使わないお金を取り置きましょう" />
        ) : (
          reserves.map((r) => <ReserveRow key={r.id} reserve={r} />)
        )}
      </Card>
    </>
  );
}

function Line({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.line}>
      <Text style={styles.lineLabel} numberOfLines={2}>
        {label}
      </Text>
      <Amount value={value} size={14} />
    </View>
  );
}

function ReserveRow({ reserve }: { reserve: Reserve }) {
  const p = reserveProgress(reserve, today());
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`取り置き ${reserve.name}`}
      onPress={() => router.push({ pathname: '/reserve/[id]', params: { id: reserve.id } })}
      style={styles.reserveRow}
    >
      <View style={styles.reserveHeader}>
        <Text style={styles.reserveName}>{reserve.name}</Text>
        <Amount value={reserve.amount} size={15} />
      </View>
      {p.ratio !== null ? <ProgressBar ratio={p.ratio} color={colors.income} /> : null}
      {reserve.targetAmount ? (
        <Text style={styles.caption}>
          目標 {formatYen(reserve.targetAmount)}
          {reserve.targetDate ? `（${formatDate(reserve.targetDate)}まで）` : ''}
          {p.remaining ? `・あと ${formatYen(p.remaining)}` : '・達成！'}
          {p.perMonth !== null ? `・毎月 ${formatYen(p.perMonth)}` : ''}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hero: { gap: spacing.xs },
  label: { fontSize: 13, color: colors.subText },
  caption: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  lines: { gap: 2, paddingVertical: spacing.xs },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: spacing.md },
  lineLabel: { flex: 1, fontSize: 13, color: colors.subText },
  reserveRow: { gap: 6, paddingVertical: 6 },
  reserveHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  reserveName: { fontSize: 15, fontWeight: '600', color: colors.text },
});

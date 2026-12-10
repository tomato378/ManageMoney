import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { saveTransaction } from '@/data/repo';
import { formatDate } from '@/lib/date';
import { isUnfilled, UNKNOWN_CATEGORY_ID } from '@/lib/defaults';
import { formatYen } from '@/lib/money';
import type { Transaction } from '@/types';
import { Card, Chip, ChipRow, Empty, Input, Screen, TextLink } from '@/ui/components';
import { colors, spacing } from '@/ui/theme';

/**
 * 「あとで記入」の取引の一覧（明細から取り込んで、何に使ったか・何のお金かをまだ書いていないもの）。
 * カテゴリを選ぶとその場で保存して、一覧から外れる。
 */
export default function UnfilledScreen() {
  const { transactions } = useData();
  const list = transactions
    .filter((t) => t.kind !== 'transfer' && isUnfilled(t.categoryId))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  const total = (kind: Transaction['kind']) =>
    list.filter((t) => t.kind === kind).reduce((sum, t) => sum + t.amount, 0);

  return (
    <Screen>
      <Stack.Screen options={{ title: 'あとで記入' }} />
      <Card>
        <Text style={styles.text}>
          明細から取り込んで、何に使ったか・何のお金かをまだ書いていない取引です。メモを書き足して、カテゴリを選ぶと記入済みになります。わからないものは「不明」を選んでください。
        </Text>
        {list.length > 0 ? (
          <Text style={styles.summary}>
            {list.length} 件{total('expense') > 0 ? `・支出 ${formatYen(total('expense'))}` : ''}
            {total('income') > 0 ? `・収入 ${formatYen(total('income'))}` : ''}
          </Text>
        ) : null}
      </Card>
      {list.length === 0 ? <Empty message="あとで記入の取引はありません" /> : null}
      {list.map((tx) => (
        <UnfilledItem key={tx.id} tx={tx} />
      ))}
    </Screen>
  );
}

function UnfilledItem({ tx }: { tx: Transaction }) {
  const { allAccounts, categories } = useData();
  const [memo, setMemo] = useState(tx.memo);
  const account = allAccounts.find((a) => a.id === tx.accountId);
  const choices = categories
    .filter((c) => c.kind === tx.kind && !isUnfilled(c.id))
    // 「不明」は最後に
    .sort((a, b) => Number(a.id === UNKNOWN_CATEGORY_ID) - Number(b.id === UNKNOWN_CATEGORY_ID));

  function choose(categoryId: string) {
    const { id: _id, createdAt: _createdAt, ...input } = tx;
    saveTransaction(tx, { ...input, categoryId, memo: memo.trim() });
  }

  return (
    <Card>
      <View style={styles.head}>
        <Text style={styles.date}>{formatDate(tx.date)}</Text>
        <Text style={styles.account} numberOfLines={1}>
          {account?.name ?? ''}
        </Text>
        <Text style={[styles.amount, { color: tx.kind === 'income' ? colors.income : colors.expense }]}>
          {tx.kind === 'income' ? '＋' : '−'}
          {formatYen(tx.amount)}
        </Text>
      </View>
      <Input
        value={memo}
        onChangeText={setMemo}
        placeholder={tx.kind === 'income' ? '何のお金か（例：飲み会の割り勘）' : '何に使ったか（例：ランチ代を送金）'}
        accessibilityLabel={`${formatDate(tx.date)} ${formatYen(tx.amount)} のメモ`}
      />
      <ChipRow>
        {choices.map((c) => (
          <Chip key={c.id} label={c.name} icon={c.icon} color={c.color} selected={false} onPress={() => choose(c.id)} />
        ))}
      </ChipRow>
      <View style={styles.actions}>
        <TextLink
          title="詳しく編集"
          onPress={() => router.push({ pathname: '/transaction/[id]', params: { id: tx.id } })}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 13, color: colors.subText, lineHeight: 20 },
  summary: { fontSize: 14, fontWeight: '700', color: colors.text },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  date: { fontSize: 13, color: colors.subText },
  account: { flex: 1, minWidth: 0, fontSize: 13, color: colors.subText },
  amount: { fontSize: 16, fontWeight: '700' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
});

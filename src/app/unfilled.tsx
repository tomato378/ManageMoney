import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { saveTransaction } from '@/data/repo';
import {
  advanceGroups,
  advanceTitle,
  allocateReimbursement,
  openAdvances,
  peopleLabel,
  personFromMemo,
  reimbursableExpenses,
} from '@/lib/advance';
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
          明細から取り込んで、何に使ったか・何のお金かをまだ書いていない取引です。メモを書き足して、カテゴリを選ぶと記入済みになります。立て替えた分を返してもらったお金は「立替の回収」から、どの支出の分かを選べます。わからないものは「不明」を選んでください。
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
  const { allAccounts, categories, transactions } = useData();
  const [memo, setMemo] = useState(tx.memo);
  // 収入：立て替えた分を返してもらったお金なら、その立替（または立替にしていない支出）につなぐ
  const [reimbursing, setReimbursing] = useState(false);
  const [person, setPerson] = useState(personFromMemo(tx.memo) ?? '');
  const advances = tx.kind === 'income' ? openAdvances(transactions) : [];
  // 同じ内容の立替（大学朝食など）を、まとめて返してもらったとき
  const groups = tx.kind === 'income' ? advanceGroups(transactions, tx.date) : [];
  const expenses = tx.kind === 'income' ? reimbursableExpenses(transactions, tx.date) : [];
  const categoryName = (t: Transaction) => categories.find((c) => c.id === t.categoryId)?.name;
  const account = allAccounts.find((a) => a.id === tx.accountId);
  const choices = categories
    .filter((c) => c.kind === tx.kind && !isUnfilled(c.id))
    // 「不明」は最後に
    .sort((a, b) => Number(a.id === UNKNOWN_CATEGORY_ID) - Number(b.id === UNKNOWN_CATEGORY_ID));

  function choose(categoryId: string) {
    const { id: _id, createdAt: _createdAt, ...input } = tx;
    saveTransaction(tx, { ...input, categoryId, memo: memo.trim() });
  }

  function reimburse(advance: Transaction) {
    const { id: _id, createdAt: _createdAt, ...input } = tx;
    const who = person.trim() || null;
    saveTransaction(tx, {
      ...input,
      categoryId: null,
      memo: memo.trim() || `立替の回収：${advance.memo || '立替'}${who ? `（${who}）` : ''}`,
      reimbursement: { advanceId: advance.id, person: who },
    });
  }

  function reimburseGroup(memoOfGroup: string, list: Transaction[]) {
    const { id: _id, createdAt: _createdAt, ...input } = tx;
    const who = person.trim() || null;
    const split = allocateReimbursement(list, tx.amount, transactions);
    if (split.length === 0) return;
    saveTransaction(tx, {
      ...input,
      categoryId: null,
      memo: memo.trim() || `立替の回収：${memoOfGroup} ${split.length} 件${who ? `（${who}）` : ''}`,
      reimbursement: { advanceId: split[0].advanceId, person: who, split },
    });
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
        {tx.kind === 'income' ? (
          <Chip label="立替の回収" icon="people" selected={reimbursing} onPress={() => setReimbursing(!reimbursing)} />
        ) : null}
      </ChipRow>
      {reimbursing ? (
        <View style={styles.reimburse}>
          <Text style={styles.hint}>
            どの支出を立て替えた分ですか？選ぶと回収としてつなぎます（家計簿の収入には入れません。立替にしていない支出は立替になります）。
          </Text>
          <Input
            value={person}
            onChangeText={setPerson}
            placeholder="誰から（任意）"
            accessibilityLabel={`${formatDate(tx.date)} ${formatYen(tx.amount)} を誰から回収したか`}
          />
          {groups.length > 0 ? <Text style={styles.label}>まとめて回収（古い順に、受け取った額まで）</Text> : null}
          <ChipRow>
            {groups.map((g) => (
              <Chip
                key={g.memo}
                label={`${g.memo} ${g.advances.length} 件 ${formatYen(g.advances.reduce((sum, t) => sum + t.amount, 0))}（${advanceTitle(g.advances[0]).split(' ')[0]}〜${advanceTitle(g.advances[g.advances.length - 1]).split(' ')[0]}）をまとめて回収`}
                selected={false}
                onPress={() => reimburseGroup(g.memo, g.advances)}
              />
            ))}
          </ChipRow>
          {advances.length > 0 ? <Text style={styles.label}>回収待ちの立替</Text> : null}
          <ChipRow>
            {advances.map((t) => (
              <Chip
                key={t.id}
                label={`${advanceTitle(t, categoryName(t))} ${formatYen(t.amount)}${peopleLabel(t) ? `（${peopleLabel(t)}）` : ''}`}
                selected={false}
                onPress={() => reimburse(t)}
              />
            ))}
          </ChipRow>
          <Text style={styles.label}>立替にしていない支出（この日までの 60 日間）</Text>
          {expenses.length === 0 ? <Text style={styles.hint}>選べる支出がありません。</Text> : null}
          <ChipRow>
            {expenses.map((t) => (
              <Chip
                key={t.id}
                label={`${advanceTitle(t, categoryName(t))} ${formatYen(t.amount)}`}
                selected={false}
                onPress={() => reimburse(t)}
              />
            ))}
          </ChipRow>
        </View>
      ) : null}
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
  reimburse: { gap: spacing.sm },
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  label: { fontSize: 12, fontWeight: '600', color: colors.text },
});

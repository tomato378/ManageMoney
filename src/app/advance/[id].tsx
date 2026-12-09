import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { recordReimbursement, reopenAdvance, settleAdvance } from '@/data/repo';
import { advanceSummary, reimbursementsOf } from '@/lib/advance';
import { addDays, formatDate } from '@/lib/date';
import { formatYen, parseAmount } from '@/lib/money';
import type { Transaction } from '@/types';
import { Button, Card, Chip, ChipRow, Empty, Field, Input, Screen, SectionTitle, TextLink } from '@/ui/components';
import { DateInput } from '@/ui/DateInput';
import { notify } from '@/ui/dialog';
import { TransactionRow } from '@/ui/rows';
import { colors, spacing } from '@/ui/theme';

/**
 * 立替の回収と精算。回収は「入金先の口座」への収入として記録し（家計簿の収入には入らない）、
 * 精算すると「立替額 − 回収額」を自分の出費として、選んだカテゴリで立て替えた日に計上する。
 */
export default function AdvanceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { transactions } = useData();
  const tx = transactions.find((t) => t.id === id && t.advance);

  return (
    <Screen>
      <Stack.Screen options={{ title: '立替の回収・精算' }} />
      {tx ? <AdvanceDetail tx={tx} /> : <Empty message="この立替は見つかりませんでした" />}
    </Screen>
  );
}

function AdvanceDetail({ tx }: { tx: Transaction }) {
  const { transactions, categories, accounts, entryDefaults, today } = useData();
  const summary = advanceSummary(tx, transactions);
  const records = reimbursementsOf(transactions, tx.id);
  const expenseCategories = categories.filter((c) => c.kind === 'expense');
  const advance = tx.advance!;
  const settled = advance.settled;

  // 回収の入力（相手を選ぶと開く。null は相手を指定しない回収）
  const [person, setPerson] = useState<string | null | undefined>(undefined);
  const [amountText, setAmountText] = useState('');
  const receivable = accounts.filter((a) => a.type !== 'credit');
  const defaultAccountId =
    receivable.find((a) => a.id === entryDefaults.accountId)?.id ??
    receivable.find((a) => a.type === 'bank')?.id ??
    receivable[0]?.id ??
    null;
  const [accountId, setAccountId] = useState<string | null>(defaultAccountId);
  const [date, setDate] = useState(today);
  const [categoryId, setCategoryId] = useState(tx.categoryId);
  const category = categories.find((c) => c.id === (settled ? tx.categoryId : categoryId));

  function startRecord(name: string | null) {
    const remaining = summary.people.find((p) => p.name === name)?.remaining;
    setPerson(name);
    setAmountText(remaining ? String(remaining) : '');
    setDate(today);
  }

  function record() {
    const amount = parseAmount(amountText);
    if (!amount) {
      notify('回収した金額を入力してください');
      return;
    }
    recordReimbursement(tx.id, { amount, accountId, date, person: person ?? null });
    setPerson(undefined);
  }

  return (
    <>
      <Card>
        <Text style={styles.title}>
          {tx.memo || '立替'}（{formatDate(tx.date)}）
        </Text>
        <View style={styles.summaryRow}>
          <Summary label="立て替えた額" value={tx.amount} />
          <Summary label="回収済み" value={summary.reimbursed} color={colors.income} />
          <Summary
            label={settled ? '自分の分' : '自分の分（今の時点）'}
            value={settled ? (advance.ownAmount ?? 0) : summary.ownAmount}
          />
        </View>
        <Text style={styles.hint}>
          {settled
            ? `精算済み：自分の分 ${formatYen(advance.ownAmount ?? 0)} を「${category?.name ?? '未分類'}」の支出にしています（${formatDate(tx.date)}）。`
            : '精算するまでは、家計簿の支出に立て替えた全額が入っています。'}
        </Text>
        <TextLink
          title="立替の内容を編集"
          onPress={() => router.push({ pathname: '/transaction/[id]', params: { id: tx.id } })}
        />
      </Card>

      <Card>
        <SectionTitle title="相手ごとの回収" />
        {summary.people.map((p) => (
          <View key={p.name} style={styles.person}>
            <View style={styles.personText}>
              <Text style={styles.personName}>{p.name}</Text>
              <Text style={styles.hint}>
                回収済み {formatYen(p.received)}
                {p.expected !== null ? ` / 予定 ${formatYen(p.expected)}` : ''}
                {p.remaining ? `（残り ${formatYen(p.remaining)}）` : p.expected !== null ? '（回収済み）' : ''}
              </Text>
            </View>
            <TextLink title="回収を記録" onPress={() => startRecord(p.name)} />
          </View>
        ))}
        {summary.unassigned > 0 ? (
          <Text style={styles.hint}>相手を指定しない回収：{formatYen(summary.unassigned)}</Text>
        ) : null}
        <TextLink title="相手を指定せずに回収を記録" onPress={() => startRecord(null)} />
      </Card>

      {person !== undefined ? (
        <Card>
          <SectionTitle title={person ? `${person}からの回収` : '回収を記録'} />
          <Field label="回収した金額">
            <Input
              value={amountText}
              onChangeText={setAmountText}
              keyboardType="number-pad"
              placeholder="0"
              accessibilityLabel="回収した金額"
              autoFocus
            />
          </Field>
          <Field label="入金先の口座">
            <ChipRow>
              {receivable.map((a) => (
                <Chip key={a.id} label={a.name} selected={a.id === accountId} onPress={() => setAccountId(a.id)} />
              ))}
            </ChipRow>
          </Field>
          <Field label={`日付：${formatDate(date)}`}>
            <ChipRow>
              <Chip label="今日" selected={date === today} onPress={() => setDate(today)} />
              <Chip label="昨日" selected={date === addDays(today, -1)} onPress={() => setDate(addDays(today, -1))} />
              <DateInput value={date} onChange={setDate} label="回収した日" />
            </ChipRow>
          </Field>
          <Button title="回収を記録する" onPress={record} />
          <Button title="やめる" variant="secondary" onPress={() => setPerson(undefined)} />
        </Card>
      ) : null}

      <Card>
        <SectionTitle title="回収の記録" />
        {records.length === 0 ? <Empty message="まだ回収していません" /> : null}
        {records.map((r) => (
          <TransactionRow key={r.id} tx={r} categories={categories} accounts={accounts} showDate />
        ))}
      </Card>

      <Card>
        <SectionTitle title="精算" />
        {settled ? (
          <>
            <Text style={styles.hint}>回収の記録を直したり消したりすると、自分の分も計算し直します。</Text>
            <Button title="精算を取り消す" variant="secondary" onPress={() => reopenAdvance(tx.id)} />
          </>
        ) : (
          <>
            <Text style={styles.hint}>
              回収が終わったら精算します。立て替えた額 {formatYen(tx.amount)} − 回収 {formatYen(summary.reimbursed)} ＝
              自分の分 {formatYen(summary.ownAmount)} を、選んだカテゴリの支出として {formatDate(tx.date)}{' '}
              に計上します。
            </Text>
            <Field label="自分の分のカテゴリ">
              <ChipRow>
                {expenseCategories.map((c) => (
                  <Chip
                    key={c.id}
                    label={c.name}
                    icon={c.icon}
                    color={c.color}
                    selected={c.id === categoryId}
                    onPress={() => setCategoryId(c.id)}
                  />
                ))}
              </ChipRow>
            </Field>
            <Button
              title={`精算する（自分の分 ${formatYen(summary.ownAmount)} を${category?.name ?? '未分類'}に）`}
              onPress={() => settleAdvance(tx.id, categoryId)}
            />
          </>
        )}
      </Card>
    </>
  );
}

function Summary({ label, value, color = colors.text }: { label: string; value: number; color?: string }) {
  return (
    <View style={styles.summaryItem}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={[styles.summaryValue, { color }]}>{formatYen(value)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  summaryRow: { flexDirection: 'row', gap: spacing.sm },
  summaryItem: { flex: 1, gap: 2 },
  summaryLabel: { fontSize: 12, color: colors.subText },
  summaryValue: { fontSize: 17, fontWeight: '700' },
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  person: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  personText: { flex: 1, gap: 2 },
  personName: { fontSize: 15, fontWeight: '600', color: colors.text },
});

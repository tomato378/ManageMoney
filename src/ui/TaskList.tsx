import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { confirmBalance, dismissTask } from '@/data/repo';
import { UNKNOWN_CATEGORY_ID } from '@/lib/defaults';
import { formatYen, parseAmount } from '@/lib/money';
import { buildTasks, type Task } from '@/lib/tasks';
import type { Account, Category } from '@/types';
import { Card, Chip, ChipRow, Input, SectionTitle, TextLink } from './components';
import { notify } from './dialog';
import { colors, spacing } from './theme';

/** 記録との差（「記録より ¥1,200 少ない」「記録より未払いが ¥1,200 多い」） */
function diffText(account: Account, diff: number): string {
  if (account.type === 'credit') {
    return `記録より未払いが ${formatYen(Math.abs(diff))} ${diff < 0 ? '多い' : '少ない'}`;
  }
  return `記録より ${formatYen(Math.abs(diff))} ${diff > 0 ? '多い' : '少ない'}`;
}

/** 残高を直した結果のひとこと（「記録より ¥1,200 少ないので直しました（不明の支出として記録）」） */
function describeDiff(account: Account, balance: number, recorded: Category | null): string {
  const diff = balance - account.balance;
  if (diff === 0) return `${account.name}：記録どおりでした`;
  const what = diff < 0 ? '支出' : '収入';
  return `${account.name}：${diffText(account, diff)}ので直しました${recorded ? `（${recorded.name}の${what}として記録）` : ''}`;
}

type RecordChoice = { categoryId: string | null } | null;

/**
 * ホームの「やること」：登録の警告と、口座の残高の確認。
 * 残高は入力した値に書き換えるだけで、取引は作らない。
 */
export function TaskList() {
  const { allAccounts, allPaymentMethods, settings, transactions, categories, today } = useData();
  const tasks = buildTasks(
    { accounts: allAccounts, paymentMethods: allPaymentMethods, settings, transactions, categories },
    today,
  );
  const [results, setResults] = useState<string[]>([]);
  if (tasks.length === 0 && results.length === 0) return null;

  function confirm(account: Account, balance: number, record: RecordChoice) {
    const recorded = record ? (categories.find((c) => c.id === record.categoryId) ?? null) : null;
    setResults((prev) => [...prev, describeDiff(account, balance, recorded)]);
    confirmBalance(account.id, balance, today, { time: Date.now(), record });
  }

  return (
    <Card style={styles.card}>
      <SectionTitle
        title={tasks.length > 0 ? `やること ${tasks.length} 件` : 'やること'}
        action={results.length > 0 ? <TextLink title="閉じる" onPress={() => setResults([])} /> : undefined}
      />
      {tasks.map((task) =>
        task.kind === 'balance' ? (
          <BalanceTask
            key={task.id}
            task={task}
            account={allAccounts.find((a) => a.id === task.accountId)!}
            categories={categories}
            onConfirm={confirm}
          />
        ) : task.kind === 'advance' ? (
          <AdvanceTask key={task.id} task={task} />
        ) : task.kind === 'fill' ? (
          <FillTask key={task.id} task={task} />
        ) : (
          <SetupTask key={task.id} task={task} />
        ),
      )}
      {results.map((r, i) => (
        <Text key={i} style={styles.result}>
          ✓ {r}
        </Text>
      ))}
    </Card>
  );
}

function BalanceTask({
  task,
  account,
  categories,
  onConfirm,
}: {
  task: Task;
  account: Account;
  categories: Category[];
  onConfirm: (account: Account, balance: number, record: RecordChoice) => void;
}) {
  const [text, setText] = useState('');
  // 記録と違ったとき：入力した残高と、差額を何として記録するか
  const [pending, setPending] = useState<number | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const credit = account.type === 'credit';

  function update() {
    // カードは未払い額を正の数で入力してもらい、マイナスで保存する
    const value = credit ? parseAmount(text) : parseAmount(text, { allowNegative: true });
    if (value === null && !(credit && text.trim() === '0')) {
      notify(
        credit ? '未払い額を入力してください' : '残高を入力してください',
        '合っていれば「合っている」を押してください。',
      );
      return;
    }
    const balance = credit ? -(value ?? 0) : (value ?? 0);
    if (balance === account.balance) {
      onConfirm(account, balance, null);
      return;
    }
    const diff = balance - account.balance;
    setCategoryId(diff < 0 ? UNKNOWN_CATEGORY_ID : (categories.find((c) => c.kind === 'income')?.id ?? null));
    setPending(balance);
  }

  if (pending !== null) {
    const diff = pending - account.balance;
    const kind = diff < 0 ? 'expense' : 'income';
    const choices = categories.filter((c) => c.kind === kind);
    return (
      <View style={styles.task}>
        <Text style={styles.title}>
          💰 {account.name}：{diffText(account, diff)}です
        </Text>
        <Text style={styles.detail}>
          {kind === 'expense'
            ? `記録していない支出が ${formatYen(Math.abs(diff))} あるようです。何に使ったかわからなければ「不明」のまま記録できます（レポートに「不明」として出ます）。`
            : `記録していない入金が ${formatYen(Math.abs(diff))} あるようです。収入として記録できます。`}
        </Text>
        <ChipRow>
          {choices.map((c) => (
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
        <View style={styles.actions}>
          <TextLink title="戻る" onPress={() => setPending(null)} />
          <TextLink title="残高だけ直す" onPress={() => onConfirm(account, pending, null)} />
          <TextLink
            title={kind === 'expense' ? '支出として記録' : '収入として記録'}
            onPress={() => onConfirm(account, pending, { categoryId })}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.task}>
      <Text style={styles.title}>💰 {task.title}</Text>
      <Text style={styles.detail}>
        {task.detail}。記録では {credit ? `未払い ${formatYen(-account.balance)}` : formatYen(account.balance)} です。
      </Text>
      <Input
        value={text}
        onChangeText={setText}
        keyboardType="numbers-and-punctuation"
        placeholder={credit ? '今の未払い額' : '今の残高'}
        accessibilityLabel={`${account.name}の${credit ? '未払い額' : '残高'}`}
      />
      <View style={styles.actions}>
        <TextLink title="合っている" onPress={() => onConfirm(account, account.balance, null)} />
        <TextLink title="更新" onPress={update} />
      </View>
    </View>
  );
}

function AdvanceTask({ task }: { task: Task }) {
  return (
    <View style={styles.task}>
      <Text style={styles.title}>🤝 {task.title}</Text>
      <Text style={styles.detail}>{task.detail}</Text>
      <View style={styles.actions}>
        <TextLink title="回収・精算" onPress={() => router.push(task.href as Href)} />
      </View>
    </View>
  );
}

function FillTask({ task }: { task: Task }) {
  return (
    <View style={styles.task}>
      <Text style={styles.title}>✏️ {task.title}</Text>
      <Text style={styles.detail}>{task.detail}</Text>
      <View style={styles.actions}>
        <TextLink title="記入する" onPress={() => router.push(task.href as Href)} />
      </View>
    </View>
  );
}

function SetupTask({ task }: { task: Task }) {
  return (
    <View style={styles.task}>
      <Text style={styles.title}>⚠️ {task.title}</Text>
      <Text style={styles.detail}>{task.detail}</Text>
      <View style={styles.actions}>
        {task.dismissible ? <TextLink title="不要" onPress={() => dismissTask(task.id)} /> : null}
        <TextLink title="登録する" onPress={() => router.push(task.href as Href)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderColor: '#F59E0B', borderWidth: 1 },
  task: {
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  title: { fontSize: 14, fontWeight: '700', color: colors.text },
  detail: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.lg },
  result: { fontSize: 13, color: colors.income, fontWeight: '600' },
});

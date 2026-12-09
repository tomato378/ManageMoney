import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { confirmBalance, dismissTask } from '@/data/repo';
import { formatYen, parseAmount } from '@/lib/money';
import { buildTasks, type Task } from '@/lib/tasks';
import type { Account } from '@/types';
import { Card, Input, SectionTitle, TextLink } from './components';
import { notify } from './dialog';
import { colors, spacing } from './theme';

/** 残高を直した結果のひとこと（「記録より ¥1,200 少なかったので直しました」） */
function describeDiff(account: Account, balance: number): string {
  const diff = balance - account.balance;
  if (diff === 0) return `${account.name}：記録どおりでした`;
  if (account.type === 'credit') {
    return `${account.name}：記録より未払いが ${formatYen(Math.abs(diff))} ${diff < 0 ? '多かった' : '少なかった'}ので直しました`;
  }
  return `${account.name}：記録より ${formatYen(Math.abs(diff))} ${diff > 0 ? '多かった' : '少なかった'}ので直しました`;
}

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

  function confirm(account: Account, balance: number) {
    setResults((prev) => [...prev, describeDiff(account, balance)]);
    confirmBalance(account.id, balance, today);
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
            onConfirm={confirm}
          />
        ) : task.kind === 'advance' ? (
          <AdvanceTask key={task.id} task={task} />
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
  onConfirm,
}: {
  task: Task;
  account: Account;
  onConfirm: (account: Account, balance: number) => void;
}) {
  const [text, setText] = useState('');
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
    onConfirm(account, credit ? -(value ?? 0) : (value ?? 0));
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
        <TextLink title="合っている" onPress={() => onConfirm(account, account.balance)} />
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

import { router, Stack, useLocalSearchParams } from 'expo-router';

import { useData } from '@/data/DataProvider';
import type { TransactionKind } from '@/types';
import { Screen } from '@/ui/components';
import { emptyTransaction, TransactionForm } from '@/ui/TransactionForm';

/**
 * ホームのクイック入力ボタンから開く入力画面。
 * /quick-add?kind=expense&categoryId=food
 * /quick-add?kind=expense&voice=1（「🎤 音声入力」：開いたらすぐ聞き始める）
 * /quick-add?kind=transfer（「⇄ 資金移動」：銀行 → 財布など、口座どうしの移動）
 */
export default function QuickAddScreen() {
  const params = useLocalSearchParams<{ kind?: string; categoryId?: string; voice?: string }>();
  const { entryDefaults, categories, accounts } = useData();
  const kind: TransactionKind =
    params.kind === 'income' ? 'income' : params.kind === 'transfer' ? 'transfer' : 'expense';
  const category = categories.find((c) => c.id === params.categoryId);
  const initial = { ...emptyTransaction(kind, entryDefaults), categoryId: params.categoryId ?? null };
  if (kind === 'transfer') {
    // よくある「銀行 → 財布」（ATM で引き出し）を最初から選んでおく
    const from = accounts.find((a) => a.type === 'bank') ?? null;
    const to = accounts.find((a) => a.type === 'cash' && a.id !== from?.id) ?? null;
    initial.accountId = from?.id ?? null;
    initial.toAccountId = to?.id ?? null;
  }
  const voice = params.voice === '1';

  function done() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  const title = voice
    ? '話して入力'
    : category
      ? `${category.name}を入力`
      : kind === 'income'
        ? '収入を入力'
        : kind === 'transfer'
          ? '資金移動'
          : '支出を入力';

  return (
    <Screen>
      <Stack.Screen options={{ title }} />
      {/* 話すつもりで開いたときは、金額欄にカーソルを置かない（キーボードが出てしまうため） */}
      <TransactionForm before={null} initial={initial} onDone={done} autoStartVoice={voice} autoFocusAmount={!voice} />
    </Screen>
  );
}

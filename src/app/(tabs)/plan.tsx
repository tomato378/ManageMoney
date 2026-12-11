import { router } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';

import { useData } from '@/data/DataProvider';
import { budgetStatuses, goalProgress } from '@/lib/calc';
import { formatMonth, today } from '@/lib/date';
import { formatYen } from '@/lib/money';
import { monthlyCost, suggestSubscriptions } from '@/lib/subscription';
import { Card, Chip, ChipRow, Empty, Screen, SectionTitle, TextLink } from '@/ui/components';
import { BudgetRow, GoalRow, SubscriptionRow } from '@/ui/rows';
import { colors } from '@/ui/theme';

export default function PlanScreen() {
  const { accounts, categories, budgets, goals, thisMonth, thisMonthTransactions, subscriptions, transactions } =
    useData();
  const day = today();
  const active = subscriptions.filter((s) => s.active);
  const monthlyTotal = active.reduce((sum, s) => sum + monthlyCost(s), 0);
  // 今までの記録から、定期の支払いらしいもの
  const suggestions = suggestSubscriptions(transactions, subscriptions, day);
  // 全体予算を先頭に、あとはカテゴリの並び順
  const order = (categoryId: string | null) =>
    categoryId === null ? -1 : categories.findIndex((c) => c.id === categoryId);
  const statuses = budgetStatuses(budgets, thisMonthTransactions).sort(
    (a, b) => order(a.budget.categoryId) - order(b.budget.categoryId),
  );

  return (
    <Screen>
      <Card>
        <SectionTitle
          title={`${formatMonth(thisMonth)}の予算`}
          action={
            <TextLink
              title="＋ 追加"
              onPress={() => router.push({ pathname: '/budget/[id]', params: { id: 'new' } })}
            />
          }
        />
        {statuses.length === 0 ? <Empty message="月の予算を決めると、使いすぎに気づけます" /> : null}
        {statuses.map((s) => (
          <Pressable
            key={s.budget.id}
            onPress={() => router.push({ pathname: '/budget/[id]', params: { id: s.budget.id } })}
          >
            <BudgetRow status={s} category={categories.find((c) => c.id === s.budget.categoryId)} />
          </Pressable>
        ))}
      </Card>

      <Card>
        <SectionTitle
          title="定期の支払い（サブスク）"
          action={
            <TextLink
              title="＋ 追加"
              onPress={() => router.push({ pathname: '/subscription/[id]', params: { id: 'new' } })}
            />
          }
        />
        {subscriptions.length === 0 ? (
          <Empty message="サブスクや会費を登録すると、毎月の支払日に自動で記録します" />
        ) : (
          <Text style={styles.total}>
            月あたり {formatYen(monthlyTotal)}・年 {formatYen(monthlyTotal * 12)}
          </Text>
        )}
        {subscriptions.map((s) => (
          <SubscriptionRow key={s.id} sub={s} today={day} />
        ))}
        {suggestions.length > 0 ? (
          <>
            <Text style={styles.hint}>毎月の支払いでは？（今までの記録で、同じ内容・同じ金額が毎月あるもの）</Text>
            <ChipRow>
              {suggestions.map((s) => (
                <Chip
                  key={`${s.name}|${s.amount}`}
                  label={`${s.name} ${formatYen(s.amount)}（毎月 ${s.day} 日ごろ）を登録`}
                  selected={false}
                  onPress={() =>
                    router.push({
                      pathname: '/subscription/[id]',
                      params: { id: 'new', fromTx: s.transactions[0].id },
                    })
                  }
                />
              ))}
            </ChipRow>
          </>
        ) : null}
      </Card>

      <Card>
        <SectionTitle
          title="目標"
          action={
            <TextLink title="＋ 追加" onPress={() => router.push({ pathname: '/goal/[id]', params: { id: 'new' } })} />
          }
        />
        {goals.length === 0 ? <Empty message="「旅行資金 30万円」などの目標を立てましょう" /> : null}
        {goals.map((g) => (
          <Pressable key={g.id} onPress={() => router.push({ pathname: '/goal/[id]', params: { id: g.id } })}>
            <GoalRow goal={g} progress={goalProgress(g, accounts, today())} />
          </Pressable>
        ))}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  total: { fontSize: 14, fontWeight: '700', color: colors.text },
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import { useData } from '@/data/DataProvider';
import { deleteSubscription, saveSubscription, subscribeFromTransaction } from '@/data/repo';
import { withSubscriptionStart } from '@/data/state';
import { runSubscriptions } from '@/data/subscriptions';
import { addDays } from '@/lib/date';
import { PAYMENT_METHOD_KINDS } from '@/lib/defaults';
import { formatYen, parseAmount } from '@/lib/money';
import { guessCategoryId } from '@/lib/receipt';
import { cycleLabel, dueDateInMonth, lastDueDateOnOrBefore, monthlyCost, nextDueDate } from '@/lib/subscription';
import type { Subscription } from '@/types';
import { Button, Card, Chip, ChipRow, Field, Input, Screen, Segmented, SectionTitle, TextLink } from '@/ui/components';
import { confirmAsync, notify } from '@/ui/dialog';
import { TransactionRow } from '@/ui/rows';
import { colors } from '@/ui/theme';

const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/**
 * 定期の支払い（サブスク）の追加・編集。支払日を過ぎてアプリを開くと、支出として自動で記録する。
 * fromTx を渡すと、その支出から登録する（その支出を最初の記録にする）。
 */
export default function SubscriptionEditScreen() {
  const { id, fromTx } = useLocalSearchParams<{ id: string; fromTx?: string }>();
  const { subscriptions, transactions, categories, accounts, paymentMethods, entryDefaults, today } = useData();
  const existing = subscriptions.find((s) => s.id === id) ?? null;
  const source = existing
    ? null
    : (transactions.find((t) => t.id === fromTx && t.kind === 'expense' && !t.recurring) ?? null);
  const expenseCategories = categories.filter((c) => c.kind === 'expense');

  const [name, setName] = useState(existing?.name ?? source?.memo ?? '');
  const [amountText, setAmountText] = useState(String(existing?.amount ?? source?.amount ?? ''));
  const [cycle, setCycle] = useState<Subscription['cycle']>(existing?.cycle ?? 'monthly');
  const [dayText, setDayText] = useState(String(existing?.day ?? (source ? Number(source.date.slice(8, 10)) : '')));
  const [month, setMonth] = useState<number>(
    existing?.month ?? (source ? Number(source.date.slice(5, 7)) : Number(today.slice(5, 7))),
  );
  // 新しく登録するときは、選ぶまで名前から推測する（Netflix → 娯楽など。わからなければ「その他」）
  const [chosenCategoryId, setCategoryId] = useState<string | null>(existing?.categoryId ?? source?.categoryId ?? null);
  const categoryId =
    chosenCategoryId ??
    guessCategoryId(name, categories) ??
    expenseCategories.find((c) => c.id === 'other-expense')?.id ??
    expenseCategories[0]?.id ??
    null;
  const initialMethod = existing
    ? existing.paymentMethodId
    : source
      ? (source.paymentMethodId ?? null)
      : entryDefaults.paymentMethodId;
  const initialAccount = existing ? existing.accountId : source ? source.accountId : entryDefaults.accountId;
  const [paymentMethodId, setPaymentMethodId] = useState<string | null>(initialMethod);
  const [accountId, setAccountId] = useState<string | null>(initialAccount);
  // 支払い方法が無い・口座だけ指定したもの（明細から取り込んだ記録など）は口座で選ぶ
  const [chooseByAccount, setChooseByAccount] = useState(
    paymentMethods.length === 0 || (!initialMethod && !!initialAccount),
  );
  const [includeLatest, setIncludeLatest] = useState(false);

  const dayNumber = Number(dayText);
  const dayValid = Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 31;
  const rule = { cycle, day: dayValid ? dayNumber : 1, month: cycle === 'yearly' ? month : null };
  // 新しく登録するとき：今日までの最後の支払日（1 か月以内なら、その分も記録するか選べる）
  const latest = dayValid ? lastDueDateOnOrBefore(rule, today) : null;
  const canIncludeLatest = !existing && !source && !!latest && latest >= addDays(today, -31) && latest <= today;
  const settledThrough = existing
    ? existing.settledThrough
    : source
      ? // subscribeFromTransaction と同じ：その支出の月の支払日・今日までの最後の支払日の新しい方まで記録済み
        [dueDateInMonth(rule, source.date.slice(0, 7)) ?? source.date, source.date, withSubscriptionStart(rule, today)]
          .sort()
          .pop()!
      : withSubscriptionStart(rule, today, canIncludeLatest && includeLatest);
  const next = dayValid ? nextDueDate({ ...rule, settledThrough }, today) : null;
  const records = existing
    ? transactions
        .filter((t) => t.recurring?.subscriptionId === existing.id)
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)
        .slice(0, 6)
    : [];
  const methodAccount = paymentMethods.find((m) => m.id === paymentMethodId)?.accountId ?? null;

  function save() {
    const amount = parseAmount(amountText);
    if (!name.trim() || !amount) {
      notify('名前と金額を入力してください');
      return;
    }
    if (!dayValid) {
      notify('支払日を 1〜31 で入力してください', '31 にすると毎月の月末になります。');
      return;
    }
    const fields = {
      name: name.trim(),
      amount,
      categoryId,
      paymentMethodId: chooseByAccount ? null : paymentMethodId,
      accountId: chooseByAccount ? accountId : methodAccount,
      ...rule,
    };
    if (existing) {
      saveSubscription({ ...existing, ...fields });
    } else if (source) {
      subscribeFromTransaction(source.id, { ...fields, active: true, sortOrder: subscriptions.length }, today);
    } else {
      saveSubscription({ ...fields, settledThrough, active: true, sortOrder: subscriptions.length });
    }
    // 「この分も記録する」を選んだときは、すぐに記録する
    runSubscriptions();
    if (router.canGoBack()) router.back();
    else router.replace('/plan');
  }

  function toggleActive() {
    if (!existing) return;
    // 再開するときは、止めていた間の分はさかのぼって作らない
    saveSubscription(
      existing.active
        ? { ...existing, active: false }
        : { ...existing, active: true, settledThrough: withSubscriptionStart(existing, today) },
    );
    router.back();
  }

  async function remove() {
    if (
      !existing ||
      !(await confirmAsync(`「${existing.name}」を削除しますか？`, 'これまでに記録した支出は消えずに残ります。'))
    ) {
      return;
    }
    deleteSubscription(existing.id);
    router.back();
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: existing ? '定期の支払いを編集' : '定期の支払いを追加' }} />
      <Text style={styles.hint}>
        サブスク・会費・家賃など決まった日に払うものを登録すると、支払日にアプリを開いたとき支出として自動で記録します（しばらく開かなかったら、その間の分もまとめて記録します）。
      </Text>
      {source ? (
        <Text style={styles.hint}>
          {short(source.date)} の「{source.memo || '支出'}」{formatYen(source.amount)}
          を最初の記録にして、次の支払日から自動で記録します。
        </Text>
      ) : null}
      <Field label="名前">
        <Input
          value={name}
          onChangeText={setName}
          placeholder="例：Netflix、ジム、家賃"
          accessibilityLabel="定期の支払いの名前"
          autoFocus={!existing && !source}
        />
      </Field>
      <Field label="金額（円）">
        <Input
          value={amountText}
          onChangeText={setAmountText}
          keyboardType="number-pad"
          placeholder="例：1490"
          accessibilityLabel="定期の支払いの金額"
        />
        {existing ? (
          <Text style={styles.hint}>
            金額を変えると、これから記録する分から変わります（記録済みの分は変わりません）。
          </Text>
        ) : null}
      </Field>
      <Field label="支払いの間隔">
        <Segmented
          options={[
            { value: 'monthly', label: '毎月' },
            { value: 'yearly', label: '毎年' },
          ]}
          value={cycle}
          onChange={setCycle}
        />
        {cycle === 'yearly' ? (
          <ChipRow>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <Chip key={m} label={`${m}月`} selected={m === month} onPress={() => setMonth(m)} />
            ))}
          </ChipRow>
        ) : null}
      </Field>
      <Field label="支払日（日）">
        <Input
          value={dayText}
          onChangeText={setDayText}
          keyboardType="number-pad"
          placeholder="例：15（31 で月末）"
          accessibilityLabel="支払日"
        />
        {dayValid ? (
          <Text style={styles.hint}>
            {cycleLabel(rule)}
            {canIncludeLatest && includeLatest ? `・${short(latest!)} の分は登録するとすぐ記録します` : ''}
            {next ? `・次は ${short(next)} に記録します` : ''}
          </Text>
        ) : null}
      </Field>
      {canIncludeLatest ? (
        <ChipRow>
          <Chip
            label={`${short(latest!)} の分も記録する`}
            selected={includeLatest}
            onPress={() => setIncludeLatest(!includeLatest)}
          />
        </ChipRow>
      ) : null}
      <Field label="カテゴリ">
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
      {!chooseByAccount ? (
        <Field label="支払い方法">
          <ChipRow>
            <Chip label="指定しない" selected={paymentMethodId === null} onPress={() => setPaymentMethodId(null)} />
            {paymentMethods.map((m) => (
              <Chip
                key={m.id}
                label={m.name}
                icon={PAYMENT_METHOD_KINDS.find((k) => k.kind === m.kind)?.icon}
                selected={m.id === paymentMethodId}
                onPress={() => setPaymentMethodId(m.id)}
              />
            ))}
          </ChipRow>
          <TextLink title="口座で選ぶ" onPress={() => setChooseByAccount(true)} />
        </Field>
      ) : (
        <Field label="支払った口座">
          <ChipRow>
            <Chip label="指定しない" selected={accountId === null} onPress={() => setAccountId(null)} />
            {accounts.map((a) => (
              <Chip key={a.id} label={a.name} selected={a.id === accountId} onPress={() => setAccountId(a.id)} />
            ))}
          </ChipRow>
          {paymentMethods.length > 0 ? (
            <TextLink title="支払い方法で選ぶ" onPress={() => setChooseByAccount(false)} />
          ) : null}
        </Field>
      )}
      <Button title={existing ? '更新する' : '登録する'} onPress={save} />
      {existing ? (
        <>
          <Text style={styles.hint}>
            {existing.active
              ? `月あたり ${formatYen(monthlyCost(existing))}。解約したら「止める」を押すと、これから先は記録しません。`
              : '止めています。再開すると、次の支払日から記録します（止めていた間の分は記録しません）。'}
          </Text>
          <Button
            title={existing.active ? '止める（解約した）' : '再開する'}
            variant="secondary"
            onPress={toggleActive}
          />
          <Button title="削除する" variant="danger" onPress={remove} />
        </>
      ) : null}
      {records.length > 0 ? (
        <Card>
          <SectionTitle title="最近の記録" />
          {records.map((t) => (
            <TransactionRow key={t.id} tx={t} categories={categories} accounts={accounts} showDate />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});

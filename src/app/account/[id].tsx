import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { archiveAccount, saveAccount } from '@/data/repo';
import { withBillingStart } from '@/data/state';
import { formatPeriod, nextPayment } from '@/lib/cardBilling';
import { formatDate, today } from '@/lib/date';
import { ACCOUNT_TYPES } from '@/lib/defaults';
import { formatYen, parseAmount } from '@/lib/money';
import type { AccountType, CardBilling } from '@/types';
import { BalanceBreakdownCard } from '@/ui/BalanceBreakdownCard';
import { PerformanceCard } from '@/ui/PerformanceCard';
import { Button, Card, Chip, ChipRow, Field, Input, Screen, Segmented } from '@/ui/components';
import { confirmAsync, notify } from '@/ui/dialog';
import { colors, spacing } from '@/ui/theme';

const CLOSING_DAYS = [5, 10, 15, 20, 25, 31];
const PAYMENT_DAYS = [4, 10, 26, 27, 31];
const dayLabel = (day: number) => (day === 31 ? '月末' : `${day}日`);

/** "15" → 15、"月末" や範囲外は null（31 は月末） */
function parseDay(text: string): number | null {
  if (text.trim() === '月末') return 31;
  const day = Number(text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/日$/, ''));
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

/** 残高を入力した時刻（ミリ秒） */
function currentTime(): number {
  return Date.now();
}

export default function AccountEditScreen() {
  const { id, type: initialType } = useLocalSearchParams<{ id: string; type?: AccountType }>();
  const { accounts, paymentMethods, transactions } = useData();
  const existing = accounts.find((a) => a.id === id) ?? null;
  const billing = existing?.billing ?? null;
  const fromCandidates = accounts.filter((a) => a.type !== 'credit' && a.id !== existing?.id);

  const [name, setName] = useState(existing?.name ?? '');
  const [type, setType] = useState<AccountType>(
    existing?.type ?? (ACCOUNT_TYPES.some((t) => t.type === initialType) ? initialType! : 'bank'),
  );
  // 自由に使えるお金に入れるか：auto＝種類で決める（証券・暗号資産は入れない）、invest＝入れない、free＝入れる
  const [useKind, setUseKind] = useState<'auto' | 'invest' | 'free'>(
    existing?.investment === true ? 'invest' : existing?.investment === false ? 'free' : 'auto',
  );
  const [balanceText, setBalanceText] = useState(existing ? String(existing.balance) : '');
  const [autoPay, setAutoPay] = useState(!!billing);
  const [closingText, setClosingText] = useState(String(billing?.closingDay ?? 31));
  const [paymentText, setPaymentText] = useState(String(billing?.paymentDay ?? 27));
  const [offset, setOffset] = useState<'1' | '2'>(billing?.paymentMonthOffset === 2 ? '2' : '1');
  const [fromAccountId, setFromAccountId] = useState<string | null>(
    billing?.fromAccountId ?? fromCandidates.find((a) => a.type === 'bank')?.id ?? null,
  );

  const closingDay = parseDay(closingText);
  const paymentDay = parseDay(paymentText);
  const fromAccount = fromCandidates.find((a) => a.id === fromAccountId) ?? null;

  /** 画面の入力から作る引き落としの設定（未入力・不正なら null） */
  function billingFromInput(): CardBilling | null {
    if (!closingDay || !paymentDay || !fromAccount) return null;
    const schedule = { closingDay, paymentDay, paymentMonthOffset: Number(offset) as 1 | 2 };
    const sameSchedule =
      billing &&
      billing.closingDay === schedule.closingDay &&
      billing.paymentDay === schedule.paymentDay &&
      billing.paymentMonthOffset === schedule.paymentMonthOffset;
    // 日付を変えなければ処理済みの位置を保つ。新しく設定・変更したときは過去の分をさかのぼらない
    return sameSchedule
      ? { ...billing, fromAccountId: fromAccount.id }
      : withBillingStart({ ...schedule, fromAccountId: fromAccount.id }, today());
  }

  const preview = type === 'credit' && autoPay ? billingFromInput() : null;
  const upcoming = preview ? nextPayment(preview, today(), transactions, existing?.id ?? '') : null;

  function save() {
    if (!name.trim()) {
      notify('口座名を入力してください');
      return;
    }
    const balance = parseAmount(balanceText, { allowNegative: true }) ?? 0;
    let nextBilling: CardBilling | null = null;
    if (type === 'credit' && autoPay) {
      if (!closingDay || !paymentDay) {
        notify('締め日と支払日を 1〜31 で入力してください', '月末は 31 です。');
        return;
      }
      if (!fromAccount) {
        notify('引き落とし口座を選んでください', '先に銀行などの口座を追加してください。');
        return;
      }
      nextBilling = billingFromInput();
    }

    saveAccount({
      id: existing?.id,
      name: name.trim(),
      type,
      balance,
      sortOrder: existing?.sortOrder ?? accounts.length,
      archived: false,
      billing: nextBilling,
      investment: useKind === 'invest' ? true : useKind === 'free' ? false : null,
      // 新しく作ったときと残高を書き換えたときは、今日・今の時点の残高にする（それより前の取引は残高を動かさない）
      ...(!existing || existing.balance !== balance
        ? { balanceCheckedAt: today(), balanceCheckedTime: currentTime(), balanceCheckRequested: false }
        : {
            balanceCheckedAt: existing.balanceCheckedAt ?? null,
            balanceCheckedTime: existing.balanceCheckedTime ?? null,
            balanceCheckRequested: existing.balanceCheckRequested,
          }),
    });
    router.back();
  }

  async function remove() {
    if (!existing) return;
    const linked = paymentMethods.filter((m) => m.accountId === existing.id);
    if (linked.length > 0) {
      notify(
        'この口座は支払い方法の引き落とし先になっています',
        `${linked.map((m) => `「${m.name}」`).join('')}の引き落とし口座を変えるか、支払い方法を削除してから削除してください。`,
      );
      return;
    }
    const cards = accounts.filter((a) => a.billing?.fromAccountId === existing.id);
    if (cards.length > 0) {
      notify(
        'この口座はカードの引き落とし口座になっています',
        `${cards.map((a) => `「${a.name}」`).join('')}の引き落とし口座を変えるか、自動振替をオフにしてから削除してください。`,
      );
      return;
    }
    if (!(await confirmAsync(`「${existing.name}」を削除しますか？`, '過去の取引は残ります。'))) return;
    archiveAccount(existing.id);
    router.back();
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: existing ? '口座を編集' : '口座を追加' }} />
      <Field label="口座名">
        <Input value={name} onChangeText={setName} placeholder="例：〇〇銀行、楽天証券" autoFocus={!existing} />
      </Field>
      <Field label="種類">
        <ChipRow>
          {ACCOUNT_TYPES.map((t) => (
            <Chip
              key={t.type}
              label={t.label}
              icon={t.icon}
              selected={t.type === type}
              onPress={() => setType(t.type)}
            />
          ))}
        </ChipRow>
      </Field>
      <Field label={type === 'credit' ? '現在の残高（未払い額はマイナスで入力）' : '現在の残高・評価額'}>
        <Input
          value={balanceText}
          onChangeText={setBalanceText}
          keyboardType="numbers-and-punctuation"
          placeholder="0"
        />
        {existing?.balanceCheckedAt ? (
          <Text style={styles.hint}>
            {formatDate(existing.balanceCheckedAt)}{' '}
            時点の残高です。それより前の日付の取引は記録だけで、残高は動かしません。
          </Text>
        ) : (
          <Text style={styles.hint}>
            入力した日の時点の残高になります。それより前の日付の取引（昔のレシートなど）は記録だけで、残高は動かしません。
          </Text>
        )}
      </Field>
      {type !== 'credit' ? (
        <Field label="自由に使えるお金に">
          <ChipRow>
            <Chip label="自動（種類で決める）" selected={useKind === 'auto'} onPress={() => setUseKind('auto')} />
            <Chip label="入れない（投資用）" selected={useKind === 'invest'} onPress={() => setUseKind('invest')} />
            <Chip label="入れる" selected={useKind === 'free'} onPress={() => setUseKind('free')} />
          </ChipRow>
          <Text style={styles.hint}>
            円定期・ハイパー預金など、投資のために置いているお金は「入れない」にします。総資産には入ったままです。自動のときは、証券・暗号資産が投資用になります。
          </Text>
        </Field>
      ) : null}
      {existing && (existing.type === 'securities' || existing.type === 'crypto') ? (
        <PerformanceCard account={existing} />
      ) : null}
      {existing ? <BalanceBreakdownCard account={existing} /> : null}
      {type === 'credit' ? (
        <Card style={styles.billing}>
          <Text style={styles.billingTitle}>引き落とし（自動振替）</Text>
          <ChipRow>
            <Chip label="自動で振替する" selected={autoPay} onPress={() => setAutoPay(true)} />
            <Chip label="しない" selected={!autoPay} onPress={() => setAutoPay(false)} />
          </ChipRow>
          {autoPay ? (
            <>
              <Field label="締め日">
                <ChipRow>
                  {CLOSING_DAYS.map((d) => (
                    <Chip
                      key={d}
                      label={dayLabel(d)}
                      selected={closingDay === d}
                      onPress={() => setClosingText(String(d))}
                    />
                  ))}
                </ChipRow>
                <Input
                  value={closingText}
                  onChangeText={setClosingText}
                  keyboardType="number-pad"
                  placeholder="1〜31（31 は月末）"
                  accessibilityLabel="締め日"
                />
              </Field>
              <Field label="支払日">
                <Segmented
                  options={[
                    { value: '1', label: '翌月' },
                    { value: '2', label: '翌々月' },
                  ]}
                  value={offset}
                  onChange={setOffset}
                />
                <ChipRow>
                  {PAYMENT_DAYS.map((d) => (
                    <Chip
                      key={d}
                      label={dayLabel(d)}
                      selected={paymentDay === d}
                      onPress={() => setPaymentText(String(d))}
                    />
                  ))}
                </ChipRow>
                <Input
                  value={paymentText}
                  onChangeText={setPaymentText}
                  keyboardType="number-pad"
                  placeholder="1〜31（31 は月末）"
                  accessibilityLabel="支払日"
                />
              </Field>
              <Field label="引き落とし口座">
                {fromCandidates.length === 0 ? (
                  <Text style={styles.hint}>先に銀行などの口座を追加してください。</Text>
                ) : (
                  <ChipRow>
                    {fromCandidates.map((a) => (
                      <Chip
                        key={a.id}
                        label={a.name}
                        selected={a.id === fromAccountId}
                        onPress={() => setFromAccountId(a.id)}
                      />
                    ))}
                  </ChipRow>
                )}
              </Field>
              {closingDay && paymentDay ? (
                <Text style={styles.hint}>
                  {dayLabel(closingDay)}締め・{offset === '1' ? '翌月' : '翌々月'}
                  {dayLabel(paymentDay)}払い。支払日を過ぎてアプリを開くと、締め日までに使った分を
                  {fromAccount ? `「${fromAccount.name}」` : '引き落とし口座'}
                  からこのカードへの振替として自動で記録します（土日祝で引き落としがずれても、記録は名目上の支払日）。
                </Text>
              ) : null}
              {upcoming ? (
                <View style={styles.upcoming}>
                  <Text style={styles.upcomingText}>
                    次の引き落とし：{formatDate(upcoming.date)}（{formatPeriod(upcoming.period)} の利用分、今の時点で{' '}
                    {formatYen(upcoming.amount)}）
                  </Text>
                </View>
              ) : null}
            </>
          ) : null}
        </Card>
      ) : null}
      <Text style={styles.hint}>
        カード番号の下4桁や、QUICPay・iD・Olive
        などの「払い方」は、資産タブの「支払い方法」に登録して、この口座に結びつけます。
      </Text>
      <Button title="保存する" onPress={save} />
      {existing && existing.type !== 'cash' ? (
        <Button
          title="明細 CSV を取り込む"
          variant="secondary"
          onPress={() => router.push({ pathname: '/import', params: { accountId: existing.id } })}
        />
      ) : null}
      {existing ? <Button title="削除する" variant="danger" onPress={remove} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  billing: { gap: spacing.sm },
  billingTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  upcoming: { backgroundColor: colors.background, borderRadius: 8, padding: spacing.sm },
  upcomingText: { fontSize: 13, color: colors.text, fontWeight: '600', lineHeight: 19 },
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});

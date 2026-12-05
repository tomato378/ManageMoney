import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import { useData } from '@/data/DataProvider';
import { archiveAccount, saveAccount } from '@/data/repo';
import { ACCOUNT_TYPES } from '@/lib/defaults';
import { parseAmount } from '@/lib/money';
import type { AccountType } from '@/types';
import { Button, Chip, ChipRow, Field, Input, Screen } from '@/ui/components';
import { confirmAsync, notify } from '@/ui/dialog';
import { colors } from '@/ui/theme';

export default function AccountEditScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { accounts, paymentMethods } = useData();
  const existing = accounts.find((a) => a.id === id) ?? null;

  const [name, setName] = useState(existing?.name ?? '');
  const [type, setType] = useState<AccountType>(existing?.type ?? 'bank');
  const [balanceText, setBalanceText] = useState(existing ? String(existing.balance) : '');

  function save() {
    if (!name.trim()) {
      notify('口座名を入力してください');
      return;
    }
    const balance = parseAmount(balanceText, { allowNegative: true }) ?? 0;

    saveAccount({
      id: existing?.id,
      name: name.trim(),
      type,
      balance,
      sortOrder: existing?.sortOrder ?? accounts.length,
      archived: false,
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
      </Field>
      <Text style={styles.hint}>
        カード番号の下4桁や、QUICPay・iD・Olive
        などの「払い方」は、資産タブの「支払い方法」に登録して、この口座に結びつけます。
      </Text>
      <Button title="保存する" onPress={save} />
      {existing ? <Button title="削除する" variant="danger" onPress={remove} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});

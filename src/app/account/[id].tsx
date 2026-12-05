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
  const { accounts, settings } = useData();
  const existing = accounts.find((a) => a.id === id) ?? null;

  const [name, setName] = useState(existing?.name ?? '');
  const [type, setType] = useState<AccountType>(existing?.type ?? 'bank');
  const [balanceText, setBalanceText] = useState(existing ? String(existing.balance) : '');
  const [cardLast4, setCardLast4] = useState(existing?.cardLast4 ?? '');

  function save() {
    if (!name.trim()) {
      notify('口座名を入力してください');
      return;
    }
    const balance = parseAmount(balanceText, { allowNegative: true }) ?? 0;
    const last4 = cardLast4.normalize('NFKC').replace(/\D/g, '');
    if (last4 && last4.length !== 4) {
      notify('カード番号は下4桁の数字を入力してください');
      return;
    }
    const usedBy = accounts.find((a) => a.id !== existing?.id && last4 && a.cardLast4 === last4);
    if (usedBy) {
      notify(`下4桁 ${last4} は「${usedBy.name}」に登録されています`);
      return;
    }

    saveAccount({
      id: existing?.id,
      name: name.trim(),
      type,
      balance,
      sortOrder: existing?.sortOrder ?? accounts.length,
      archived: false,
      cardLast4: last4 || null,
    });
    router.back();
  }

  async function remove() {
    if (!existing) return;
    if (existing.id === settings.defaultAccountId) {
      notify('入力時のデフォルト口座は削除できません', '設定で別の口座に変えてから削除してください');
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
      {type !== 'cash' ? (
        <Field label="カード番号の下4桁（任意）">
          <Input
            value={cardLast4}
            onChangeText={setCardLast4}
            keyboardType="number-pad"
            maxLength={4}
            placeholder="例：1234"
          />
          <Text style={styles.hint}>
            レシートの「****-****-****-1234」のような番号から、この口座で払ったと自動で判断します。PayPay・Suica
            などは、口座名にその名前を入れておくと自動で選ばれます。
          </Text>
        </Field>
      ) : null}
      <Button title="保存する" onPress={save} />
      {existing ? <Button title="削除する" variant="danger" onPress={remove} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});

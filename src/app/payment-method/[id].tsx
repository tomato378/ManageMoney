import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import { useData } from '@/data/DataProvider';
import { archivePaymentMethod, savePaymentMethod } from '@/data/repo';
import { PAYMENT_BRANDS, PAYMENT_METHOD_KINDS } from '@/lib/defaults';
import { creditMethodWarning } from '@/lib/tasks';
import type { PaymentMethodKind } from '@/types';
import { Button, Chip, ChipRow, Field, Input, Screen, TextLink } from '@/ui/components';
import { confirmAsync, notify } from '@/ui/dialog';
import { colors } from '@/ui/theme';

/**
 * 支払い方法（QUICPay・iD・Olive・現金など）の追加・編集。
 * 引き落とし先の口座を結びつけ、支出ではこの支払い方法を選ぶと、その口座の残高が動く。
 * /payment-method/new?last4=1234 のように、レシートで読めたカード番号を入れて開くこともできる。
 */
export default function PaymentMethodEditScreen() {
  const { id, last4: initialLast4 } = useLocalSearchParams<{ id: string; last4?: string }>();
  const { paymentMethods, accounts } = useData();
  const existing = paymentMethods.find((m) => m.id === id) ?? null;

  const [name, setName] = useState(existing?.name ?? '');
  const [kind, setKind] = useState<PaymentMethodKind>(existing?.kind ?? 'credit');
  const [brand, setBrand] = useState<string | null>(existing?.brand ?? null);
  const [accountId, setAccountId] = useState<string | null>(
    existing?.accountId ?? accounts.find((a) => a.type === 'credit')?.id ?? null,
  );
  const [cardLast4, setCardLast4] = useState(existing?.cardLast4 ?? initialLast4 ?? '');
  const linked = accounts.find((a) => a.id === accountId);
  // クレジットなのに銀行などに結びついている（使った日にすぐ残高が減り、カードの請求と二重になる）
  const creditOnBank = kind === 'credit' && !!linked && linked.type !== 'credit';

  /** ブランドを選ぶと種類も合わせ、名前が空ならブランド名を入れる */
  function chooseBrand(value: string) {
    if (brand === value) {
      setBrand(null);
      return;
    }
    setBrand(value);
    const preset = PAYMENT_BRANDS.find((b) => b.brand === value);
    if (preset) setKind(preset.kind);
    if (!name.trim()) setName(value);
  }

  async function save() {
    if (!name.trim()) {
      notify('支払い方法の名前を入力してください', '例：「QUICPay（JCB）」「Olive デビット」');
      return;
    }
    const last4 = cardLast4.normalize('NFKC').replace(/\D/g, '');
    if (last4 && last4.length !== 4) {
      notify('カード番号は下4桁の数字を入力してください');
      return;
    }
    const usedBy = paymentMethods.find((m) => m.id !== existing?.id && last4 && m.cardLast4 === last4);
    if (usedBy) {
      notify(`下4桁 ${last4} は「${usedBy.name}」に登録されています`);
      return;
    }
    if (
      creditOnBank &&
      !(await confirmAsync(
        `クレジットなのに「${linked!.name}」に結びつけますか？`,
        `${creditMethodWarning(linked!.name)}。`,
      ))
    ) {
      return;
    }
    savePaymentMethod({
      id: existing?.id,
      name: name.trim(),
      kind,
      brand,
      accountId,
      cardLast4: last4 || null,
      sortOrder: existing?.sortOrder ?? paymentMethods.length,
      archived: false,
    });
    router.back();
  }

  async function remove() {
    if (!existing) return;
    if (!(await confirmAsync(`「${existing.name}」を削除しますか？`, '過去の取引は残ります。'))) return;
    archivePaymentMethod(existing.id);
    router.back();
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: existing ? '支払い方法を編集' : '支払い方法を追加' }} />
      <Field label="よく使うもの（任意）">
        <ChipRow>
          {PAYMENT_BRANDS.map((b) => (
            <Chip key={b.brand} label={b.brand} selected={brand === b.brand} onPress={() => chooseBrand(b.brand)} />
          ))}
        </ChipRow>
      </Field>
      <Field label="名前">
        <Input
          value={name}
          onChangeText={setName}
          placeholder="例：QUICPay（JCB）、iD（三井住友）、Olive デビット"
          autoFocus={!existing}
        />
      </Field>
      <Field label="種類">
        <ChipRow>
          {PAYMENT_METHOD_KINDS.map((k) => (
            <Chip
              key={k.kind}
              label={k.label}
              icon={k.icon}
              selected={k.kind === kind}
              onPress={() => setKind(k.kind)}
            />
          ))}
        </ChipRow>
      </Field>
      <Field label="引き落とし先・チャージ元の口座">
        <ChipRow>
          {accounts.map((a) => (
            <Chip key={a.id} label={a.name} selected={a.id === accountId} onPress={() => setAccountId(a.id)} />
          ))}
        </ChipRow>
        <Text style={styles.hint}>
          {linked
            ? linked.type === 'credit'
              ? `使うと「${linked.name}」の未払いに加わります。引き落とし日に「銀行 → ${linked.name}」の資金移動を記録すると残高が合います（カードの口座で引き落とし日を設定すると自動で記録します）。`
              : `使うと「${linked.name}」の残高から減ります。`
            : 'この支払い方法で払ったお金が出ていく口座を選んでください（資産タブで口座を追加できます）。'}
        </Text>
        {creditOnBank ? (
          <>
            <Text style={styles.warning}>
              ⚠️ クレジットなのに「{linked.name}」に結びついています。{creditMethodWarning(linked.name)}。
            </Text>
            <TextLink
              title="＋ クレジットカードの口座を作る"
              onPress={() => router.push({ pathname: '/account/[id]', params: { id: 'new', type: 'credit' } })}
            />
          </>
        ) : null}
      </Field>
      {kind !== 'cash' ? (
        <Field label="カード番号の下4桁（任意）">
          <Input
            value={cardLast4}
            onChangeText={setCardLast4}
            keyboardType="number-pad"
            maxLength={4}
            placeholder="例：1234"
          />
          <Text style={styles.hint}>
            レシートの「****-****-****-1234」や、話した「クレジット 1234」から、この支払い方法を自動で選びます。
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
  warning: { fontSize: 13, color: colors.danger, lineHeight: 19, fontWeight: '600' },
});

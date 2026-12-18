import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { deleteReserve, saveReserve } from '@/data/repo';
import { today } from '@/lib/date';
import { formatYen, parseAmount } from '@/lib/money';
import { Button, Chip, ChipRow, Field, Input, Screen } from '@/ui/components';
import { DateInput } from '@/ui/DateInput';
import { confirmAsync, notify } from '@/ui/dialog';
import { colors, spacing } from '@/ui/theme';

/** 取り置き：口座の中にあるが自由には使わないお金（NISA 用・卒業旅行用など）。自由に使えるお金から引く */
export default function ReserveEditScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { reserves } = useData();
  const existing = reserves.find((r) => r.id === id) ?? null;

  const [name, setName] = useState(existing?.name ?? '');
  const [amountText, setAmountText] = useState(existing ? String(existing.amount) : '');
  const [targetText, setTargetText] = useState(existing?.targetAmount ? String(existing.targetAmount) : '');
  const [targetDate, setTargetDate] = useState<string | null>(existing?.targetDate ?? null);
  const [deltaText, setDeltaText] = useState('');

  const amount = parseAmount(amountText) ?? 0;
  const delta = parseAmount(deltaText);

  function adjust(sign: 1 | -1) {
    if (!delta) {
      notify('足す・引く金額を入力してください');
      return;
    }
    setAmountText(String(Math.max(0, amount + sign * delta)));
    setDeltaText('');
  }

  function save() {
    if (!name.trim()) {
      notify('取り置きの名前を入力してください', '例：NISA 用、卒業旅行');
      return;
    }
    saveReserve({
      id: existing?.id,
      name: name.trim(),
      amount,
      targetAmount: parseAmount(targetText) ?? null,
      targetDate: parseAmount(targetText) ? targetDate : null,
      sortOrder: existing?.sortOrder ?? reserves.length,
    });
    router.back();
  }

  async function remove() {
    if (!existing) return;
    if (
      !(await confirmAsync(
        `「${existing.name}」を削除しますか？`,
        '取り置いていたお金は、自由に使えるお金に戻ります。',
      ))
    )
      return;
    deleteReserve(existing.id);
    router.back();
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: existing ? '取り置きを編集' : '取り置きを追加' }} />
      <Text style={styles.hint}>
        口座の中にあるけれど、自由には使わないお金を取り置きます。取り置いた分は「自由に使えるお金」から引かれます（口座の残高や総資産は変わりません）。
      </Text>
      <Field label="名前">
        <Input
          value={name}
          onChangeText={setName}
          placeholder="例：NISA 用、卒業旅行、ガジェット"
          autoFocus={!existing}
        />
      </Field>
      <Field label="今取り置いている額（円）">
        <Input
          value={amountText}
          onChangeText={setAmountText}
          keyboardType="number-pad"
          placeholder="0"
          accessibilityLabel="取り置いている額"
        />
        <View style={styles.adjust}>
          <View style={styles.adjustInput}>
            <Input
              value={deltaText}
              onChangeText={setDeltaText}
              keyboardType="number-pad"
              placeholder="足す・引く金額"
              accessibilityLabel="足す・引く金額"
            />
          </View>
          <Button title="＋ 足す" variant="secondary" onPress={() => adjust(1)} />
          <Button title="－ 引く" variant="secondary" onPress={() => adjust(-1)} />
        </View>
      </Field>
      <Field label="目標額（円・なくてもよい）">
        <Input
          value={targetText}
          onChangeText={setTargetText}
          keyboardType="number-pad"
          placeholder="例：1500000"
          accessibilityLabel="目標額"
        />
        {parseAmount(targetText) ? (
          <Text style={styles.hint}>あと {formatYen(Math.max(0, (parseAmount(targetText) ?? 0) - amount))}</Text>
        ) : null}
      </Field>
      {parseAmount(targetText) ? (
        <Field label="期日">
          <ChipRow>
            <Chip label="期日なし" selected={targetDate === null} onPress={() => setTargetDate(null)} />
            <DateInput value={targetDate ?? ''} min={today()} onChange={setTargetDate} label="期日" />
          </ChipRow>
        </Field>
      ) : null}
      <Button title="保存する" onPress={save} />
      {existing ? <Button title="削除する" variant="danger" onPress={remove} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  adjust: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center', marginTop: spacing.sm },
  adjustInput: { flex: 1 },
});

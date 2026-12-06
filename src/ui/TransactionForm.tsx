import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { useData, type EntryDefaults } from '@/data/DataProvider';
import { deleteTransaction, saveTransaction } from '@/data/repo';
import { addDays, formatDate, today } from '@/lib/date';
import { parseAmount } from '@/lib/money';
import { parseVoiceInput } from '@/lib/voice';
import type { Transaction, TransactionInput, TransactionKind } from '@/types';
import { PAYMENT_METHOD_KINDS } from '@/lib/defaults';
import { Button, Card, Chip, ChipRow, Field, Input, Segmented, TextLink } from './components';
import { DateInput } from './DateInput';
import { confirmAsync, notify } from './dialog';
import { colors, spacing } from './theme';
import { VoiceInput } from './VoiceInput';

const KIND_OPTIONS: { value: TransactionKind; label: string; color: string }[] = [
  { value: 'expense', label: '支出', color: colors.expense },
  { value: 'income', label: '収入', color: colors.income },
  { value: 'transfer', label: '振替', color: colors.transfer },
];

/** 新しい取引の初期値。支出は設定の「デフォルトの支払い方法」（とその引き落とし口座）から始める */
export function emptyTransaction(kind: TransactionKind, defaults: EntryDefaults): TransactionInput {
  return {
    kind,
    amount: 0,
    categoryId: null,
    accountId: defaults.accountId,
    toAccountId: null,
    paymentMethodId: kind === 'expense' ? defaults.paymentMethodId : null,
    date: today(),
    memo: '',
  };
}

export function TransactionForm({
  before,
  initial,
  onDone,
  autoFocusAmount = !before,
  voice = !before,
  autoStartVoice = false,
}: {
  /** 編集する取引（新規なら null） */
  before: Transaction | null;
  initial: TransactionInput;
  onDone: () => void;
  /** 金額欄に最初からカーソルを置くか（既定：新規のとき） */
  autoFocusAmount?: boolean;
  /** 「🎤 話して入力」を出すか（既定：新規のとき） */
  voice?: boolean;
  /** 画面を開いたらすぐ聞き始めるか */
  autoStartVoice?: boolean;
}) {
  const { accounts, allAccounts, categories, paymentMethods } = useData();
  const [kind, setKind] = useState(initial.kind);
  const [amountText, setAmountText] = useState(initial.amount ? String(initial.amount) : '');
  const [categoryId, setCategoryId] = useState(initial.categoryId);
  const [accountId, setAccountId] = useState(initial.accountId);
  const [paymentMethodId, setPaymentMethodId] = useState(initial.paymentMethodId ?? null);
  // 支出は支払い方法で選ぶ。口座だけ指定された取引（古いデータなど）や支払い方法が未登録のときは口座で選ぶ
  const [chooseByAccount, setChooseByAccount] = useState(
    paymentMethods.length === 0 || (!!initial.accountId && !initial.paymentMethodId),
  );
  const [toAccountId, setToAccountId] = useState(initial.toAccountId);
  const [date, setDate] = useState(initial.date);
  const [memo, setMemo] = useState(initial.memo);

  const kindCategories = kind === 'transfer' ? [] : categories.filter((c) => c.kind === kind);
  const selectedCategoryId = kindCategories.some((c) => c.id === categoryId) ? categoryId : null;
  const kindColor = KIND_OPTIONS.find((o) => o.value === kind)!.color;
  const selectedMethod = paymentMethods.find((m) => m.id === paymentMethodId) ?? null;
  const methodAccount = allAccounts.find((a) => a.id === selectedMethod?.accountId) ?? null;
  const showMethods = kind === 'expense' && paymentMethods.length > 0 && !chooseByAccount;

  /** 支払い方法を選ぶと、残高はその引き落とし先の口座で動く */
  function choosePaymentMethod(id: string | null) {
    setPaymentMethodId(id);
    setAccountId(paymentMethods.find((m) => m.id === id)?.accountId ?? null);
  }

  /** 口座を直接選んだときは、支払い方法は指定しない */
  function chooseAccount(id: string | null) {
    setAccountId(id);
    setPaymentMethodId(null);
  }

  /** 話した内容を取り出し、分かった項目だけ入力欄に入れる */
  function applyVoice(text: string) {
    const result = parseVoiceInput(text, { categories, accounts, paymentMethods, today: today() });
    if (result.kind) setKind(result.kind);
    if (result.amount) setAmountText(String(result.amount));
    if (result.date) setDate(result.date);
    if (result.categoryId) setCategoryId(result.categoryId);
    if (result.paymentMethodId) {
      choosePaymentMethod(result.paymentMethodId);
      setChooseByAccount(false);
    } else if (result.accountId) {
      chooseAccount(result.accountId);
      setChooseByAccount(true);
    }
    if (result.memo) setMemo(result.memo);
  }

  function save() {
    const amount = parseAmount(amountText);
    if (!amount) {
      notify('金額を入力してください');
      return;
    }
    if (kind === 'transfer' && (!accountId || !toAccountId || accountId === toAccountId)) {
      notify('振替元と振替先に別々の口座を選んでください');
      return;
    }
    const input: TransactionInput = {
      kind,
      amount,
      categoryId: kind === 'transfer' ? null : (selectedCategoryId ?? kindCategories[0]?.id ?? null),
      accountId,
      toAccountId: kind === 'transfer' ? toAccountId : null,
      paymentMethodId: kind === 'expense' ? paymentMethodId : null,
      date,
      memo: memo.trim(),
      // 自動で作った振替（カードの引き落とし）は、直しても印を残す（同じ月の分を二重に作らないため）
      ...(before?.auto ? { auto: before.auto } : {}),
    };
    saveTransaction(before, input);
    onDone();
  }

  async function remove() {
    if (!before || !(await confirmAsync('この取引を削除しますか？'))) return;
    deleteTransaction(before);
    onDone();
  }

  return (
    <View style={styles.container}>
      {voice ? (
        <Card>
          <VoiceInput onResult={applyVoice} autoStart={autoStartVoice} />
          <Text style={styles.voiceNote}>
            音声はブラウザの音声認識（Google・Apple
            のサービス）で文字にされます。読み取った内容は保存前に確認してください。
          </Text>
        </Card>
      ) : null}
      <Segmented options={KIND_OPTIONS} value={kind} onChange={setKind} />

      <Card>
        <View style={styles.amountRow}>
          <Text style={[styles.yen, { color: kindColor }]}>¥</Text>
          <TextInput
            value={amountText}
            onChangeText={setAmountText}
            keyboardType="number-pad"
            placeholder="0"
            placeholderTextColor={colors.border}
            autoFocus={autoFocusAmount}
            onSubmitEditing={save}
            style={[styles.amountInput, { color: kindColor }]}
            accessibilityLabel="金額"
          />
        </View>
      </Card>

      {kind !== 'transfer' ? (
        <Field label="カテゴリ">
          <ChipRow>
            {kindCategories.map((c) => (
              <Chip
                key={c.id}
                label={c.name}
                icon={c.icon}
                color={c.color}
                selected={c.id === selectedCategoryId}
                onPress={() => setCategoryId(c.id)}
              />
            ))}
          </ChipRow>
        </Field>
      ) : null}

      {showMethods ? (
        <Field label="支払い方法">
          <ChipRow>
            <Chip label="指定しない" selected={paymentMethodId === null} onPress={() => choosePaymentMethod(null)} />
            {paymentMethods.map((m) => (
              <Chip
                key={m.id}
                label={m.name}
                icon={PAYMENT_METHOD_KINDS.find((k) => k.kind === m.kind)?.icon}
                selected={m.id === paymentMethodId}
                onPress={() => choosePaymentMethod(m.id)}
              />
            ))}
          </ChipRow>
          {selectedMethod ? (
            <Text style={styles.methodAccount}>
              {methodAccount
                ? `→ ${methodAccount.name}${methodAccount.type === 'credit' ? '（カードの未払いに加算）' : 'から'}`
                : '引き落とし口座が未設定です（資産タブの支払い方法で設定できます）'}
            </Text>
          ) : null}
          <TextLink title="口座で選ぶ" onPress={() => setChooseByAccount(true)} />
        </Field>
      ) : (
        <Field label={kind === 'transfer' ? '振替元' : kind === 'income' ? '入金先の口座' : '支払った口座'}>
          <ChipRow>
            {kind !== 'transfer' ? (
              <Chip label="指定しない" selected={accountId === null} onPress={() => chooseAccount(null)} />
            ) : null}
            {accounts.map((a) => (
              <Chip key={a.id} label={a.name} selected={a.id === accountId} onPress={() => chooseAccount(a.id)} />
            ))}
          </ChipRow>
          {kind === 'expense' && paymentMethods.length > 0 ? (
            <TextLink title="支払い方法で選ぶ" onPress={() => setChooseByAccount(false)} />
          ) : null}
          {kind === 'expense' && paymentMethods.length === 0 ? (
            <Text style={styles.methodAccount}>
              資産タブで「支払い方法」（QUICPay・iD・Olive など）を登録すると、ここで選べるようになります。
            </Text>
          ) : null}
        </Field>
      )}

      {kind === 'transfer' ? (
        <Field label="振替先">
          <ChipRow>
            {accounts.map((a) => (
              <Chip key={a.id} label={a.name} selected={a.id === toAccountId} onPress={() => setToAccountId(a.id)} />
            ))}
          </ChipRow>
        </Field>
      ) : null}

      <Field label={`日付：${formatDate(date)}`}>
        <ChipRow>
          <Chip label="今日" selected={date === today()} onPress={() => setDate(today())} />
          <Chip label="昨日" selected={date === addDays(today(), -1)} onPress={() => setDate(addDays(today(), -1))} />
          <DateInput value={date} onChange={setDate} label="日付" />
        </ChipRow>
      </Field>

      <Field label="メモ">
        <Input value={memo} onChangeText={setMemo} placeholder="任意" />
      </Field>

      <Button title={before ? '更新する' : '保存する'} onPress={save} />
      {before ? <Button title="削除する" variant="danger" onPress={remove} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.lg },
  voiceNote: { fontSize: 11, color: colors.subText, lineHeight: 16 },
  methodAccount: { fontSize: 12, color: colors.subText },
  amountRow: { flexDirection: 'row', alignItems: 'center' },
  yen: { fontSize: 32, fontWeight: '700', marginRight: spacing.sm },
  // Web の input は既定で幅を持つので minWidth: 0 で行からはみ出さないようにする
  amountInput: { flex: 1, minWidth: 0, fontSize: 40, fontWeight: '700', paddingVertical: 0, outlineWidth: 0 },
});

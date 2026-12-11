import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { useData, type EntryDefaults } from '@/data/DataProvider';
import { deleteTransaction, saveTransaction } from '@/data/repo';
import {
  advanceTitle,
  allocateReimbursement,
  openAdvances,
  peopleLabel,
  personFromMemo,
  reimbursableExpenses,
  reimbursementsOf,
  splitEvenly,
} from '@/lib/advance';
import { addDays, formatDate, today } from '@/lib/date';
import { formatYen, parseAmount } from '@/lib/money';
import { parseVoiceInput } from '@/lib/voice';
import type { AdvancePerson, Transaction, TransactionInput, TransactionKind } from '@/types';
import { PAYMENT_METHOD_KINDS } from '@/lib/defaults';
import { Button, Card, Chip, ChipRow, Field, Input, Segmented, TextLink } from './components';
import { BalanceEffectNote } from './BalanceEffectNote';
import { DateInput } from './DateInput';
import { confirmAsync, notify } from './dialog';
import { colors, spacing } from './theme';
import { VoiceInput } from './VoiceInput';

const KIND_OPTIONS: { value: TransactionKind; label: string; color: string }[] = [
  { value: 'expense', label: '支出', color: colors.expense },
  { value: 'income', label: '収入', color: colors.income },
  { value: 'transfer', label: '資金移動', color: colors.transfer },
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
  const { accounts, allAccounts, categories, paymentMethods, transactions, subscriptions } = useData();
  const subscription = subscriptions.find((s) => s.id === before?.recurring?.subscriptionId) ?? null;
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
  // 残高の基準日と同じ日付のとき：残高を入力したあとの支払いか（null は記録した時刻で決める）
  const [afterCheck, setAfterCheck] = useState<boolean | null>(initial.afterBalanceCheck ?? null);
  // 立替（支出）：相手と回収予定額
  const [isAdvance, setIsAdvance] = useState(!!initial.advance);
  // 特別な支出・収入（普段の収支に入れない）
  const [special, setSpecial] = useState(!!initial.special);
  const [people, setPeople] = useState<{ name: string; expectedText: string }[]>(
    (initial.advance?.people ?? []).map((p) => ({ name: p.name, expectedText: p.expected ? String(p.expected) : '' })),
  );
  const [personName, setPersonName] = useState('');
  // 立替の回収（収入）：どの立替の、誰からの回収か
  const [advanceId, setAdvanceId] = useState(initial.reimbursement?.advanceId ?? null);
  const [reimbursePerson, setReimbursePerson] = useState(initial.reimbursement?.person ?? null);
  // 回収先に、立替にしていないふつうの支出も出すか
  const [showExpenses, setShowExpenses] = useState(false);

  const kindCategories = kind === 'transfer' ? [] : categories.filter((c) => c.kind === kind);
  const selectedCategoryId = kindCategories.some((c) => c.id === categoryId) ? categoryId : null;
  const kindColor = KIND_OPTIONS.find((o) => o.value === kind)!.color;
  const selectedMethod = paymentMethods.find((m) => m.id === paymentMethodId) ?? null;
  const methodAccount = allAccounts.find((a) => a.id === selectedMethod?.accountId) ?? null;
  const showMethods = kind === 'expense' && paymentMethods.length > 0 && !chooseByAccount;
  const amount = parseAmount(amountText) ?? 0;
  const expectedTotal = people.reduce((sum, p) => sum + (parseAmount(p.expectedText) ?? 0), 0);
  // 回収先に選べる立替：精算していないものと、今つながっているもの
  const advanceChoices = [
    ...openAdvances(transactions),
    ...transactions.filter((t) => t.id === initial.reimbursement?.advanceId && t.advance?.settled),
  ].filter((t) => t.id !== before?.id);
  // 立替として記録し忘れた支出（つなぐと立替になる）
  const expenseChoices = kind === 'income' ? reimbursableExpenses(transactions, date) : [];
  const linkedAdvance =
    [...advanceChoices, ...expenseChoices].find((t) => t.id === advanceId) ??
    transactions.find((t) => t.id === advanceId && t.kind === 'expense' && t.id === initial.reimbursement?.advanceId) ??
    null;
  const isReimbursement = kind === 'income' && !!linkedAdvance;
  // まとめて回収した記録（大学朝食 1 週間分など）：最初の立替のままなら、立替ごとの額を残す
  const initialSplit = initial.reimbursement?.split?.length ? initial.reimbursement.split : null;
  const keepSplit = isReimbursement && !!initialSplit && linkedAdvance.id === initial.reimbursement?.advanceId;
  const splitAdvances = keepSplit ? transactions.filter((t) => initialSplit!.some((x) => x.advanceId === t.id)) : [];

  function addPerson() {
    const name = personName.trim();
    if (!name || people.some((p) => p.name === name)) return;
    setPeople([...people, { name, expectedText: '' }]);
    setPersonName('');
  }

  /** 割り勘：自分を含めた人数で頭割り（端数は自分） */
  function splitPeople() {
    if (!amount || people.length === 0) {
      notify('金額と相手を入れてください');
      return;
    }
    const each = String(splitEvenly(amount, people.length));
    setPeople(people.map((p) => ({ ...p, expectedText: each })));
  }

  function chooseAdvance(id: string | null) {
    setAdvanceId(id);
    // 「受け取った：たろう」のようなメモなら、その人からの回収にする
    const fromMemo = personFromMemo(memo);
    const target = [...advanceChoices, ...expenseChoices].find((t) => t.id === id);
    const known = target?.advance?.people.find((p) => p.name === fromMemo)?.name;
    setReimbursePerson(known ?? (target && !target.advance?.people.length ? fromMemo : null));
  }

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
    if (!amount) {
      notify('金額を入力してください');
      return;
    }
    const keepAdvance = kind === 'expense' && isAdvance;
    if (before?.advance && !keepAdvance && reimbursementsOf(transactions, before.id).length > 0) {
      notify('回収の記録があるため、立替をやめられません', '先に回収の記録を削除してください。');
      return;
    }
    // 相手なしで作った立替（明細から取り込んだ大学朝食など）は、相手なしのまま保存できる
    if (keepAdvance && people.length === 0 && !(before?.advance && before.advance.people.length === 0)) {
      notify('立て替えた相手を追加してください', '名前を入れて「追加」を押します。');
      return;
    }
    const advancePeople: AdvancePerson[] = people.map((p) => ({
      name: p.name,
      expected: parseAmount(p.expectedText),
    }));
    if (kind === 'transfer' && (!accountId || !toAccountId || accountId === toAccountId)) {
      notify('移動元と移動先に別々の口座を選んでください');
      return;
    }
    const input: TransactionInput = {
      kind,
      amount,
      categoryId: kind === 'transfer' || isReimbursement ? null : (selectedCategoryId ?? kindCategories[0]?.id ?? null),
      accountId,
      toAccountId: kind === 'transfer' ? toAccountId : null,
      paymentMethodId: kind === 'expense' ? paymentMethodId : null,
      date,
      afterBalanceCheck: afterCheck,
      // 回収のメモが空なら、立替の画面で記録したときと同じ「立替の回収：飲み会（佐藤）」にする
      memo:
        memo.trim() ||
        (isReimbursement
          ? `立替の回収：${linkedAdvance.memo || '立替'}${reimbursePerson ? `（${reimbursePerson}）` : ''}`
          : ''),
      // 自動で作った振替（カードの引き落とし）は、直しても印を残す（同じ月の分を二重に作らないため）
      ...(before?.auto ? { auto: before.auto } : {}),
      // 明細から取り込んだ記録は、直しても目印を残す（もう一度取り込んだときに二重にしないため）
      ...(before?.importKey ? { importKey: before.importKey } : {}),
      // 定期の支払いの記録は、直しても印を残す（同じ支払日の分を二重に作らないため）
      ...(before?.recurring ? { recurring: before.recurring } : {}),
      special: kind !== 'transfer' && !isReimbursement && special ? true : undefined,
      advance: keepAdvance
        ? {
            people: advancePeople,
            settled: before?.advance?.settled ?? false,
            ownAmount: before?.advance?.ownAmount ?? null,
          }
        : null,
      reimbursement: isReimbursement
        ? {
            advanceId: linkedAdvance.id,
            person: reimbursePerson?.trim() || null,
            ...(keepSplit
              ? {
                  split:
                    amount === before?.amount
                      ? initialSplit
                      : allocateReimbursement(
                          splitAdvances,
                          amount,
                          transactions.filter((t) => t.id !== before?.id),
                        ),
                }
              : {}),
          }
        : null,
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

      {kind === 'income' ? (
        <Field label="立替の回収（立て替えた分を返してもらった）">
          <ChipRow>
            <Chip label="回収ではない" selected={!linkedAdvance} onPress={() => chooseAdvance(null)} />
            {advanceChoices.map((t) => {
              const people = peopleLabel(t);
              return (
                <Chip
                  key={t.id}
                  label={`${advanceTitle(t, categories.find((c) => c.id === t.categoryId)?.name)} ${formatYen(t.amount)}${people ? `（${people}）` : ''}`}
                  selected={t.id === linkedAdvance?.id}
                  onPress={() => chooseAdvance(t.id)}
                />
              );
            })}
            {linkedAdvance && !linkedAdvance.advance && !showExpenses ? (
              <Chip
                label={`${advanceTitle(linkedAdvance, categories.find((c) => c.id === linkedAdvance.categoryId)?.name)} ${formatYen(linkedAdvance.amount)}`}
                selected
                onPress={() => chooseAdvance(null)}
              />
            ) : null}
          </ChipRow>
          <TextLink
            title={showExpenses ? '支出の一覧を閉じる' : '立替にしていない支出から選ぶ'}
            onPress={() => setShowExpenses(!showExpenses)}
          />
          {showExpenses ? (
            expenseChoices.length === 0 ? (
              <Text style={styles.methodAccount}>この日までの 60 日間に、選べる支出がありません。</Text>
            ) : (
              <ChipRow>
                {expenseChoices.map((t) => (
                  <Chip
                    key={t.id}
                    label={`${advanceTitle(t, categories.find((c) => c.id === t.categoryId)?.name)} ${formatYen(t.amount)}`}
                    selected={t.id === linkedAdvance?.id}
                    onPress={() => chooseAdvance(t.id)}
                  />
                ))}
              </ChipRow>
            )
          ) : null}
          {linkedAdvance ? (
            <>
              {(linkedAdvance.advance?.people.length ?? 0) > 0 ? (
                <ChipRow>
                  {linkedAdvance.advance!.people.map((p) => (
                    <Chip
                      key={p.name}
                      label={`${p.name}から`}
                      selected={reimbursePerson === p.name}
                      onPress={() => setReimbursePerson(reimbursePerson === p.name ? null : p.name)}
                    />
                  ))}
                </ChipRow>
              ) : null}
              <Input
                value={reimbursePerson ?? ''}
                onChangeText={(text) => setReimbursePerson(text)}
                placeholder="誰から（任意。例：田中さん）"
                accessibilityLabel="誰からの回収か"
              />
              {keepSplit ? (
                <Text style={styles.methodAccount}>
                  {`まとめて回収：${splitAdvances.map((t) => advanceTitle(t)).join('、')}。ほかの立替を選ぶと、その 1 件だけの回収になります。`}
                </Text>
              ) : null}
              <Text style={styles.methodAccount}>
                {linkedAdvance.advance
                  ? ''
                  : 'この支出を立替（あとで回収する支出）にして、この入金を回収としてつなぎます。'}
                立替の回収は家計簿の収入には入れません。精算すると、立替額との差額が自分の出費になります。
              </Text>
            </>
          ) : null}
        </Field>
      ) : null}

      {kind !== 'transfer' && !isReimbursement ? (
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
        <Field
          label={kind === 'transfer' ? '移動元（お金が出る口座）' : kind === 'income' ? '入金先の口座' : '支払った口座'}
        >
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
        <Field label="移動先（お金が入る口座）">
          <ChipRow>
            {accounts.map((a) => (
              <Chip key={a.id} label={a.name} selected={a.id === toAccountId} onPress={() => setToAccountId(a.id)} />
            ))}
          </ChipRow>
        </Field>
      ) : null}

      {kind === 'expense' ? (
        <Field label="立替">
          <ChipRow>
            <Chip label="自分の支出" selected={!isAdvance} onPress={() => setIsAdvance(false)} />
            <Chip label="立替（あとで回収する）" selected={isAdvance} onPress={() => setIsAdvance(true)} />
          </ChipRow>
          {isAdvance ? (
            <View style={styles.advance}>
              <View style={styles.personRow}>
                <Input
                  value={personName}
                  onChangeText={setPersonName}
                  onSubmitEditing={addPerson}
                  placeholder="立て替えた相手（例：田中さん）"
                  accessibilityLabel="立て替えた相手"
                  style={styles.flexInput}
                />
                <TextLink title="追加" onPress={addPerson} />
              </View>
              {people.map((p, i) => (
                <View key={p.name} style={styles.personRow}>
                  <Text style={styles.personName}>{p.name}</Text>
                  <Input
                    value={p.expectedText}
                    onChangeText={(text) =>
                      setPeople(people.map((q, j) => (j === i ? { ...q, expectedText: text } : q)))
                    }
                    keyboardType="number-pad"
                    placeholder="回収予定（任意）"
                    accessibilityLabel={`${p.name}の回収予定`}
                    style={styles.flexInput}
                  />
                  <TextLink title="外す" onPress={() => setPeople(people.filter((_, j) => j !== i))} />
                </View>
              ))}
              {people.length > 0 ? <TextLink title="割り勘にする" onPress={splitPeople} /> : null}
              <Text style={styles.methodAccount}>
                {expectedTotal > 0 ? `自分の分（予定）${formatYen(Math.max(0, amount - expectedTotal))}。` : ''}
                精算するまでは全額が支出に入ります。回収して精算すると、差額だけが自分の出費（選んだカテゴリ）になります。
              </Text>
              {before?.advance ? (
                <TextLink
                  title={before.advance.settled ? '精算済み：回収・精算を見る →' : '回収・精算 →'}
                  onPress={() => router.push({ pathname: '/advance/[id]', params: { id: before.id } })}
                />
              ) : null}
            </View>
          ) : null}
        </Field>
      ) : null}

      <Field label={`日付：${formatDate(date)}`}>
        <ChipRow>
          <Chip label="今日" selected={date === today()} onPress={() => setDate(today())} />
          <Chip label="昨日" selected={date === addDays(today(), -1)} onPress={() => setDate(addDays(today(), -1))} />
          <DateInput value={date} onChange={setDate} label="日付" />
        </ChipRow>
        <BalanceEffectNote
          draft={{
            kind,
            amount,
            accountId,
            toAccountId: kind === 'transfer' ? toAccountId : null,
            date,
            auto: before?.auto ?? null,
            createdAt: before?.createdAt,
          }}
          afterCheck={afterCheck}
          onChangeAfterCheck={setAfterCheck}
        />
      </Field>

      <Field label="メモ">
        <Input value={memo} onChangeText={setMemo} placeholder="任意" />
      </Field>

      {kind !== 'transfer' && !isReimbursement ? (
        <Field label={kind === 'expense' ? '普段の支出か' : '普段の収入か'}>
          <ChipRow>
            <Chip
              label={kind === 'expense' ? '普段の支出' : '普段の収入'}
              selected={!special}
              onPress={() => setSpecial(false)}
            />
            <Chip
              label={kind === 'expense' ? '特別な支出' : '特別な収入'}
              selected={special}
              onPress={() => setSpecial(true)}
            />
          </ChipRow>
          {special ? (
            <Text style={styles.methodAccount}>
              {kind === 'expense'
                ? '講座・旅行・引っ越しなど、毎月の生活とは別のお金。口座の残高と総資産には入りますが、普段の収支・カテゴリの内訳・予算には入れません。'
                : 'まとまった臨時の収入。口座の残高と総資産には入りますが、普段の収支には入れません。'}
            </Text>
          ) : null}
        </Field>
      ) : null}

      {before && kind === 'expense' && !isAdvance ? (
        subscription ? (
          <TextLink
            title={`定期の支払い：${subscription.name} →`}
            onPress={() => router.push({ pathname: '/subscription/[id]', params: { id: subscription.id } })}
          />
        ) : !before.recurring ? (
          <TextLink
            title="毎月の支払い（サブスク）にする →"
            onPress={() => router.push({ pathname: '/subscription/[id]', params: { id: 'new', fromTx: before.id } })}
          />
        ) : null
      ) : null}

      <Button title={before ? '更新する' : '保存する'} onPress={save} />
      {before ? <Button title="削除する" variant="danger" onPress={remove} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.lg },
  voiceNote: { fontSize: 11, color: colors.subText, lineHeight: 16 },
  methodAccount: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  advance: { gap: spacing.sm },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  personName: { fontSize: 14, fontWeight: '600', color: colors.text, minWidth: 64 },
  flexInput: { flex: 1, minWidth: 0 },
  amountRow: { flexDirection: 'row', alignItems: 'center' },
  yen: { fontSize: 32, fontWeight: '700', marginRight: spacing.sm },
  // Web の input は既定で幅を持つので minWidth: 0 で行からはみ出さないようにする
  amountInput: { flex: 1, minWidth: 0, fontSize: 40, fontWeight: '700', paddingVertical: 0, outlineWidth: 0 },
});

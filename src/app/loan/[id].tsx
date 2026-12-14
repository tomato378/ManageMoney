import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import {
  deleteLoan,
  deleteLoanRepayment,
  recordLoanRepayment,
  saveLoan,
  saveLoanMonth,
  setBorrowing,
} from '@/data/repo';
import { addMonths, formatDate, formatMonth, monthOf } from '@/lib/date';
import { borrowedTotal, borrowingCandidates, borrowings, loanSummary, monthDue } from '@/lib/loan';
import { formatYen, parseAmount } from '@/lib/money';
import type { Loan, LoanMonth } from '@/types';
import { Button, Card, Chip, ChipRow, Empty, Field, Input, Screen, SectionTitle, TextLink } from '@/ui/components';
import { DateInput } from '@/ui/DateInput';
import { confirmAsync, notify } from '@/ui/dialog';
import { colors, spacing } from '@/ui/theme';

const RATIOS = [30, 40, 50, 60];
const MAX_MONTHS = 24;

/** 借りた月から今月までの月（新しい月が上）。保存済みの月も入れる */
function monthsToShow(loan: Loan, thisMonth: string): string[] {
  const first = monthOf(loan.startDate);
  const list: string[] = [];
  for (let m = thisMonth; m >= first && list.length < MAX_MONTHS; m = addMonths(m, -1)) list.push(m);
  for (const saved of loan.months) if (!list.includes(saved.month)) list.push(saved.month);
  return list.sort((a, b) => b.localeCompare(a));
}

/**
 * 借金（元手を借りて運用するときなど）の記録。総資産・月の収支には入れない。
 * 返済は「その月の利益 × 割合 ＋ 利子」。月の利益は自分で入力し、返したお金を記録して残りを見る。
 */
export default function LoanScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { loans, accounts, today, thisMonth } = useData();
  const existing = loans.find((l) => l.id === id) ?? null;

  const [name, setName] = useState(existing?.name ?? '');
  const [lender, setLender] = useState(existing?.lender ?? '');
  const [principalText, setPrincipalText] = useState(existing ? String(existing.principal) : '');
  const [startDate, setStartDate] = useState(existing?.startDate ?? today);
  const [ratioText, setRatioText] = useState(String(Math.round((existing?.shareRatio ?? 0.5) * 100)));
  const [accountId, setAccountId] = useState<string | null>(existing?.accountId ?? null);
  const [note, setNote] = useState(existing?.note ?? '');

  const investAccounts = accounts.filter((a) => a.type === 'securities' || a.type === 'crypto');
  const ratioPercent = Number(ratioText);

  function save() {
    const principal = parseAmount(principalText);
    if (!name.trim()) return notify('名前を入力してください', '例：ハネウマの元手');
    if (!principal) return notify('借りた額を入力してください');
    if (!(ratioPercent >= 0 && ratioPercent <= 100)) return notify('利益のうち返す割合を 0〜100 で入力してください');
    saveLoan({
      id: existing?.id,
      name: name.trim(),
      lender: lender.trim(),
      principal,
      startDate,
      shareRatio: ratioPercent / 100,
      accountId,
      months: existing?.months ?? [],
      repayments: existing?.repayments ?? [],
      note: note.trim(),
      sortOrder: existing?.sortOrder ?? loans.length,
    });
    router.back();
  }

  async function remove() {
    if (!existing) return;
    const withTx = existing.repayments.filter((r) => r.txId).length;
    const ok = await confirmAsync(
      `「${existing.name}」を削除しますか？`,
      withTx > 0 ? `口座からの支払いとして記録した返済の支出（${withTx} 件）も消えます。` : undefined,
    );
    if (!ok) return;
    deleteLoan(existing.id);
    router.back();
  }

  const summary = existing ? loanSummary(existing) : null;

  return (
    <Screen>
      <Stack.Screen options={{ title: existing ? existing.name : '借金を記録する' }} />
      {existing && summary ? (
        <>
          <Card style={styles.card}>
            <Text style={styles.title}>残り</Text>
            <Line label="借りた額" value={formatYen(existing.principal)} />
            <Line label="返した合計（利子込み）" value={formatYen(summary.repaid)} />
            <Line label="　うち利子" value={formatYen(summary.interestPaid)} />
            <Line label="元金の残り" value={formatYen(summary.remaining)} strong />
            <Line label="月ごとの返済の目安の合計" value={formatYen(summary.due)} />
            <Line label="目安に対して、まだ返していない額" value={formatYen(summary.shortfall)} strong />
            <Text style={styles.hint}>
              この借金は総資産・月の収支には入りません。返済の目安は、月ごとの利益 ×{' '}
              {Math.round(existing.shareRatio * 100)}% ＋ 利子です。
            </Text>
          </Card>

          <BorrowingSection loan={existing} />

          <Card style={styles.card}>
            <SectionTitle title="月ごとの利益" />
            <Text style={styles.hint}>
              その月の利益を入力します（損失はマイナス）。利子が決まっていれば、その月の利子も入力します。入力すると、返済の目安が出ます。
            </Text>
            {monthsToShow(existing, thisMonth).map((m) => (
              <MonthRow key={`${existing.id}:${m}`} loan={existing} month={m} />
            ))}
          </Card>

          <RepaymentSection loan={existing} />
        </>
      ) : null}

      <Card style={styles.card}>
        <Text style={styles.title}>{existing ? '借金の設定' : '借金を記録する'}</Text>
        <Field label="名前">
          <Input value={name} onChangeText={setName} placeholder="例：ハネウマの元手" />
        </Field>
        <Field label="貸してくれた人（任意）">
          <Input value={lender} onChangeText={setLender} placeholder="例：たろう" />
        </Field>
        <Field label="借りた額">
          <Input value={principalText} onChangeText={setPrincipalText} keyboardType="number-pad" placeholder="260000" />
        </Field>
        <Field label="借りた日">
          <DateInput value={startDate} onChange={setStartDate} label="借りた日" />
        </Field>
        <Field label="利益のうち返す割合（%）">
          <ChipRow>
            {RATIOS.map((r) => (
              <Chip
                key={r}
                label={r === 50 ? '半分（50%）' : `${r}%`}
                selected={ratioPercent === r}
                onPress={() => setRatioText(String(r))}
              />
            ))}
          </ChipRow>
          <Input value={ratioText} onChangeText={setRatioText} keyboardType="number-pad" placeholder="50" />
        </Field>
        {investAccounts.length > 0 ? (
          <Field label="運用する口座（任意）">
            <ChipRow>
              <Chip label="なし" selected={accountId === null} onPress={() => setAccountId(null)} />
              {investAccounts.map((a) => (
                <Chip key={a.id} label={a.name} selected={accountId === a.id} onPress={() => setAccountId(a.id)} />
              ))}
            </ChipRow>
          </Field>
        ) : null}
        <Field label="メモ（利子の決め方など）">
          <Input value={note} onChangeText={setNote} placeholder="例：利子は未定" multiline />
        </Field>
        <Button title={existing ? '更新する' : '記録する'} onPress={save} />
        {existing ? <Button title="削除する" variant="danger" onPress={remove} /> : null}
      </Card>
    </Screen>
  );
}

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.strong]}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.strong]}>{value}</Text>
    </View>
  );
}

/** 1 か月分の利益・利子の入力。入力欄から離れたときに保存する */
function MonthRow({ loan, month }: { loan: Loan; month: string }) {
  const saved = loan.months.find((m) => m.month === month);
  const [profitText, setProfitText] = useState(saved ? String(saved.profit) : '');
  const [interestText, setInterestText] = useState(saved?.interest != null ? String(saved.interest) : '');

  const profit = parseAmount(profitText, { allowNegative: true });
  const interest = parseAmount(interestText);
  const due = monthDue({ profit: profit ?? 0, interest }, loan.shareRatio);

  function commit() {
    if (profit === null && interest === null) {
      if (saved) saveLoanMonth(loan.id, null, month);
      return;
    }
    const next: LoanMonth = { month, profit: profit ?? 0, interest };
    if (saved && saved.profit === next.profit && saved.interest === next.interest) return;
    saveLoanMonth(loan.id, next);
  }

  return (
    <View style={styles.month}>
      <Text style={styles.monthLabel}>{formatMonth(month)}</Text>
      <View style={styles.monthInputs}>
        <View style={styles.flex}>
          <Input
            value={profitText}
            onChangeText={setProfitText}
            onBlur={commit}
            keyboardType="numbers-and-punctuation"
            placeholder="利益"
            accessibilityLabel={`${formatMonth(month)}の利益`}
          />
        </View>
        <View style={styles.flex}>
          <Input
            value={interestText}
            onChangeText={setInterestText}
            onBlur={commit}
            keyboardType="number-pad"
            placeholder="利子（任意）"
            accessibilityLabel={`${formatMonth(month)}の利子`}
          />
        </View>
      </View>
      {profit !== null || interest !== null ? (
        <Text style={styles.hint}>
          {`返済の目安 ${formatYen(due.total)}（利益の ${Math.round(loan.shareRatio * 100)}% ${formatYen(due.share)}${
            due.interest > 0 ? ` ＋ 利子 ${formatYen(due.interest)}` : ''
          }）`}
        </Text>
      ) : null}
    </View>
  );
}

/** 借りたお金（収入として記録している入金）を、この借金につなぐ・はずす。つなぐと月の収入に入らなくなる */
function BorrowingSection({ loan }: { loan: Loan }) {
  const { transactions, allAccounts } = useData();
  const linked = borrowings(loan.id, transactions);
  const total = borrowedTotal(loan.id, transactions);
  const candidates = borrowingCandidates(loan.principal, transactions);
  const accountName = (id: string | null) => allAccounts.find((a) => a.id === id)?.name;

  return (
    <Card style={styles.card}>
      <SectionTitle title="借りたお金（収入につないだ記録）" />
      <Text style={styles.hint}>
        借りたお金が収入として記録されているときは、ここでつなぎます。つなぐと、その収入は月の収入に入らなくなります（口座の残高には入ったままです）。
      </Text>
      {linked.length === 0 ? <Empty message="まだつないでいません" /> : null}
      {linked.map((t) => (
        <View key={t.id} style={styles.repayment}>
          <View style={styles.flex}>
            <Text style={styles.repaymentTitle}>{`${formatDate(t.date)}　${formatYen(t.amount)}`}</Text>
            <Text style={styles.hint}>{[t.memo || null, accountName(t.accountId)].filter(Boolean).join('・')}</Text>
          </View>
          <TextLink title="はずす" onPress={() => setBorrowing(t.id, null)} />
        </View>
      ))}
      {linked.length > 0 ? (
        <Text style={styles.hint}>
          {total === loan.principal
            ? `つないだ合計 ${formatYen(total)}（借りた額と同じです）`
            : `つないだ合計 ${formatYen(total)}（借りた額 ${formatYen(loan.principal)}に対して${
                total > loan.principal
                  ? ' ' + formatYen(total - loan.principal) + ' 多い'
                  : ' あと ' + formatYen(loan.principal - total)
              }）`}
        </Text>
      ) : null}
      <Text style={styles.subTitle}>収入から選んでつなぐ</Text>
      {candidates.length === 0 ? <Empty message="つなげる収入がありません" /> : null}
      {candidates.map((t) => (
        <View key={t.id} style={styles.repayment}>
          <View style={styles.flex}>
            <Text style={styles.repaymentTitle}>{`${formatDate(t.date)}　${formatYen(t.amount)}`}</Text>
            <Text style={styles.hint}>
              {[t.amount === loan.principal ? '借りた額と同じ' : null, t.memo || null, accountName(t.accountId)]
                .filter(Boolean)
                .join('・')}
            </Text>
          </View>
          <TextLink title="つなぐ" onPress={() => setBorrowing(t.id, loan.id)} />
        </View>
      ))}
    </Card>
  );
}

/** 返済の記録：返した日・額・利子。口座を選ぶと、その口座の特別な支出（普段の収支に入れない）も作る */
function RepaymentSection({ loan }: { loan: Loan }) {
  const { accounts, today } = useData();
  const summary = loanSummary(loan);
  const [date, setDate] = useState(today);
  const [amountText, setAmountText] = useState('');
  const [interestText, setInterestText] = useState('');
  const [fromAccountId, setFromAccountId] = useState<string | null>(null);
  const sources = accounts.filter((a) => a.type !== 'credit');
  const repayments = [...loan.repayments].sort((a, b) => b.date.localeCompare(a.date));

  function record() {
    const amount = parseAmount(amountText);
    if (!amount) return notify('返した額を入力してください');
    const interest = parseAmount(interestText) ?? 0;
    if (interest > amount) return notify('利子は返した額より小さくしてください');
    recordLoanRepayment(loan.id, { date, amount, interest, fromAccountId });
    setAmountText('');
    setInterestText('');
  }

  async function remove(repaymentId: string, hasTx: boolean) {
    const ok = await confirmAsync(
      'この返済の記録を削除しますか？',
      hasTx ? '口座からの支払いとして記録した支出も消えます。' : undefined,
    );
    if (ok) deleteLoanRepayment(loan.id, repaymentId);
  }

  return (
    <Card style={styles.card}>
      <SectionTitle title="返済の記録" />
      {repayments.length === 0 ? <Empty message="まだ返済の記録がありません" /> : null}
      {repayments.map((r) => (
        <View key={r.id} style={styles.repayment}>
          <View style={styles.flex}>
            <Text style={styles.repaymentTitle}>{`${formatDate(r.date)}　${formatYen(r.amount)}`}</Text>
            {r.interest > 0 || r.txId ? (
              <Text style={styles.hint}>
                {[r.interest > 0 ? `うち利子 ${formatYen(r.interest)}` : null, r.txId ? '口座の支出も記録' : null]
                  .filter(Boolean)
                  .join('・')}
              </Text>
            ) : null}
          </View>
          <TextLink title="削除" onPress={() => remove(r.id, !!r.txId)} />
        </View>
      ))}
      <Text style={styles.subTitle}>返済を記録する</Text>
      {summary.shortfall > 0 ? (
        <TextLink
          title={`目安に対してまだ返していない ${formatYen(summary.shortfall)} を入れる`}
          onPress={() => setAmountText(String(summary.shortfall))}
        />
      ) : null}
      <DateInput value={date} onChange={setDate} label="返した日" />
      <Input
        value={amountText}
        onChangeText={setAmountText}
        keyboardType="number-pad"
        placeholder="返した額（利子込み）"
        accessibilityLabel="返した額"
      />
      <Input
        value={interestText}
        onChangeText={setInterestText}
        keyboardType="number-pad"
        placeholder="そのうち利子（任意）"
        accessibilityLabel="そのうち利子"
      />
      <Field label="口座からの支払いも記録する（特別な支出。普段の収支には入りません）">
        <ChipRow>
          <Chip label="記録しない" selected={fromAccountId === null} onPress={() => setFromAccountId(null)} />
          {sources.map((a) => (
            <Chip key={a.id} label={a.name} selected={fromAccountId === a.id} onPress={() => setFromAccountId(a.id)} />
          ))}
        </ChipRow>
      </Field>
      <Button title="返済を記録する" onPress={record} />
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { gap: spacing.sm },
  title: { fontSize: 15, fontWeight: '700', color: colors.text },
  subTitle: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  lineLabel: { flex: 1, fontSize: 13, color: colors.text },
  lineValue: { fontSize: 13, color: colors.text, fontVariant: ['tabular-nums'] },
  strong: { fontWeight: '700' },
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  repayment: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xs },
  repaymentTitle: { fontSize: 15, color: colors.text },
  month: { gap: 4, paddingVertical: spacing.xs },
  monthLabel: { fontSize: 13, fontWeight: '600', color: colors.text },
  monthInputs: { flexDirection: 'row', gap: spacing.sm },
});

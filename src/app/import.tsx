import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { importTransactions } from '@/data/repo';
import * as state from '@/data/state';
import {
  columnLabels,
  decodeCsv,
  detectColumns,
  detectFormat,
  guessAccount,
  latestBalance,
  matchStatement,
  parseCsv,
  readStatement,
  recordFixes,
  rowMemo,
  skipReason,
  suggestTransaction,
  unmatchedRecords,
  type ColumnMapping,
  type SkipReason,
  type StatementRow,
} from '@/lib/csvImport';
import { formatDate } from '@/lib/date';
import { isUnfilled, UNKNOWN_CATEGORY_ID } from '@/lib/defaults';
import { formatYen } from '@/lib/money';
import type { Account, TransactionInput, TransactionKind } from '@/types';
import { Button, Card, Chip, ChipRow, Empty, Field, Screen, Segmented, SectionTitle, TextLink } from '@/ui/components';
import { notify } from '@/ui/dialog';
import { colors, spacing } from '@/ui/theme';

interface Edit {
  include?: boolean;
  input?: TransactionInput;
}

interface Candidate {
  row: StatementRow;
  input: TransactionInput;
  include: boolean;
  duplicate: boolean;
  /** 取り込む口座の残高が動かない行（カード払い・ポイント）。最初は外す */
  skip: SkipReason | null;
  /** この行の取引を記録する口座（カード払いなら、そのカード） */
  own: Account;
}

/** カテゴリの並び：「あとで記入」→「不明」→ そのほか */
const rank = (id: string) => (isUnfilled(id) ? 0 : id === UNKNOWN_CATEGORY_ID ? 1 : 2);

const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/**
 * 銀行の入出金明細・カードの利用明細の CSV を取り込む画面。
 * 列は見出しから自動で見分け、1 行ずつ確認してから登録する（ファイルはブラウザの中だけで読む）。
 */
export default function ImportScreen() {
  const params = useLocalSearchParams<{ accountId?: string }>();
  const data = useData();
  const { accounts, categories, transactions, paymentMethods } = data;
  const targets = accounts.filter((a) => a.type === 'bank' || a.type === 'credit' || a.type === 'other');
  const [accountId, setAccountId] = useState<string | null>(targets.find((a) => a.id === params.accountId)?.id ?? null);
  const account = targets.find((a) => a.id === accountId) ?? null;
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [expanded, setExpanded] = useState<number | null>(null);
  const [useCsvBalance, setUseCsvBalance] = useState(true);
  const [recordDiff, setRecordDiff] = useState(false);
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [applyFixes, setApplyFixes] = useState(true);
  const [showColumns, setShowColumns] = useState(false);

  async function load(file: File) {
    try {
      const parsed = parseCsv(decodeCsv(await file.arrayBuffer()));
      if (parsed.length === 0) {
        notify('CSV を読み込めませんでした', '中身が空か、CSV ではないファイルです。');
        return;
      }
      const detected = detectColumns(parsed);
      setFileName(file.name);
      setRows(parsed);
      setMapping(detected);
      setEdits({});
      setExpanded(null);
      setShowColumns(false);
      // 口座をまだ選んでいなければ、CSV の形式に合う口座を選ぶ
      const detectedFormat = detectFormat(parsed, detected);
      const guessed = detectedFormat ? guessAccount(detectedFormat, targets) : null;
      if (!accountId && guessed) setAccountId(guessed.id);
    } catch {
      notify('CSV を読み込めませんでした', '銀行・カード会社の Web 明細からダウンロードした CSV を選んでください。');
    }
  }

  function chooseAccount(id: string) {
    setAccountId(id);
    setEdits({});
  }

  function changeMapping(patch: Partial<ColumnMapping>) {
    if (!mapping) return;
    setMapping({ ...mapping, ...patch });
    setEdits({});
    setExpanded(null);
  }

  const statement = mapping && account ? readStatement(rows, mapping, account.type) : [];
  const format = mapping ? detectFormat(rows, mapping) : null;
  // 選んだ口座と CSV の形式が合わなそうなとき、合う口座
  const suggestedAccount = format && account ? guessAccount(format, targets) : null;
  const otherAccount = suggestedAccount && suggestedAccount.id !== account?.id ? suggestedAccount : null;

  // アプリの記録と突き合わせ（同じ金額・向き、日付は ±3 日まで。1 つの取引は 1 行にだけ当てる）、画面で変えた内容を重ねる
  const matched = account ? matchStatement(statement, account.id, transactions) : new Map();
  const ctx = { accounts, categories, paymentMethods };
  const candidates: Candidate[] = account
    ? statement.map((row) => {
        const duplicate = matched.has(row.line);
        const skip = skipReason(row, account);
        const edit = edits[row.line];
        const input = edit?.input ?? suggestTransaction(row, account, ctx);
        const own = skip === 'card' ? (accounts.find((a) => a.id === input.accountId) ?? account) : account;
        return { row, input, include: edit?.include ?? (!duplicate && !skip), duplicate, skip, own };
      })
    : [];
  const selected = candidates.filter((c) => c.include);
  // 記録が足りていない分（アプリに無い行）と、明細に無いアプリの記録
  const missingOut = candidates.filter((c) => !c.duplicate && !c.skip && c.row.direction === 'out');
  const missingIn = candidates.filter((c) => !c.duplicate && !c.skip && c.row.direction === 'in');
  const skipped = candidates.filter((c) => c.skip && !c.duplicate);
  // 前の取り込みで足りなかった記録を直す（相手・店名をメモに足す、カード払い・ポイントの記録を移す・消す）
  const fixes = account ? recordFixes(statement, account, matched, transactions, ctx) : [];
  const fixOptions = applyFixes
    ? fixes.map((f) => ({ id: f.tx.id, patch: f.action === 'remove' ? null : f.patch }))
    : [];
  const memoFixes = fixes.filter((f) => f.action === 'memo').length;
  const movedFixes = fixes.filter((f) => f.action === 'move').length;
  const removedFixes = fixes.filter((f) => f.action === 'remove').length;
  const unfilledCount = selected.filter((c) => c.input.kind !== 'transfer' && isUnfilled(c.input.categoryId)).length;
  const extra = account ? unmatchedRecords(statement, account.id, transactions, matched) : [];
  const sum = (list: Candidate[]) => list.reduce((total, c) => total + c.row.amount, 0);

  // CSV の残高：その日の時点の残高として合わせる（今の残高の基準日より新しいときだけ）
  const csvBalance = latestBalance(statement);
  const canUseBalance =
    !!account && !!csvBalance && (!account.balanceCheckedAt || csvBalance.date >= account.balanceCheckedAt);
  // 取り込んだあとの記録で、CSV の日付の時点の残高はいくらになるか（CSV の残高との差 ＝ 記録が足りない分）
  let balanceDiff = 0;
  if (account && canUseBalance) {
    const appData: state.AppData = {
      accounts: data.allAccounts,
      paymentMethods: data.allPaymentMethods,
      categories,
      transactions,
      budgets: data.budgets,
      goals: data.goals,
      settings: data.settings,
    };
    const simulated = state.importTransactions(
      appData,
      account.id,
      selected.map((c) => c.input),
      { balance: null, fixes: fixOptions },
    );
    balanceDiff = csvBalance!.balance - state.expectedBalanceAt(simulated, account.id, csvBalance!.date, null);
  }
  const willSetBalance = canUseBalance && useCsvBalance;

  function edit(line: number, patch: Edit) {
    setEdits((prev) => ({ ...prev, [line]: { ...prev[line], ...patch } }));
  }

  const canRun = selected.length > 0 || willSetBalance || fixOptions.length > 0;

  function run() {
    if (!account || !canRun) return;
    importTransactions(
      account.id,
      selected.map((c) => c.input),
      {
        balance: willSetBalance ? { amount: csvBalance!.balance, date: csvBalance!.date } : null,
        recordDiff: willSetBalance && recordDiff && balanceDiff !== 0 ? { categoryId: UNKNOWN_CATEGORY_ID } : null,
        fixes: fixOptions,
      },
    );
    notify(
      selected.length > 0 || fixOptions.length === 0
        ? `${selected.length} 件を取り込みました${fixOptions.length > 0 ? `（記録 ${fixOptions.length} 件を直しました）` : ''}`
        : `記録 ${fixOptions.length} 件を直しました`,
      willSetBalance
        ? `${account.name}の残高を ${short(csvBalance!.date)} 時点の ${formatYen(csvBalance!.balance)} に合わせました。`
        : `${account.name}の残高が実際と合っているか、ホームの「やること」で確認してください。`,
    );
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  const labels = mapping ? columnLabels(rows, mapping) : [];
  const split = mapping ? mapping.withdrawal !== null || mapping.deposit !== null : false;

  return (
    <Screen>
      <Stack.Screen options={{ title: '明細の取り込み（CSV）' }} />
      <Card>
        <Text style={styles.hint}>
          ネットバンキングの入出金明細や、カード会社の Web 明細からダウンロードした CSV
          を取り込みます。ファイルはこのブラウザの中だけで読み、どこにも送りません。
        </Text>
        <Field label="取り込む口座">
          {targets.length === 0 ? (
            <Text style={styles.hint}>先に資産タブで銀行やクレジットカードの口座を追加してください。</Text>
          ) : (
            <ChipRow>
              {targets.map((a) => (
                <Chip key={a.id} label={a.name} selected={a.id === accountId} onPress={() => chooseAccount(a.id)} />
              ))}
            </ChipRow>
          )}
        </Field>
        <Button
          title={fileName ? `別の CSV を選ぶ（今：${fileName}）` : 'CSV ファイルを選ぶ'}
          variant={fileName ? 'secondary' : 'primary'}
          onPress={() => fileInput.current?.click()}
        />
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv,text/plain"
          aria-label="明細の CSV ファイル"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) load(file);
          }}
        />
        {mapping ? (
          <View style={styles.rowMain}>
            <Text style={[styles.hint, styles.flex]}>
              {format ? `「${format.name}」として読み取りました。` : '見出しから列を読み取りました。'}
            </Text>
            <TextLink
              title={showColumns ? '列の設定を閉じる' : '読み取りがおかしいとき'}
              onPress={() => setShowColumns(!showColumns)}
            />
          </View>
        ) : null}
        {otherAccount ? (
          <View style={styles.extra}>
            <Text style={styles.warn}>
              この CSV は{format!.name}のようです。取り込む口座は「{otherAccount.name}」ではありませんか？
            </Text>
            <ChipRow>
              <Chip
                label={`${otherAccount.name}に取り込む`}
                selected={false}
                onPress={() => chooseAccount(otherAccount.id)}
              />
            </ChipRow>
          </View>
        ) : null}
      </Card>

      {mapping && (showColumns || (account && statement.length === 0)) ? (
        <Card>
          <SectionTitle title="列の確認" />
          <Text style={styles.hint}>
            {statement.length === 0
              ? 'この CSV の形式は、まだ自動で読み取れません。日付と金額の列を選んでください。'
              : '見出しから自動で選んでいます。明細の日付や金額がおかしいときは、ここで列を選び直してください。'}
          </Text>
          <ColumnChooser
            label="日付"
            labels={labels}
            value={mapping.date}
            onChange={(date) => changeMapping({ date })}
          />
          <ColumnChooser
            label="内容（店名・摘要）"
            labels={labels}
            value={mapping.description}
            onChange={(description) => changeMapping({ description })}
          />
          <ColumnChooser
            label="相手・店名（任意）"
            labels={labels}
            value={mapping.counterparty}
            optional
            onChange={(counterparty) => changeMapping({ counterparty })}
          />
          <Segmented
            options={[
              { value: 'one', label: '金額が 1 列' },
              { value: 'split', label: '出金・入金が別の列' },
            ]}
            value={split ? 'split' : 'one'}
            onChange={(v) =>
              v === 'split'
                ? changeMapping({ withdrawal: mapping.amount ?? 0, deposit: null, amount: null })
                : changeMapping({ amount: mapping.withdrawal ?? 0, withdrawal: null, deposit: null })
            }
          />
          {split ? (
            <>
              <ColumnChooser
                label="出金"
                labels={labels}
                value={mapping.withdrawal}
                onChange={(withdrawal) => changeMapping({ withdrawal })}
              />
              <ColumnChooser
                label="入金"
                labels={labels}
                value={mapping.deposit}
                onChange={(deposit) => changeMapping({ deposit })}
              />
            </>
          ) : (
            <ColumnChooser
              label={account?.type === 'credit' ? '利用金額' : '金額（マイナスが出金）'}
              labels={labels}
              value={mapping.amount}
              onChange={(amount) => changeMapping({ amount })}
            />
          )}
          <ColumnChooser
            label="残高（任意）"
            labels={labels}
            value={mapping.balance}
            optional
            onChange={(balance) => changeMapping({ balance })}
          />
          <ColumnChooser
            label="取引方法（任意。カード払い・ポイントを見分ける）"
            labels={labels}
            value={mapping.method}
            optional
            onChange={(method) => changeMapping({ method })}
          />
        </Card>
      ) : null}

      {mapping && !account ? <Empty message="取り込む口座を選んでください" /> : null}

      {mapping && account && candidates.length > 0 ? (
        <Card>
          <SectionTitle title="アプリの記録との突き合わせ" />
          <Text style={styles.summary}>
            {missingOut.length === 0
              ? '明細の支出は、すべてアプリに記録されています'
              : `アプリに記録の無い支出 ${missingOut.length} 件・${formatYen(sum(missingOut))}`}
          </Text>
          {missingIn.length > 0 ? (
            <Text style={styles.summary}>
              アプリに記録の無い入金 {missingIn.length} 件・{formatYen(sum(missingIn))}
            </Text>
          ) : null}
          {missingOut.length > 0 ? (
            <Text style={styles.hint}>
              店名からわかるものはカテゴリを選んであり、わからないものは「あとで記入」になっています。今わかるものは下の一覧の「変更」で選べます。
              {unfilledCount > 0
                ? `「あとで記入」の ${unfilledCount} 件は、取り込んだあとホームの「やること」からまとめて記入できます。`
                : ''}
            </Text>
          ) : null}
          {skipped.length > 0 ? (
            <Text style={styles.hint}>
              {[
                skipped.some((c) => c.skip === 'card')
                  ? `カードで払った ${skipped.filter((c) => c.skip === 'card').length} 件`
                  : null,
                skipped.some((c) => c.skip === 'point')
                  ? `ポイントの ${skipped.filter((c) => c.skip === 'point').length} 件`
                  : null,
              ]
                .filter(Boolean)
                .join('・')}
              {skipped.some((c) => c.skip !== 'charge')
                ? `は、${account.name}のお金の残高が動かないので最初から外しています。`
                : ''}
              {skipped.some((c) => c.skip === 'charge')
                ? `チャージ ${skipped.filter((c) => c.skip === 'charge').length} 件は、どこからチャージしたかを資金移動で入力する前提で外しています（「取り込む」を押すと資金移動として記録します）。`
                : ''}
              {skipped.some((c) => c.skip === 'card')
                ? skipped.some((c) => c.skip === 'card' && c.own.id !== account.id)
                  ? 'カードの分は、カードの明細を取り込むか、下の一覧で「取り込む」を押すとカードの支出として記録します。'
                  : 'カードの分を記録するときは、資産タブでそのクレジットカードを追加してから取り込み直すか、カードの明細を取り込んでください。'
                : ''}
            </Text>
          ) : null}
          {fixes.length > 0 ? (
            <View style={styles.extra}>
              <ChipRow>
                <Chip
                  label={`前に取り込んだ記録 ${fixes.length} 件を直す`}
                  selected={applyFixes}
                  onPress={() => setApplyFixes(!applyFixes)}
                />
              </ChipRow>
              {[
                memoFixes > 0
                  ? `・${memoFixes} 件のメモに相手・店名を足す（「不明」は店名からカテゴリを選び、わからなければ「あとで記入」にする）`
                  : null,
                movedFixes > 0 ? `・カードで払った ${movedFixes} 件を、そのカードの支出に移す` : null,
                removedFixes > 0
                  ? `・カード払い・ポイント・チャージの分として入った ${removedFixes} 件を消す（カード払い・ポイントは${account.name}の残高を動かさず、チャージは資金移動で入力するので、消すと残高の計算が正しくなります）`
                  : null,
              ]
                .filter(Boolean)
                .map((line) => (
                  <Text key={line} style={styles.extraRow}>
                    {line}
                  </Text>
                ))}
              <Text style={styles.hint}>この明細の内容で直します。手で入れた記録は変えません。</Text>
            </View>
          ) : null}
          {extra.length > 0 ? (
            <View style={styles.extra}>
              <View style={styles.rowMain}>
                <Text style={[styles.summary, styles.flex]}>明細に無いアプリの記録 {extra.length} 件</Text>
                <TextLink title={showUnmatched ? '閉じる' : '見る'} onPress={() => setShowUnmatched(!showUnmatched)} />
              </View>
              {showUnmatched ? (
                <>
                  <Text style={styles.hint}>
                    明細の期間にあるのに、明細のどの行にも当たらなかった記録です。二重に記録していないか、口座や金額が違っていないか確かめてください（現金で払ったものなど、明細に出ないものもあります）。
                  </Text>
                  {extra.map((t) => (
                    <Text key={t.id} style={styles.extraRow}>
                      {formatDate(t.date)}　
                      {t.memo || categories.find((c) => c.id === t.categoryId)?.name || '（メモなし）'}　
                      {formatYen(t.amount)}
                    </Text>
                  ))}
                </>
              ) : null}
            </View>
          ) : null}
        </Card>
      ) : null}

      {mapping && account ? (
        <Card>
          <SectionTitle title={`明細 ${candidates.length} 件（取り込む ${selected.length} 件）`} />
          {candidates.length === 0 ? (
            <Empty message="日付と金額が読み取れる行がありません。列を選び直してください" />
          ) : null}
          {candidates.some((c) => c.duplicate) ? (
            <Text style={styles.hint}>
              「登録済み」は、同じ金額の取引（日付は 3
              日までのずれ）がこの口座にすでにある行です（手入力のレシートやカードの自動引き落とし）。最初から外しています。
            </Text>
          ) : null}
          {candidates.map((c) => (
            <CandidateRow
              key={c.row.line}
              candidate={c}
              account={c.own}
              expanded={expanded === c.row.line}
              onToggle={() => edit(c.row.line, { include: !c.include })}
              onExpand={() => setExpanded(expanded === c.row.line ? null : c.row.line)}
              onChange={(input) => edit(c.row.line, { input, include: true })}
            />
          ))}
        </Card>
      ) : null}

      {mapping && account && candidates.length > 0 ? (
        <Card>
          {canUseBalance ? (
            <View style={styles.balance}>
              <ChipRow>
                <Chip
                  label={`残高を CSV の ${formatYen(csvBalance!.balance)}（${short(csvBalance!.date)} 時点）に合わせる`}
                  selected={useCsvBalance}
                  onPress={() => setUseCsvBalance(!useCsvBalance)}
                />
              </ChipRow>
              {useCsvBalance ? (
                <Text style={styles.hint}>
                  {short(csvBalance!.date)} をこの口座の残高の基準日にします（それより後のアプリの取引は足します）。
                  {balanceDiff === 0
                    ? '取り込んだあとの記録は CSV の残高と合っています。'
                    : `取り込んだあとも、記録は CSV の残高より ${formatYen(Math.abs(balanceDiff))} ${balanceDiff < 0 ? '多い（記録していない支出がある）' : '少ない（記録していない入金がある）'}です。`}
                </Text>
              ) : null}
              {useCsvBalance && balanceDiff !== 0 ? (
                <ChipRow>
                  <Chip
                    label={`差額 ${formatYen(Math.abs(balanceDiff))} を「不明」の${balanceDiff < 0 ? '支出' : '収入'}として記録`}
                    selected={recordDiff}
                    onPress={() => setRecordDiff(!recordDiff)}
                  />
                </ChipRow>
              ) : null}
            </View>
          ) : csvBalance && account.balanceCheckedAt ? (
            <Text style={styles.hint}>
              CSV の残高（{short(csvBalance.date)} 時点）は、{account.name}の残高を入力した日（
              {short(account.balanceCheckedAt)}）より前なので使いません。
            </Text>
          ) : (
            <Text style={styles.hint}>
              取り込んだあと、{account.name}の残高が実際と合っているか確認してください（ホームの「やること」に出ます）。
            </Text>
          )}
          <Button
            title={
              selected.length > 0
                ? `${selected.length} 件を取り込む`
                : fixOptions.length > 0
                  ? '記録を直す'
                  : willSetBalance
                    ? '残高だけ合わせる'
                    : '0 件を取り込む'
            }
            onPress={run}
            disabled={!canRun}
          />
        </Card>
      ) : null}
    </Screen>
  );
}

function ColumnChooser({
  label,
  labels,
  value,
  optional = false,
  onChange,
}: {
  label: string;
  labels: string[];
  value: number | null;
  optional?: boolean;
  onChange: (value: number | null) => void;
}) {
  return (
    <Field label={label}>
      <ChipRow>
        {optional ? <Chip label="なし" selected={value === null} onPress={() => onChange(null)} /> : null}
        {labels.map((name, i) => (
          <Chip key={i} label={name} selected={value === i} onPress={() => onChange(i)} />
        ))}
      </ChipRow>
    </Field>
  );
}

function CandidateRow({
  candidate,
  account,
  expanded,
  onToggle,
  onExpand,
  onChange,
}: {
  candidate: Candidate;
  account: Account;
  expanded: boolean;
  onToggle: () => void;
  onExpand: () => void;
  onChange: (input: TransactionInput) => void;
}) {
  const { accounts, categories } = useData();
  const { row, input, include, duplicate, skip } = candidate;
  const other = input.kind === 'transfer' ? (row.direction === 'out' ? input.toAccountId : input.accountId) : null;
  const otherName = accounts.find((a) => a.id === other)?.name;
  const plan =
    input.kind === 'transfer'
      ? `資金移動 ${row.direction === 'out' ? '→' : '←'} ${otherName ?? '口座を選んでください'}`
      : `${input.kind === 'expense' ? '支出' : '収入'}${skip === 'card' && account.type === 'credit' ? `（${account.name}）` : ''}・${categories.find((c) => c.id === input.categoryId)?.name ?? '未分類'}`;
  const skipLabel =
    skip === 'card' ? 'カード払い・' : skip === 'point' ? 'ポイント・' : skip === 'charge' ? 'チャージ・' : '';
  const kinds: TransactionKind[] = row.direction === 'out' ? ['expense', 'transfer'] : ['income', 'transfer'];
  const others = accounts.filter((a) => a.id !== account.id);

  function setKind(kind: TransactionKind) {
    if (kind === 'transfer') {
      const first = others.find((a) => a.type === 'cash') ?? others[0] ?? null;
      setOther(first?.id ?? null, { ...input, kind, categoryId: null });
    } else {
      const category = categories.find((c) => c.kind === kind);
      onChange({ ...input, kind, accountId: account.id, toAccountId: null, categoryId: category?.id ?? null });
    }
  }

  function setOther(id: string | null, base = input) {
    onChange(
      row.direction === 'out'
        ? { ...base, accountId: account.id, toAccountId: id }
        : { ...base, accountId: id, toAccountId: account.id },
    );
  }

  return (
    <View style={[styles.row, !include && styles.excluded]}>
      <View style={styles.rowMain}>
        <Text style={styles.date}>{short(row.date)}</Text>
        <Text style={styles.description} numberOfLines={1}>
          {rowMemo(row) || '（内容なし）'}
        </Text>
        <Text style={[styles.amount, { color: row.direction === 'out' ? colors.expense : colors.income }]}>
          {row.direction === 'out' ? '−' : '＋'}
          {formatYen(row.amount)}
        </Text>
      </View>
      <View style={styles.rowMain}>
        <Text style={styles.plan} numberOfLines={1}>
          {duplicate ? '登録済み・' : ''}
          {skipLabel}
          {include ? plan : '取り込まない'}
        </Text>
        <TextLink title={include ? '外す' : '取り込む'} onPress={onToggle} />
        <TextLink title={expanded ? '閉じる' : '変更'} onPress={onExpand} />
      </View>
      {expanded ? (
        <View style={styles.editor}>
          <Segmented
            options={kinds.map((k) => ({
              value: k,
              label: k === 'expense' ? '支出' : k === 'income' ? '収入' : '資金移動',
            }))}
            value={input.kind}
            onChange={setKind}
          />
          {input.kind === 'transfer' ? (
            <ChipRow>
              {others.map((a) => (
                <Chip
                  key={a.id}
                  label={`${row.direction === 'out' ? '→' : '←'} ${a.name}`}
                  selected={a.id === other}
                  onPress={() => setOther(a.id)}
                />
              ))}
            </ChipRow>
          ) : (
            <ChipRow>
              {categories
                .filter((c) => c.kind === input.kind)
                // 「あとで記入」「不明」を先頭に
                .sort((a, b) => rank(a.id) - rank(b.id))
                .map((c) => (
                  <Chip
                    key={c.id}
                    label={c.name}
                    icon={c.icon}
                    color={c.color}
                    selected={c.id === input.categoryId}
                    onPress={() => onChange({ ...input, categoryId: c.id })}
                  />
                ))}
            </ChipRow>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  warn: { fontSize: 13, color: colors.expense, lineHeight: 19 },
  summary: { fontSize: 14, fontWeight: '600', color: colors.text },
  flex: { flex: 1, minWidth: 0 },
  extra: { gap: spacing.xs },
  extraRow: { fontSize: 12, color: colors.text },
  balance: { gap: spacing.sm },
  row: {
    gap: 4,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  excluded: { opacity: 0.5 },
  rowMain: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  date: { fontSize: 13, color: colors.subText, width: 40 },
  description: { flex: 1, minWidth: 0, fontSize: 14, color: colors.text },
  amount: { fontSize: 14, fontWeight: '700' },
  plan: { flex: 1, minWidth: 0, fontSize: 12, color: colors.subText, paddingLeft: 48 },
  editor: { gap: spacing.sm, paddingTop: spacing.xs },
});

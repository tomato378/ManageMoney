import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { importTransactions, saveAccount } from '@/data/repo';
import * as state from '@/data/state';
import {
  columnLabels,
  decodeCsv,
  detectColumns,
  detectFormat,
  findDuplicate,
  findLinked,
  guessAccount,
  MATCH_TOLERANCE_DAYS,
  latestBalance,
  matchStatement,
  mergedTransfer,
  parseCsv,
  readStatement,
  recordFixes,
  importKeyOf,
  skipReason,
  checkCardPayment,
  missingCardAccounts,
  NEW_CARD_PREFIX,
  groupReimbursement,
  feeRefundLines,
  statementTotal,
  suggestTransaction,
  unmatchedRecords,
  type ColumnMapping,
  type LinkedRecord,
  type SkipReason,
  type StatementRow,
} from '@/lib/csvImport';
import { reimbursedAdvanceIds } from '@/lib/advance';
import { balanceDeltas } from '@/lib/calc';
import { formatDate } from '@/lib/date';
import { DEFAULT_SPECIAL_THRESHOLD, isUnfilled, UNKNOWN_CATEGORY_ID } from '@/lib/defaults';
import { formatYen } from '@/lib/money';
import type { Account, Transaction, TransactionInput, TransactionKind } from '@/types';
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
  /** 同じお金のほかの口座の記録（まとめる・付け替える）。あれば新しい記録は作らない（merge は資金移動にまとめる） */
  link: LinkedRecord | null;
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
  const { accounts, categories, transactions, paymentMethods, subscriptions } = data;
  const targets = accounts.filter((a) => a.type === 'bank' || a.type === 'credit' || a.type === 'other');
  const [accountId, setAccountId] = useState<string | null>(targets.find((a) => a.id === params.accountId)?.id ?? null);
  const account = targets.find((a) => a.id === accountId) ?? null;
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [expanded, setExpanded] = useState<number | null>(null);
  // CSV の残高に合わせるか（null は既定：CSV が基準日より新しければ合わせる、古ければ合わせない）
  const [csvChoice, setCsvChoice] = useState<boolean | null>(null);
  const [recordDiff, setRecordDiff] = useState(false);
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [applyFixes, setApplyFixes] = useState(true);
  const [showColumns, setShowColumns] = useState(false);
  const [applyPriceUpdates, setApplyPriceUpdates] = useState(true);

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
      setCsvChoice(null);
      setCsvChoice(null);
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

  /** クレジットカードの口座を作って、取り込む口座にする（カードの明細を取り込みたいのに、カードの口座が無いとき） */
  function createCardAccount(name: string) {
    const id = state.newId();
    const sortOrder = Math.max(0, ...accounts.map((a) => a.sortOrder)) + 1;
    saveAccount({ id, name, type: 'credit', balance: 0, sortOrder, archived: false });
    chooseAccount(id);
  }

  function chooseAccount(id: string) {
    setAccountId(id);
    setEdits({});
    setCsvChoice(null);
  }

  function changeMapping(patch: Partial<ColumnMapping>) {
    if (!mapping) return;
    setMapping({ ...mapping, ...patch });
    setEdits({});
    setCsvChoice(null);
    setExpanded(null);
  }

  const statement = mapping && account ? readStatement(rows, mapping, account.type) : [];
  const format = mapping ? detectFormat(rows, mapping) : null;
  // 選んだ口座と CSV の形式が合わなそうなとき、合う口座
  const suggestedAccount = format && account ? guessAccount(format, targets) : null;
  const otherAccount = suggestedAccount && suggestedAccount.id !== account?.id ? suggestedAccount : null;
  // カードの明細なのに、取り込めるカードの口座が無い（または銀行を選んでいる）とき：その場でカードの口座を作れる
  const hasCard = targets.some((a) => a.type === 'credit');
  const cardFormat = format?.accountTypes.includes('credit') ? format : null;
  const needCard = !!cardFormat && !otherAccount && account?.type !== 'credit' && !suggestedAccount;
  const newCardName = cardFormat?.newAccountName ?? 'クレジットカード';

  // アプリの記録と突き合わせ（同じ金額・向き、日付は ±3 日まで。1 つの取引は 1 行にだけ当てる）、画面で変えた内容を重ねる
  const matched = account ? matchStatement(statement, account.id, transactions) : new Map();
  const specialThreshold = data.settings.specialThreshold ?? DEFAULT_SPECIAL_THRESHOLD;
  // 銀行の明細のクレジット支払いで、アプリにまだ無いカードの口座（取り込むときに作る）
  const newCards = account ? missingCardAccounts(statement, account, accounts) : [];
  const ctx = { accounts: [...accounts, ...newCards], categories, paymentMethods, transactions };
  // 1 つの記録は 1 行にだけ当てる（突き合わせで当たった記録・ほかの行でまとめた記録は使わない）
  const used = new Set<string>([...matched.values()].map((t) => t.id));
  const feeRefunds = feeRefundLines(statement);
  // まとめて返してもらった入金でつないだ立替（1 つの立替は 1 行にだけつなぐ）
  const usedAdvances = new Set<string>();
  const candidates: Candidate[] = account
    ? statement.map((row) => {
        const skip = skipReason(row, account, feeRefunds);
        const edit = edits[row.line];
        const suggested = suggestTransaction(row, account, ctx);
        const own = skip === 'card' ? (accounts.find((a) => a.id === suggested.accountId) ?? account) : account;
        let duplicate = matched.has(row.line);
        // カードで払った分は、カードの口座にもう記録があるか（カードの明細から取り込んだ・手で入れた）
        if (!duplicate && skip === 'card' && own.id !== account.id) {
          const hit = findDuplicate(row, own.id, transactions, used, MATCH_TOLERANCE_DAYS);
          if (hit) {
            duplicate = true;
            used.add(hit.id);
          }
        }
        let link = !duplicate && !skip ? findLinked(row, account, transactions, accounts, used) : null;
        if (link) used.add(link.tx.id);
        let input =
          edit?.input ?? (link?.mode === 'merge' ? mergedTransfer(suggested, row, account, link.tx) : suggested);
        // 「変更」で内容を変えたら、付け替えはやめて新しい記録にする（まとめる相手の口座との資金移動のままなら、まとめる）
        if (edit?.input && link) {
          const stillMerged =
            link.mode === 'merge' &&
            input.kind === 'transfer' &&
            (input.accountId === link.tx.accountId || input.toAccountId === link.tx.accountId);
          if (!stillMerged) link = null;
        }
        if (!edit?.input && (link?.mode === 'relink' || link?.mode === 'recurring')) input = suggested;
        // 大学朝食などの立替を、まとめて返してもらった入金（受け取った額と立替の合計が同じ）
        if (!edit?.input && !duplicate && !skip && !link) {
          const grouped = groupReimbursement(row, input, transactions, usedAdvances);
          if (grouped) {
            input = grouped;
            reimbursedAdvanceIds(grouped).forEach((id) => usedAdvances.add(id));
          }
        }
        if (edit?.input && link?.mode === 'recurring') link = null;
        // カードで払った分は、カードの口座が見つかれば最初から取り込む（カードの支出として記録する）
        const cardFound = skip === 'card' && own.id !== account.id;
        const include = edit?.include ?? (!duplicate && (!skip || cardFound));
        return { row, input, include, duplicate, skip, own, link };
      })
    : [];
  const selected = candidates.filter((c) => c.include);
  // 新しく作る記録（付け替えるだけの行は作らない）と、まとめる・付け替えるほかの口座の記録
  const created = selected.filter((c) => c.link?.mode !== 'relink' && c.link?.mode !== 'recurring');
  const linkOptions = selected.flatMap((c) =>
    c.link
      ? [
          c.link.mode === 'merge'
            ? { id: c.link.tx.id, patch: null }
            : c.link.mode === 'recurring'
              ? { id: c.link.tx.id, patch: { amount: c.row.amount, importKey: importKeyOf(account!.id, c.row) } }
              : {
                  id: c.link.tx.id,
                  patch: { accountId: account!.id, paymentMethodId: null, importKey: importKeyOf(account!.id, c.row) },
                },
        ]
      : [],
  );
  const merged = selected.filter((c) => c.link?.mode === 'merge').length;
  const relinked = selected.filter((c) => c.link?.mode === 'relink').length;
  // 定期の支払いの記録で金額が違うもの：記録の金額を明細に合わせ、これからの金額も変える（いちばん新しい行の金額）
  const repriced = selected.filter((c) => c.link?.mode === 'recurring');
  const priceUpdates = [
    ...new Map(
      [...repriced]
        .sort((a, b) => a.row.date.localeCompare(b.row.date))
        .map((c) => [c.link!.tx.recurring!.subscriptionId, c.row.amount] as const),
    ),
  ]
    .map(([id, amount]) => ({ id, sub: subscriptions.find((s) => s.id === id), amount }))
    .filter((u) => u.sub && u.sub.amount !== u.amount);
  // 記録が足りていない分（アプリに無い行）と、明細に無いアプリの記録
  const missingOut = candidates.filter((c) => !c.duplicate && !c.skip && !c.link && c.row.direction === 'out');
  const missingIn = candidates.filter((c) => !c.duplicate && !c.skip && !c.link && c.row.direction === 'in');
  const skipped = candidates.filter((c) => c.skip && !c.duplicate);
  const cardRows = skipped.filter((c) => c.skip === 'card' && c.own.id !== account?.id);
  const cardNames = [...new Set(cardRows.map((c) => c.own.name))].join('・');
  const otherSkipped = skipped.filter((c) => !cardRows.includes(c));
  // 明細に書かれた請求額と、読み取った行の合計（カードの明細。読み漏れの確認）
  const total = mapping && account?.type === 'credit' ? statementTotal(rows, mapping) : null;
  const readTotal = statement.reduce((t, r) => t + (r.direction === 'out' ? r.amount : -r.amount), 0);
  // カードの明細の合計と、銀行の明細から取り込んだクレジット支払い（銀行 → このカード）
  const paymentCheck = account ? checkCardPayment(statement, total, account, transactions, data.allAccounts) : null;
  const fromName = (t: Transaction | null) => data.allAccounts.find((a) => a.id === t?.accountId)?.name ?? '銀行';
  // 前の取り込みで足りなかった記録を直す（相手・店名をメモに足す、カード払い・ポイントの記録を移す・消す）
  const fixes = account ? recordFixes(statement, account, matched, transactions, ctx) : [];
  // 取り込む行（と、記録を直してクレジット支払いにするもの）で使う、新しく作るカードの口座
  const usedNewCards = newCards.filter(
    (card) =>
      created.some((c) => c.input.toAccountId === card.id || c.input.accountId === card.id) ||
      (applyFixes && fixes.some((f) => f.patch.toAccountId === card.id)),
  );
  // 特別な支出・収入の候補（大きい額の支出・収入）
  const bigRows = selected.filter(
    (c) =>
      !c.link &&
      (c.input.kind === 'expense' || c.input.kind === 'income') &&
      !c.input.reimbursement &&
      (c.input.special || c.row.amount >= specialThreshold),
  );
  const cardPayments = created.filter(
    (c) =>
      c.input.kind === 'transfer' &&
      c.row.direction === 'out' &&
      account?.type !== 'credit' &&
      ctx.accounts.find((a) => a.id === c.input.toAccountId)?.type === 'credit',
  );
  const fixOptions = [
    ...(applyFixes ? fixes.map((f) => ({ id: f.tx.id, patch: f.action === 'remove' ? null : f.patch })) : []),
    ...linkOptions,
  ];
  const memoFixes = fixes.filter((f) => f.action === 'memo').length;
  const ruleFixes = [...new Set(fixes.filter((f) => f.action === 'rule').map((f) => f.patch.memo ?? f.tx.memo))];
  const ruleFixCount = fixes.filter((f) => f.action === 'rule').length;
  const movedFixes = fixes.filter((f) => f.action === 'move').length;
  const feeFixes = fixes.filter((f) => f.action === 'remove' && feeRefunds.has(f.row.line)).length;
  const removedFixes = fixes.filter((f) => f.action === 'remove').length - feeFixes;
  const markFixes = fixes.filter((f) => f.action === 'mark').length;
  // 支出・収入として入ったことら送金を、資金移動に直す
  const transferFixes = fixes.filter((f) => f.action === 'transfer');
  const transferFixNames = [
    ...new Set(
      transferFixes.map((f) => {
        const other = f.patch.accountId === account?.id ? f.patch.toAccountId : f.patch.accountId;
        return ctx.accounts.find((a) => a.id === other)?.name ?? '?';
      }),
    ),
  ];
  // 支出として入ったカードの請求を、クレジット支払いに直す
  const cardFixes = fixes.filter((f) => f.action === 'card');
  const cardFixNames = [
    ...new Set(cardFixes.map((f) => ctx.accounts.find((a) => a.id === f.patch.toAccountId)?.name ?? 'カード')),
  ];
  const unfilledCount = created.filter((c) => c.input.kind !== 'transfer' && isUnfilled(c.input.categoryId)).length;
  // まとめる・付け替える・金額を直す記録は、明細の行に当たったものとして数える
  const linkedIds = new Set(candidates.flatMap((c) => (c.link ? [c.link.tx.id] : [])));
  const extra = account
    ? unmatchedRecords(statement, account.id, transactions, matched).filter((t) => !linkedIds.has(t.id))
    : [];
  const sum = (list: Candidate[]) => list.reduce((total, c) => total + c.row.amount, 0);

  // CSV の残高：その日の時点の残高として合わせる。
  // 口座の基準日（残高を入力・確認した日）より古い CSV なら、記録と比べて、選んだときだけ合わせ直す（基準日を CSV の日付に戻す）
  const csvBalance = latestBalance(statement);
  const canUseBalance = !!account && !!csvBalance;
  const olderCsv = canUseBalance && !!account.balanceCheckedAt && csvBalance.date < account.balanceCheckedAt;
  const useCsvBalance = csvChoice ?? !olderCsv;
  // 取り込んだあとの記録で、CSV の日付の時点の残高はいくらになるか（CSV の残高との差 ＝ 記録が足りない分）
  let balanceDiff = 0;
  // 古い CSV に合わせ直すとき：CSV の日付より後のアプリの取引の件数と、合わせ直したあとの今の残高
  let laterCount = 0;
  let rebasedBalance = 0;
  if (account && canUseBalance) {
    const appData: state.AppData = {
      accounts: data.allAccounts,
      paymentMethods: data.allPaymentMethods,
      categories,
      transactions,
      budgets: data.budgets,
      goals: data.goals,
      subscriptions: data.subscriptions,
      loans: data.loans,
      reserves: data.reserves,
      settings: data.settings,
    };
    const simulated = state.importTransactions(
      appData,
      account.id,
      created.map((c) => c.input),
      { balance: null, fixes: fixOptions, newAccounts: usedNewCards },
    );
    balanceDiff = csvBalance!.balance - state.expectedBalanceAt(simulated, account.id, csvBalance!.date, null);
    if (olderCsv) {
      laterCount = simulated.transactions.filter(
        (t) => t.date > csvBalance!.date && balanceDeltas(t)[account.id] !== undefined,
      ).length;
      const rebased = state.confirmBalance(simulated, account.id, csvBalance!.balance, csvBalance!.date);
      rebasedBalance = rebased.accounts.find((a) => a.id === account.id)?.balance ?? 0;
    }
  }
  const willSetBalance = canUseBalance && useCsvBalance;

  function edit(line: number, patch: Edit) {
    setEdits((prev) => ({ ...prev, [line]: { ...prev[line], ...patch } }));
  }

  // 資金移動の相手の口座が決まっていない行（ことらの相手がわからないときなど）。選ぶまで取り込めない
  const missingPartner = created.filter(
    (c) => c.input.kind === 'transfer' && (!c.input.accountId || !c.input.toAccountId),
  ).length;
  const canRun = missingPartner === 0 && (created.length > 0 || willSetBalance || fixOptions.length > 0);

  function run() {
    if (!account || !canRun) return;
    // 新しく作るカードの口座に本当の ID を付け、取り込む行の口座もそれに付け替える
    const ids = new Map(usedNewCards.map((card) => [card.id, state.newId()]));
    const realId = (id: string | null) => (id && id.startsWith(NEW_CARD_PREFIX) ? (ids.get(id) ?? null) : id);
    const sortBase = Math.max(0, ...accounts.map((a) => a.sortOrder)) + 1;
    importTransactions(
      account.id,
      created.map((c) => ({
        ...c.input,
        accountId: realId(c.input.accountId),
        toAccountId: realId(c.input.toAccountId),
      })),
      {
        newAccounts: usedNewCards.map((card, i) => ({ ...card, id: ids.get(card.id)!, sortOrder: sortBase + i })),
        balance: willSetBalance ? { amount: csvBalance!.balance, date: csvBalance!.date } : null,
        recordDiff:
          willSetBalance && !olderCsv && recordDiff && balanceDiff !== 0 ? { categoryId: UNKNOWN_CATEGORY_ID } : null,
        fixes: fixOptions.map((f) =>
          f.patch && 'toAccountId' in f.patch && f.patch.toAccountId
            ? { ...f, patch: { ...f.patch, toAccountId: realId(f.patch.toAccountId) } }
            : f,
        ),
        subscriptionUpdates: applyPriceUpdates ? priceUpdates.map((u) => ({ id: u.id, amount: u.amount })) : [],
      },
    );
    notify(
      created.length > 0 || fixOptions.length === 0
        ? `${created.length} 件を取り込みました${fixOptions.length > 0 ? `（記録 ${fixOptions.length} 件を直しました）` : ''}`
        : `記録 ${fixOptions.length} 件を直しました`,
      (unfilledCount > 0
        ? `「あとで記入」の ${unfilledCount} 件は、ホームの「やること」か収支タブの「記入する」から記入できます。`
        : '') +
        (willSetBalance
          ? `${account.name}の残高を ${short(csvBalance!.date)} 時点の ${formatYen(csvBalance!.balance)} に合わせました。`
          : `${account.name}の残高が実際と合っているか、ホームの「やること」で確認してください。`),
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
        {needCard ? (
          <View style={styles.extra}>
            <Text style={styles.warn}>
              {`この CSV は${cardFormat!.name}のようです。${hasCard ? 'どのカードの明細か、上で選ぶか' : 'カードの明細は、クレジットカードの口座に取り込みます。'}「${newCardName}」の口座を作って取り込めます。`}
            </Text>
            <ChipRow>
              <Chip
                label={`「${newCardName}」の口座を作って取り込む`}
                selected={false}
                onPress={() => createCardAccount(newCardName)}
              />
            </ChipRow>
          </View>
        ) : null}
        {!hasCard && !needCard ? (
          <View style={styles.rowMain}>
            <Text style={[styles.hint, styles.flex]}>
              クレジットカードの明細を取り込むときは、先にカードの口座が要ります。
            </Text>
            <TextLink title="＋ カードの口座を作る" onPress={() => createCardAccount('クレジットカード')} />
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
          {paymentCheck ? (
            <Text style={paymentCheck.matched || !paymentCheck.payment ? styles.hint : styles.warn}>
              {paymentCheck.matched
                ? `${short(paymentCheck.payment!.date)} に${fromName(paymentCheck.payment)}から払ったクレジット支払い ${formatYen(paymentCheck.payment!.amount)} と、この明細の${total !== null ? '請求額' : '合計'}が合っています。`
                : paymentCheck.payment
                  ? `${short(paymentCheck.payment.date)} に${fromName(paymentCheck.payment)}から払ったクレジット支払いは ${formatYen(paymentCheck.payment.amount)} で、この明細の${total !== null ? '請求額' : '合計'} ${formatYen(paymentCheck.total)} と ${formatYen(Math.abs(paymentCheck.payment.amount - paymentCheck.total))} 違います。明細の期間が支払いの対象とずれていないか、年会費・分割払い・前の月の分がないか確かめてください。`
                  : `銀行からのクレジット支払いはまだ記録されていません。銀行の明細を取り込むと、この明細の${total !== null ? '請求額' : '合計'} ${formatYen(paymentCheck.total)} と照らし合わせます。`}
            </Text>
          ) : null}
          {total !== null ? (
            <Text style={total === readTotal ? styles.hint : styles.warn}>
              {total === readTotal
                ? `明細の請求額 ${formatYen(total)} と、読み取った行の合計が合っています。`
                : `明細の請求額は ${formatYen(total)} ですが、読み取った行の合計は ${formatYen(readTotal)} です。読み取れていない行がないか、明細と見比べてください。`}
            </Text>
          ) : null}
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
          {cardRows.length > 0 ? (
            <Text style={styles.hint}>
              カードで払った {cardRows.length} 件は、{cardNames}の支出として記録します（{account.name}
              のお金の残高は動きません）。カードの明細をあとで取り込んでも、二重にはなりません。
            </Text>
          ) : null}
          {repriced.length > 0 ? (
            <View style={styles.extra}>
              <Text style={styles.hint}>
                定期の支払いで金額が違う {repriced.length}{' '}
                件は、新しく記録せず、自動で記録した分の金額を明細に合わせます（値上げ・為替など）。
              </Text>
              {priceUpdates.length > 0 ? (
                <ChipRow>
                  <Chip
                    label={`これからも ${priceUpdates.map((u) => `${u.sub!.name} ${formatYen(u.amount)}`).join('・')} にする`}
                    selected={applyPriceUpdates}
                    onPress={() => setApplyPriceUpdates(!applyPriceUpdates)}
                  />
                </ChipRow>
              ) : null}
            </View>
          ) : null}
          {bigRows.length > 0 ? (
            <Text style={styles.hint}>
              {`${formatYen(specialThreshold)} 以上の${bigRows.some((c) => c.input.kind === 'income') ? '支出・収入' : '支出'}が ${bigRows.length} 件あります。講座・旅行・引っ越しなど毎月の生活とは別のお金なら、その行の「特別にする」を押してください（口座の残高と総資産には入り、普段の収支には入れません）。`}
              {bigRows.some((c) => c.input.special)
                ? `今は ${bigRows.filter((c) => c.input.special).length} 件を特別にしています。`
                : ''}
            </Text>
          ) : null}
          {cardPayments.length > 0 ? (
            <Text style={styles.hint}>
              {`クレジット支払い ${cardPayments.length} 件（${formatYen(cardPayments.reduce((sum, c) => sum + c.row.amount, 0))}）は、収支には入れず、${account.name}からカードへの支払いとして記録します。使った内容は、カードの明細を取り込むと 1 件ずつ支出になります。`}
              {usedNewCards.length > 0
                ? `アプリにまだ無い ${usedNewCards.map((c) => `「${c.name}」`).join('')}の口座を作ります。`
                : ''}
            </Text>
          ) : null}
          {selected.some((c) => c.input.reimbursement) ? (
            <Text style={styles.hint}>
              {`まとめて返してもらった入金 ${selected.filter((c) => c.input.reimbursement).length} 件は、受け取った額と合計が同じ立替（${[...new Set(selected.filter((c) => c.input.reimbursement).flatMap((c) => reimbursedAdvanceIds(c.input).map((id) => transactions.find((t) => t.id === id)?.memo ?? '')))].join('・')}）の回収としてつなぎ、精算済みにします。`}
            </Text>
          ) : null}
          {merged + relinked > 0 ? (
            <Text style={styles.hint}>
              {merged > 0
                ? `ほかの口座の明細から取り込んだ記録と同じお金の ${merged} 件は、2 つの口座の間の資金移動 1 件にまとめます。`
                : ''}
              {relinked > 0
                ? `レシートなどで現金の支出として記録した ${relinked} 件は、新しく記録せず${account.name}の支出に付け替えます。`
                : ''}
              違うときは、下の一覧で「外す」か「変更」を押してください。
            </Text>
          ) : null}
          {otherSkipped.length > 0 ? (
            <Text style={styles.hint}>
              {[
                otherSkipped.some((c) => c.skip === 'card')
                  ? `カードで払った ${otherSkipped.filter((c) => c.skip === 'card').length} 件`
                  : null,
                otherSkipped.some((c) => c.skip === 'point')
                  ? `ポイントの ${otherSkipped.filter((c) => c.skip === 'point').length} 件`
                  : null,
              ]
                .filter(Boolean)
                .join('・')}
              {otherSkipped.some((c) => c.skip === 'card' || c.skip === 'point')
                ? `は、${account.name}のお金の残高が動かないので最初から外しています。`
                : ''}
              {otherSkipped.some((c) => c.skip === 'fee')
                ? `手数料と、同じ日に同じ額が返ってきた返金の ${otherSkipped.filter((c) => c.skip === 'fee').length} 行は、差し引き 0 円なので最初から外しています。`
                : ''}
              {otherSkipped.some((c) => c.skip === 'charge')
                ? `チャージ ${otherSkipped.filter((c) => c.skip === 'charge').length} 件は、どこからチャージしたかを資金移動で入力する前提で外しています（「取り込む」を押すと資金移動として記録します）。`
                : ''}
              {otherSkipped.some((c) => c.skip === 'card')
                ? 'カードの分を記録するときは、資産タブでそのクレジットカードを追加してから取り込み直すか、カードの明細を取り込んでください。'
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
                  ? `・${memoFixes} 件のメモを読みやすく直す（相手・店名を足す。「不明」は店名からカテゴリを選び、わからなければ「あとで記入」にする）`
                  : null,
                ruleFixCount > 0
                  ? `・${ruleFixCount} 件を「${ruleFixes.join('」「')}」にそろえる（立替にする店は立替にします）`
                  : null,
                transferFixes.length > 0
                  ? `・支出・収入として入ったことら送金・FX の入出金 ${transferFixes.length} 件を、資金移動（${transferFixNames.join('・')}との移動。収支に入れない）に直す`
                  : null,
                cardFixes.length > 0
                  ? `・カードの請求として支出に入った ${cardFixes.length} 件（${formatYen(cardFixes.reduce((sum, f) => sum + f.tx.amount, 0))}）を、クレジット支払い（${cardFixNames.join('・')}への支払い。収支に入れない）に直す（カードの明細の利用と二重に支出になっていたものです）`
                  : null,
                movedFixes > 0 ? `・カードで払った ${movedFixes} 件を、そのカードの支出に移す` : null,
                markFixes > 0
                  ? `・${markFixes} 件に「明細から」の印を付ける（一覧で自分で入力した記録と見分けられます）`
                  : null,
                removedFixes > 0
                  ? `・カード払い・ポイント・チャージの分として入った ${removedFixes} 件を消す（カード払い・ポイントは${account.name}の残高を動かさず、チャージは資金移動で入力するので、消すと残高の計算が正しくなります）`
                  : null,
                feeFixes > 0
                  ? `・手数料とその返金として入った ${feeFixes} 件を消す（差し引き 0 円なので、残高は変わりません）`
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
              extraAccounts={newCards}
              specialThreshold={specialThreshold}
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
          {olderCsv ? (
            <View style={styles.balance}>
              <Text style={styles.hint}>
                この CSV は、{account.name}の残高の基準日（{short(account.balanceCheckedAt!)}
                に残高を入力・確認）より前までの明細です。
                {balanceDiff === 0
                  ? `記録から逆算した ${short(csvBalance!.date)} 時点の残高は、CSV の残高（${formatYen(csvBalance!.balance)}）と合っています。`
                  : `${short(account.balanceCheckedAt!)} の残高から記録で逆算すると、${short(csvBalance!.date)} 時点の残高は ${formatYen(csvBalance!.balance - balanceDiff)} のはずですが、CSV では ${formatYen(csvBalance!.balance)} で、${formatYen(Math.abs(balanceDiff))} 違います。${short(account.balanceCheckedAt!)} に入力した残高が違っていたか、そのあとに前の日付で記録した入出金（残高を動かさない「記録のみ」）があると、こうなります。`}
              </Text>
              {balanceDiff !== 0 ? (
                <>
                  <ChipRow>
                    <Chip
                      label={`残高を CSV の ${formatYen(csvBalance!.balance)}（${short(csvBalance!.date)} 時点）に合わせ直す`}
                      selected={useCsvBalance}
                      onPress={() => setCsvChoice(!useCsvBalance)}
                    />
                  </ChipRow>
                  <Text style={styles.hint}>
                    合わせ直すと、基準日を {short(csvBalance!.date)} に戻し、それより後のアプリの取引（{laterCount}{' '}
                    件）を足し直します。今の残高は {formatYen(account.balance)} → {formatYen(rebasedBalance)}{' '}
                    になります。実際の残高と比べて、合うほうを選んでください。
                  </Text>
                </>
              ) : null}
            </View>
          ) : canUseBalance ? (
            <View style={styles.balance}>
              <ChipRow>
                <Chip
                  label={`残高を CSV の ${formatYen(csvBalance!.balance)}（${short(csvBalance!.date)} 時点）に合わせる`}
                  selected={useCsvBalance}
                  onPress={() => setCsvChoice(!useCsvBalance)}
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
          ) : (
            <Text style={styles.hint}>
              取り込んだあと、{account.name}の残高が実際と合っているか確認してください（ホームの「やること」に出ます）。
            </Text>
          )}
          {missingPartner > 0 ? (
            <Text style={styles.warning}>
              資金移動の相手の口座が決まっていない行が {missingPartner} 件あります（「資金移動 →
              口座を選んでください」の行）。「変更」で口座を選ぶか、外してください。
            </Text>
          ) : null}
          <Button
            title={
              created.length > 0
                ? `${created.length} 件を取り込む`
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
  extraAccounts,
  specialThreshold,
}: {
  candidate: Candidate;
  account: Account;
  /** この額以上の支出・収入は「特別にする」を出す */
  specialThreshold: number;
  /** 取り込むときに作るカードの口座 */
  extraAccounts: Account[];
  expanded: boolean;
  onToggle: () => void;
  onExpand: () => void;
  onChange: (input: TransactionInput) => void;
}) {
  const data = useData();
  const { categories } = data;
  const accounts = [...data.accounts, ...extraAccounts];
  const { row, input, include, duplicate, skip, link } = candidate;
  const other = input.kind === 'transfer' ? (row.direction === 'out' ? input.toAccountId : input.accountId) : null;
  const otherName = accounts.find((a) => a.id === other)?.name;
  const linkedAccount = accounts.find((a) => a.id === link?.tx.accountId)?.name ?? '';
  const plan =
    link?.mode === 'relink'
      ? `${linkedAccount}の記録（${link.tx.memo || '支出'}）をこの口座に付け替える`
      : link?.mode === 'recurring'
        ? `定期の記録（${link.tx.memo} ${formatYen(link.tx.amount)}）を ${formatYen(row.amount)} に直す`
        : input.kind === 'transfer' &&
            row.direction === 'out' &&
            account.type !== 'credit' &&
            accounts.find((a) => a.id === other)?.type === 'credit'
          ? `クレジット支払い → ${otherName}${other?.startsWith(NEW_CARD_PREFIX) ? '（カードの口座を作ります）' : ''}${link?.mode === 'merge' ? `（${linkedAccount}の記録とまとめる）` : ''}`
          : input.kind === 'transfer'
            ? `資金移動 ${row.direction === 'out' ? '→' : '←'} ${otherName ?? '口座を選んでください'}${link?.mode === 'merge' ? `（${linkedAccount}の記録とまとめる）` : ''}`
            : input.reimbursement
              ? `立替の回収（${reimbursedAdvanceIds(input).length} 件の立替）`
              : `${input.kind === 'expense' ? '支出' : '収入'}${skip === 'card' && account.type === 'credit' ? `（${account.name}）` : ''}・${categories.find((c) => c.id === input.categoryId)?.name ?? '未分類'}${input.advance ? '・立替' : ''}${input.special ? '・特別' : ''}`;
  // 大きい額の支出・収入は「特別な支出・収入」（普段の収支に入れない）にできる
  const canBeSpecial =
    include &&
    !link &&
    (input.kind === 'expense' || input.kind === 'income') &&
    !input.reimbursement &&
    (input.special || row.amount >= specialThreshold);
  const skipLabel =
    skip === 'card'
      ? 'カード払い・'
      : skip === 'point'
        ? 'ポイント・'
        : skip === 'charge'
          ? 'チャージ・'
          : skip === 'fee'
            ? '手数料と返金・'
            : '';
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
          {input.memo || '（内容なし）'}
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
        {canBeSpecial ? (
          <TextLink
            title={input.special ? '普段に戻す' : '特別にする'}
            onPress={() => onChange({ ...input, special: input.special ? undefined : true })}
          />
        ) : null}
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
  warning: { fontSize: 13, color: colors.danger, lineHeight: 19, fontWeight: '600' },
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

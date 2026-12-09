import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { importTransactions } from '@/data/repo';
import {
  columnLabels,
  decodeCsv,
  detectColumns,
  findDuplicate,
  latestBalance,
  parseCsv,
  readStatement,
  suggestTransaction,
  type ColumnMapping,
  type StatementRow,
} from '@/lib/csvImport';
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
}

const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/**
 * 銀行の入出金明細・カードの利用明細の CSV を取り込む画面。
 * 列は見出しから自動で見分け、1 行ずつ確認してから登録する（ファイルはブラウザの中だけで読む）。
 */
export default function ImportScreen() {
  const params = useLocalSearchParams<{ accountId?: string }>();
  const { accounts, categories, transactions, today } = useData();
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

  async function load(file: File) {
    try {
      const parsed = parseCsv(decodeCsv(await file.arrayBuffer()));
      if (parsed.length === 0) {
        notify('CSV を読み込めませんでした', '中身が空か、CSV ではないファイルです。');
        return;
      }
      setFileName(file.name);
      setRows(parsed);
      setMapping(detectColumns(parsed));
      setEdits({});
      setExpanded(null);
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

  // 登録済みと重なる行を探し（1 つの取引は 1 行にだけ当てる）、画面で変えた内容を重ねる
  const used = new Set<string>();
  const candidates: Candidate[] = account
    ? statement.map((row) => {
        const duplicate = findDuplicate(row, account.id, transactions, used);
        if (duplicate) used.add(duplicate.id);
        const edit = edits[row.line];
        return {
          row,
          input: edit?.input ?? suggestTransaction(row, account, { accounts, categories }),
          include: edit?.include ?? !duplicate,
          duplicate: !!duplicate,
        };
      })
    : [];

  const selected = candidates.filter((c) => c.include);
  // CSV の残高：アプリのこの口座の取引より新しい（同じ日も可）ときだけ合わせられる
  const csvBalance = latestBalance(statement);
  const lastAppDate = account
    ? transactions
        .filter((t) => t.accountId === account.id || t.toAccountId === account.id)
        .reduce((max, t) => (t.date > max ? t.date : max), '')
    : '';
  const canUseBalance = !!csvBalance && csvBalance.date >= lastAppDate;

  function edit(line: number, patch: Edit) {
    setEdits((prev) => ({ ...prev, [line]: { ...prev[line], ...patch } }));
  }

  function run() {
    if (!account || selected.length === 0) return;
    importTransactions(
      account.id,
      selected.map((c) => c.input),
      { balance: canUseBalance && useCsvBalance ? csvBalance!.balance : null, today },
    );
    notify(
      `${selected.length} 件を取り込みました`,
      canUseBalance && useCsvBalance
        ? `${account.name}の残高を ${formatYen(csvBalance!.balance)} に合わせました。`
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
      </Card>

      {mapping ? (
        <Card>
          <SectionTitle title="列の確認" />
          <Text style={styles.hint}>
            見出しから自動で選んでいます。明細の日付や金額がおかしいときは、ここで列を選び直してください。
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
        </Card>
      ) : null}

      {mapping && !account ? <Empty message="取り込む口座を選んでください" /> : null}

      {mapping && account ? (
        <Card>
          <SectionTitle title={`明細 ${candidates.length} 件（取り込む ${selected.length} 件）`} />
          {candidates.length === 0 ? (
            <Empty message="日付と金額が読み取れる行がありません。列を選び直してください" />
          ) : null}
          {candidates.some((c) => c.duplicate) ? (
            <Text style={styles.hint}>
              「登録済み」は、同じ日・同じ金額の取引がこの口座にすでにある行です（手入力やカードの自動引き落とし）。最初から外しています。
            </Text>
          ) : null}
          {candidates.map((c) => (
            <CandidateRow
              key={c.row.line}
              candidate={c}
              account={account}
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
            <ChipRow>
              <Chip
                label={`残高を CSV の ${formatYen(csvBalance!.balance)}（${short(csvBalance!.date)} 時点）に合わせる`}
                selected={useCsvBalance}
                onPress={() => setUseCsvBalance(!useCsvBalance)}
              />
            </ChipRow>
          ) : (
            <Text style={styles.hint}>
              取り込んだあと、{account.name}の残高が実際と合っているか確認してください（ホームの「やること」に出ます）。
            </Text>
          )}
          <Button title={`${selected.length} 件を取り込む`} onPress={run} disabled={selected.length === 0} />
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
  const { row, input, include, duplicate } = candidate;
  const other = input.kind === 'transfer' ? (row.direction === 'out' ? input.toAccountId : input.accountId) : null;
  const otherName = accounts.find((a) => a.id === other)?.name;
  const plan =
    input.kind === 'transfer'
      ? `資金移動 ${row.direction === 'out' ? '→' : '←'} ${otherName ?? '口座を選んでください'}`
      : `${input.kind === 'expense' ? '支出' : '収入'}・${categories.find((c) => c.id === input.categoryId)?.name ?? '未分類'}`;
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
          {row.description || '（内容なし）'}
        </Text>
        <Text style={[styles.amount, { color: row.direction === 'out' ? colors.expense : colors.income }]}>
          {row.direction === 'out' ? '−' : '＋'}
          {formatYen(row.amount)}
        </Text>
      </View>
      <View style={styles.rowMain}>
        <Text style={styles.plan} numberOfLines={1}>
          {duplicate ? '登録済み・' : ''}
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

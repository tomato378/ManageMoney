import { router } from 'expo-router';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { formatDate, today } from '@/lib/date';
import { formatYen } from '@/lib/money';
import { disposeOcr, recognize, type OcrProgress } from '@/lib/ocr';
import { saveAccount } from '@/data/repo';
import {
  buildMemo,
  guessCategoryId,
  matchPaymentAccount,
  parseReceiptParts,
  PAYMENT_METHOD_LABELS,
  type PaymentInfo,
  type ReceiptPhotos,
} from '@/lib/receipt';
import type { Account, TransactionInput } from '@/types';
import { Button, Card, Chip, ChipRow, ProgressBar, Screen } from '@/ui/components';
import { emptyTransaction, TransactionForm } from '@/ui/TransactionForm';
import { colors, spacing } from '@/ui/theme';

type StepKey = keyof Required<ReceiptPhotos>;

const STEPS: { key: StepKey; title: string; hint: string }[] = [
  {
    key: 'store',
    title: '① お店の名前',
    hint: 'レシート上部の店名のあたりを、画面いっぱいになるくらい近づけて撮ってください（日付も入るとなお良い）。',
  },
  {
    key: 'items',
    title: '② 買った物',
    hint: '品名と値段が並んでいる部分を近づけて撮ってください。長いレシートは見えている範囲だけで大丈夫です。',
  },
  {
    key: 'total',
    title: '③ 合計金額',
    hint: '「合計」の行が大きく写るように近づけて撮ってください。',
  },
  {
    key: 'payment',
    title: '④ 支払い方法',
    hint: '「クレジット」「お預り」などの支払いの部分を撮ってください。カード番号（下4桁）が写っていると、どのカードで払ったかを自動で選びます。',
  },
];

type StepState =
  | { status: 'empty' }
  | { status: 'reading'; imageUrl: string; progress: OcrProgress }
  | { status: 'done'; imageUrl: string; text: string }
  | { status: 'error'; imageUrl: string; message: string };

const EMPTY_STEPS: Record<StepKey, StepState> = {
  store: { status: 'empty' },
  items: { status: 'empty' },
  total: { status: 'empty' },
  payment: { status: 'empty' },
};

/** 「クレジット（VISA）末尾 1234」のような支払いの説明 */
function describePayment(payment: PaymentInfo): string | null {
  if (!payment.method && !payment.cardLast4) return null;
  const method = payment.method ? PAYMENT_METHOD_LABELS[payment.method] : 'カード';
  const brand = payment.brand ? `（${payment.brand}）` : '';
  const card = payment.cardLast4 ? ` 末尾 ${payment.cardLast4}` : '';
  return `${method}${brand}${card}`;
}

/** 1 枚分の読み取り結果を短い文で表す（読めなければ null） */
function summaryOf(key: StepKey, text: string, accounts: Account[]): string | null {
  const result = parseReceiptParts({ [key]: text }, today());
  if (key === 'payment') {
    const description = describePayment(result.payment);
    if (!description) return null;
    const account = accounts.find((a) => a.id === matchPaymentAccount(result.payment, accounts));
    return account ? `${description} → ${account.name}` : description;
  }
  if (key === 'store') {
    const parts = [result.storeName && `店名：${result.storeName}`, result.date && `日付：${formatDate(result.date)}`];
    return parts.filter(Boolean).join('／') || null;
  }
  if (key === 'items') {
    return result.items.length > 0 ? result.items.map((i) => `${i.name} ${formatYen(i.price)}`).join('、') : null;
  }
  return result.amount !== null ? `合計：${formatYen(result.amount)}` : null;
}

/**
 * レシートを「お店の名前」「買った物」「合計金額」の 3 か所に分けて近づけて撮り、
 * それぞれ読み取った結果を合わせて入力フォームに入れる。どれかを飛ばしてもよい。
 */
export default function ReceiptScreen() {
  const { categories, settings, accounts } = useData();
  const [steps, setSteps] = useState(EMPTY_STEPS);
  // 読み取り結果が変わるたびにフォームを作り直して初期値を入れ直す
  const [formKey, setFormKey] = useState(0);
  const imageUrls = useRef(new Set<string>());

  // 画面を離れるときに文字認識のワーカーとプレビュー画像を片付ける
  useEffect(() => {
    const urls = imageUrls.current;
    return () => {
      disposeOcr();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const reading = Object.values(steps).some((s) => s.status === 'reading');

  function setStep(key: StepKey, state: StepState) {
    setSteps((current) => {
      const previous = current[key];
      if ('imageUrl' in previous && previous.imageUrl !== ('imageUrl' in state ? state.imageUrl : null)) {
        URL.revokeObjectURL(previous.imageUrl);
        imageUrls.current.delete(previous.imageUrl);
      }
      return { ...current, [key]: state };
    });
  }

  async function read(key: StepKey, file: File) {
    const imageUrl = URL.createObjectURL(file);
    imageUrls.current.add(imageUrl);
    setStep(key, { status: 'reading', imageUrl, progress: { label: '画像を準備中', ratio: 0 } });
    try {
      // カード番号は支払いの部分（合計のすぐ下のことも多い）に印字されるので、その 2 枚では番号を読み直す
      const text = await recognize(file, (progress) => setStep(key, { status: 'reading', imageUrl, progress }), {
        readCardNumber: key === 'payment' || key === 'total',
      });
      setStep(key, { status: 'done', imageUrl, text });
    } catch (error) {
      setStep(key, { status: 'error', imageUrl, message: String((error as Error)?.message ?? error) });
    }
    setFormKey((k) => k + 1);
  }

  const texts: ReceiptPhotos = {};
  for (const { key } of STEPS) {
    const step = steps[key];
    if (step.status === 'done') texts[key] = step.text;
  }
  const hasResult = Object.keys(texts).length > 0;
  const result = parseReceiptParts(texts, today());
  const base = emptyTransaction('expense', settings.defaultAccountId);
  const initial: TransactionInput = {
    ...base,
    amount: result.amount ?? 0,
    date: result.date ?? base.date,
    memo: buildMemo(
      result.storeName,
      result.items.map((i) => i.name),
    ),
    categoryId: guessCategoryId([texts.store, texts.items].filter(Boolean).join('\n'), categories),
    // 支払いの写真（または合計の写真）から、カードの下4桁や現金などで口座を選ぶ
    accountId: matchPaymentAccount(result.payment, accounts) ?? base.accountId,
  };
  // カード番号は読めたが、どの口座にも登録されていないとき
  const unregisteredCard =
    result.payment.cardLast4 && !accounts.some((a) => a.cardLast4 === result.payment.cardLast4)
      ? result.payment.cardLast4
      : null;

  function registerCard(account: Account, last4: string) {
    saveAccount({ ...account, cardLast4: last4 });
    setFormKey((k) => k + 1);
  }

  function done() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  return (
    <Screen>
      <Text style={styles.intro}>
        レシートを部分ごとに分けて、それぞれ近づけて撮ると正確に読めます。どれかを飛ばしても大丈夫です。明るい場所で、影が入らないように撮ってください。
      </Text>

      {STEPS.map((step) => {
        const state = steps[step.key];
        return (
          <StepCard
            key={step.key}
            title={step.title}
            hint={step.hint}
            state={state}
            summary={state.status === 'done' ? summaryOf(step.key, state.text, accounts) : null}
            disabled={reading}
            onFile={(file) => read(step.key, file)}
          />
        );
      })}

      {unregisteredCard ? (
        <Card>
          <Text style={styles.stepTitle}>カード 末尾 {unregisteredCard} はどの口座ですか？</Text>
          <Text style={styles.hint}>
            選ぶと口座にこの番号を登録し、次からは自動で選びます（資産タブの口座の編集で変えられます）。
          </Text>
          <ChipRow>
            {accounts
              .filter((a) => a.type !== 'cash')
              .map((a) => (
                <Chip key={a.id} label={a.name} selected={false} onPress={() => registerCard(a, unregisteredCard)} />
              ))}
          </ChipRow>
          {accounts.every((a) => a.type === 'cash') ? (
            <Text style={styles.hint}>カードの口座がまだありません。資産タブで口座を追加してください。</Text>
          ) : null}
        </Card>
      ) : null}

      <Text style={styles.note}>画像はこの端末の中だけで処理され、外部には送信されず、保存もされません。</Text>

      {hasResult ? (
        <>
          <Text style={styles.confirm}>内容を確認して保存してください</Text>
          {/* 読み取るたびにフォームを作り直すので、金額欄に自動でカーソルを置かない（キーボードが出て画面が飛ぶため） */}
          <TransactionForm key={formKey} before={null} initial={initial} onDone={done} autoFocusAmount={false} />
        </>
      ) : null}
    </Screen>
  );
}

function StepCard({
  title,
  hint,
  state,
  summary,
  disabled,
  onFile,
}: {
  title: string;
  hint: string;
  state: StepState;
  summary: string | null;
  disabled: boolean;
  onFile: (file: File) => void;
}) {
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const [showText, setShowText] = useState(false);
  const taken = state.status !== 'empty';

  function fileInput(ref: RefObject<HTMLInputElement | null>, label: string, camera: boolean) {
    return (
      <input
        ref={ref}
        type="file"
        accept="image/*"
        capture={camera ? 'environment' : undefined}
        aria-label={label}
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) {
            setShowText(false);
            onFile(file);
          }
        }}
      />
    );
  }

  return (
    <Card>
      <Text style={styles.stepTitle}>{title}</Text>
      {!taken ? <Text style={styles.hint}>{hint}</Text> : null}

      {'imageUrl' in state ? (
        <View style={styles.resultRow}>
          <Image source={{ uri: state.imageUrl }} style={styles.thumb} resizeMode="contain" />
          <View style={styles.resultBody}>
            {state.status === 'reading' ? (
              <>
                <Text style={styles.progressLabel}>
                  {state.progress.label}… {Math.round(state.progress.ratio * 100)}%
                </Text>
                <ProgressBar ratio={state.progress.ratio} />
              </>
            ) : null}
            {state.status === 'done' && summary ? <Text style={styles.summary}>{summary}</Text> : null}
            {state.status === 'done' && !summary ? (
              <Text style={styles.warning}>読み取れませんでした。もっと近づけて撮り直してください。</Text>
            ) : null}
            {state.status === 'error' ? (
              <Text style={styles.error}>読み取りに失敗しました：{state.message}</Text>
            ) : null}
          </View>
        </View>
      ) : null}

      <View style={styles.buttons}>
        <View style={styles.flex}>
          <Button
            title={taken ? '📷 撮り直す' : '📷 カメラで撮る'}
            variant={taken ? 'secondary' : 'primary'}
            onPress={() => cameraInput.current?.click()}
            disabled={disabled}
          />
        </View>
        <View style={styles.flex}>
          <Button
            title="画像を選ぶ"
            variant="secondary"
            onPress={() => galleryInput.current?.click()}
            disabled={disabled}
          />
        </View>
      </View>
      {fileInput(cameraInput, `${title}をカメラで撮る`, true)}
      {fileInput(galleryInput, `${title}の画像を選ぶ`, false)}

      {state.status === 'done' ? (
        <>
          <Pressable onPress={() => setShowText(!showText)} accessibilityRole="button">
            <Text style={styles.toggle}>{showText ? '▲ 読み取った文字を隠す' : '▼ 読み取った文字を見る'}</Text>
          </Pressable>
          {showText ? (
            <Text style={styles.rawText}>{state.text.trim() || '（文字が見つかりませんでした）'}</Text>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  intro: { fontSize: 14, color: colors.text, lineHeight: 20, paddingHorizontal: spacing.xs },
  note: { fontSize: 12, color: colors.subText, paddingHorizontal: spacing.xs },
  confirm: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.xs,
  },
  stepTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  hint: { fontSize: 13, color: colors.subText, lineHeight: 19 },
  resultRow: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
  thumb: { width: 64, height: 64, borderRadius: 8, backgroundColor: colors.border },
  resultBody: { flex: 1, gap: 6 },
  progressLabel: { fontSize: 13, color: colors.text },
  summary: { fontSize: 14, color: colors.income, fontWeight: '600', lineHeight: 20 },
  warning: { fontSize: 13, color: colors.warning, fontWeight: '600' },
  error: { fontSize: 13, color: colors.danger },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  flex: { flex: 1 },
  toggle: { fontSize: 13, color: colors.primary, fontWeight: '600', paddingVertical: spacing.xs },
  rawText: { fontSize: 12, color: colors.subText, fontFamily: 'monospace', lineHeight: 18 },
});

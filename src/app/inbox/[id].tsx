import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { deleteReceipt, useReceiptInbox } from '@/data/receiptInbox';
import { formatDate, toDateString, today } from '@/lib/date';
import { formatYen } from '@/lib/money';
import { describePayment } from '@/lib/receipt';
import { parseSpokenReceipt } from '@/lib/spokenReceipt';
import type { TransactionInput } from '@/types';
import { CardRegisterPrompt } from '@/ui/CardRegisterPrompt';
import { Button, Card, CONTENT_MAX_WIDTH, Empty, Loading } from '@/ui/components';
import { confirmAsync } from '@/ui/dialog';
import { formatTakenAt, useReceiptImageUrl } from '@/ui/receiptPhotos';
import { colors, spacing } from '@/ui/theme';
import { emptyTransaction, TransactionForm } from '@/ui/TransactionForm';
import { VoiceInput } from '@/ui/VoiceInput';

const EXAMPLE = '例「セブンイレブン 12月3日 おにぎり 150円 お茶 128円 合計 278円 クレジット 1234」';
const ZOOMS = [1, 2, 3];

/**
 * 未登録のレシートを 1 枚表示し、写真を見ながら話して入力する。
 * 写真は画面の上に固定し、下の入力欄をスクロールしても見えるようにする。
 * 保存すると写真は消え、次の未登録のレシートに進む。
 */
export default function InboxReceiptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const receipts = useReceiptInbox();
  const { categories, accounts, paymentMethods, entryDefaults } = useData();
  const url = useReceiptImageUrl(id);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [transcript, setTranscript] = useState('');
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState(1.6);
  // カード番号を口座に登録したら、口座を選び直すためにフォームを作り直す
  const [registered, setRegistered] = useState(0);

  useEffect(() => {
    if (url) Image.getSize(url, (w, h) => setAspect(h / w));
  }, [url]);

  if (receipts === null) return <Loading />;
  const index = receipts.findIndex((r) => r.id === id);
  const receipt = receipts[index];
  if (!receipt) {
    return (
      <View style={styles.flex}>
        <Stack.Screen options={{ title: '未登録のレシート' }} />
        <Empty message="このレシートは登録済みか、削除されました" />
        <View style={styles.padded}>
          <Button title="未登録のレシート一覧へ" variant="secondary" onPress={() => router.dismissTo('/inbox')} />
        </View>
      </View>
    );
  }

  const takenDate = toDateString(new Date(receipt.createdAt));
  const parsed = parseSpokenReceipt(transcript, { categories, accounts, paymentMethods, today: today() });
  const base = emptyTransaction('expense', entryDefaults);
  const initial: TransactionInput = {
    ...base,
    amount: parsed.amount ?? 0,
    // 日付を言わなければ、写真を撮った日（買ってすぐ撮るので購入日のはず）
    date: parsed.date ?? takenDate,
    categoryId: parsed.categoryId,
    // 話した支払い方法（なければデフォルト）。口座の名前を言ったときは口座だけ
    paymentMethodId: parsed.paymentMethodId ?? (parsed.accountId ? null : base.paymentMethodId),
    accountId: parsed.accountId ?? base.accountId,
    memo: parsed.memo,
  };
  const next = receipts[index + 1] ?? receipts[index - 1] ?? null;

  async function finish() {
    await deleteReceipt(receipt.id);
    if (next) router.replace({ pathname: '/inbox/[id]', params: { id: next.id } });
    else router.dismissTo('/inbox');
  }

  async function removePhoto() {
    if (await confirmAsync('この写真を削除しますか？', '登録せずに削除します。')) await finish();
  }

  const viewerWidth = Math.min(windowWidth, CONTENT_MAX_WIDTH) - spacing.lg * 2;
  const viewerHeight = Math.round(windowHeight * 0.38);
  const payment = describePayment(parsed.payment);
  // 「→ 楽天カード（QUICPay）」のように、選ばれた支払い方法（なければ口座）の名前
  const chosen =
    paymentMethods.find((m) => m.id === parsed.paymentMethodId)?.name ??
    accounts.find((a) => a.id === parsed.accountId)?.name;

  return (
    <View style={styles.flex}>
      <Stack.Screen options={{ title: `未登録のレシート（残り ${receipts.length} 枚）` }} />
      <ScrollView stickyHeaderIndices={[0]} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
        {/* 写真：上に固定。拡大してスクロールで見たい所を見られる */}
        <View style={styles.viewerWrap}>
          <View style={[styles.viewer, { width: viewerWidth, height: viewerHeight }]}>
            <ScrollView nestedScrollEnabled>
              <ScrollView horizontal nestedScrollEnabled>
                {url ? (
                  <Image
                    source={{ uri: url }}
                    style={{ width: viewerWidth * zoom, height: viewerWidth * zoom * aspect }}
                    resizeMode="contain"
                    accessibilityLabel="レシートの写真"
                  />
                ) : null}
              </ScrollView>
            </ScrollView>
            <View style={styles.zoomBar}>
              {ZOOMS.map((z) => (
                <Pressable
                  key={z}
                  onPress={() => setZoom(z)}
                  style={[styles.zoomButton, zoom === z && styles.zoomSelected]}
                  accessibilityRole="button"
                  accessibilityLabel={`${z}倍で表示`}
                >
                  <Text style={[styles.zoomText, zoom === z && styles.zoomTextSelected]}>{z}x</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <Text style={styles.taken}>{formatTakenAt(receipt.createdAt)} に撮影</Text>
        </View>

        <View style={styles.body}>
          <Card>
            <VoiceInput
              continuous
              keepTranscript={false}
              example={EXAMPLE}
              onResult={(text) => setTranscript((current) => (current ? `${current} ${text}` : text))}
            />
            <Text style={styles.label}>話した内容（直接直すこともできます）</Text>
            <TextInput
              value={transcript}
              onChangeText={setTranscript}
              multiline
              placeholder="店名・日付・品物と値段・合計・支払い方法（クレジットなら番号、iD・QUICPay など）"
              placeholderTextColor={colors.subText}
              style={styles.transcript}
              accessibilityLabel="話した内容"
            />
            {transcript ? (
              <Button title="話した内容を消す" variant="secondary" onPress={() => setTranscript('')} />
            ) : null}
            <Text style={styles.note}>
              音声はブラウザの音声認識（Google・Apple のサービス）で文字にされます。写真は外部に送られません。
            </Text>
          </Card>

          {transcript ? (
            <Card>
              <Text style={styles.label}>聞き取った内容</Text>
              <Summary label="店名" value={parsed.storeName} />
              <Summary
                label="日付"
                value={parsed.date ? formatDate(parsed.date) : `${formatDate(takenDate)}（撮影日）`}
              />
              <Summary
                label="品目"
                value={
                  parsed.items.length > 0 ? parsed.items.map((i) => `${i.name} ${formatYen(i.price)}`).join('、') : null
                }
              />
              <Summary label="合計" value={parsed.amount !== null ? formatYen(parsed.amount) : null} />
              <Summary
                label="支払い"
                value={
                  payment || chosen
                    ? `${payment ?? ''}${chosen && chosen !== payment ? ` → ${chosen}` : ''}`.trim()
                    : null
                }
              />
            </Card>
          ) : null}

          <CardRegisterPrompt last4={parsed.payment.cardLast4} onRegistered={() => setRegistered((n) => n + 1)} />

          {/* 話した内容が変わるたびに、入力欄を作り直す */}
          <TransactionForm
            key={`${transcript}\n${registered}`}
            before={null}
            initial={initial}
            onDone={finish}
            voice={false}
            autoFocusAmount={false}
          />
          <Button title="登録せずに写真を削除" variant="danger" onPress={removePhoto} />
        </View>
      </ScrollView>
    </View>
  );
}

function Summary({ label, value }: { label: string; value: string | null }) {
  return (
    <View style={styles.summaryRow}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={[styles.summaryValue, !value && styles.summaryMissing]}>{value ?? '（未入力）'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  padded: { padding: spacing.lg },
  scroll: { paddingBottom: 96 },
  viewerWrap: {
    backgroundColor: colors.background,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  viewer: { backgroundColor: '#1F2937', borderRadius: 12, overflow: 'hidden' },
  zoomBar: { position: 'absolute', right: 8, bottom: 8, flexDirection: 'row', gap: 4 },
  zoomButton: { backgroundColor: 'rgba(255,255,255,0.85)', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  zoomSelected: { backgroundColor: colors.primary },
  zoomText: { fontSize: 13, fontWeight: '700', color: colors.text },
  zoomTextSelected: { color: '#FFFFFF' },
  taken: { fontSize: 12, color: colors.subText, marginTop: 4 },
  body: {
    padding: spacing.lg,
    gap: spacing.md,
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
  },
  label: { fontSize: 13, fontWeight: '600', color: colors.subText },
  transcript: {
    minHeight: 80,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: spacing.md,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.card,
    textAlignVertical: 'top',
  },
  note: { fontSize: 11, color: colors.subText, lineHeight: 16 },
  summaryRow: { flexDirection: 'row', gap: spacing.md },
  summaryLabel: { width: 48, fontSize: 13, color: colors.subText },
  summaryValue: { flex: 1, fontSize: 14, color: colors.text, lineHeight: 20 },
  summaryMissing: { color: colors.subText },
});

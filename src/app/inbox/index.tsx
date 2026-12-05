import { router } from 'expo-router';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { useReceiptInbox, type PendingReceipt } from '@/data/receiptInbox';
import { Button, Card, Empty, Loading, Screen, TextLink } from '@/ui/components';
import { formatTakenAt, useReceiptCapture, useReceiptImageUrl } from '@/ui/receiptPhotos';
import { colors, spacing } from '@/ui/theme';

/** 未登録のレシート（撮っておいた写真）の一覧。1 枚選ぶと、写真を見ながら話して入力できる */
export default function InboxScreen() {
  const receipts = useReceiptInbox();
  const { inputs, openGallery } = useReceiptCapture();

  if (receipts === null) return <Loading />;

  return (
    <Screen>
      <Card>
        <Text style={styles.text}>
          買ったらすぐレシートを撮っておき、あとで写真を見ながら「🎤
          話して入力」で登録できます。写真はこの端末の中だけに保存され、登録すると消えます。
        </Text>
        <View style={styles.buttons}>
          <View style={styles.flex}>
            <Button title="📷 続けて撮る" onPress={() => router.push('/capture')} />
          </View>
          <View style={styles.flex}>
            <Button title="画像を選ぶ" variant="secondary" onPress={openGallery} />
          </View>
        </View>
        {inputs}
      </Card>

      {receipts.length === 0 ? (
        <Empty message="未登録のレシートはありません" />
      ) : (
        <>
          <Text style={styles.count}>未登録のレシート {receipts.length} 枚（古い順）</Text>
          <View style={styles.grid}>
            {receipts.map((r) => (
              <ReceiptTile key={r.id} receipt={r} />
            ))}
          </View>
        </>
      )}

      <View style={styles.ocr}>
        <TextLink title="写真の文字を自動で読み取る（4 ステップ）" onPress={() => router.push('/receipt')} />
      </View>
    </Screen>
  );
}

function ReceiptTile({ receipt }: { receipt: PendingReceipt }) {
  const url = useReceiptImageUrl(receipt.id);
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/inbox/[id]', params: { id: receipt.id } })}
      style={({ pressed }) => [styles.tile, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityLabel={`${formatTakenAt(receipt.createdAt)} に撮ったレシート`}
    >
      {url ? <Image source={{ uri: url }} style={styles.thumb} resizeMode="cover" /> : <View style={styles.thumb} />}
      <Text style={styles.taken}>{formatTakenAt(receipt.createdAt)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 14, color: colors.text, lineHeight: 20 },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  flex: { flex: 1 },
  count: { fontSize: 14, fontWeight: '700', color: colors.text, paddingHorizontal: spacing.xs },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  tile: { width: '47%', backgroundColor: colors.card, borderRadius: 12, overflow: 'hidden' },
  thumb: { width: '100%', height: 180, backgroundColor: colors.border },
  taken: { fontSize: 12, color: colors.subText, padding: spacing.sm },
  ocr: { alignItems: 'center', paddingVertical: spacing.md },
});

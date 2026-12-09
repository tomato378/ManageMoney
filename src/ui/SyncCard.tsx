import QRCode from 'qrcode';
import { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import {
  deleteSyncData,
  joinSync,
  resolveConflict,
  startSync,
  stopSync,
  SyncError,
  syncLink,
  syncNow,
  useSyncStatus,
} from '@/data/sync';
import { formatSyncCode, normalizeSyncCode } from '@/lib/syncCrypto';
import { Button, Card, Input, SectionTitle, TextLink } from './components';
import { confirmAsync, notify } from './dialog';
import { colors, spacing } from './theme';

function time(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** この端末に記録があるか（同期に加わると置き換わるので確かめる） */
export function useHasLocalRecords(): boolean {
  const { transactions, allAccounts } = useData();
  return transactions.length > 0 || allAccounts.length > 1 || allAccounts.some((a) => a.balance !== 0);
}

/** 同期コードで同期に加わる（この端末に記録があれば、置き換わることを確かめる）。加わったら true */
export async function joinWithConfirm(input: string, hasLocalRecords: boolean): Promise<boolean> {
  const code = normalizeSyncCode(input);
  if (!code) {
    notify('同期コードの形が違います', '「ABCD-EFGH-…」の 26 文字（区切りの「-」は無くても大丈夫）を入れてください。');
    return false;
  }
  if (
    hasLocalRecords &&
    !(await confirmAsync(
      'この端末のデータは置き換わります',
      '同期しているデータを読み込み、この端末に今あるデータは消えます。残したいときは、先に「バックアップ」で保存してください。',
    ))
  ) {
    return false;
  }
  try {
    await joinSync(code);
    notify('同期を始めました', 'ほかの端末と同じデータになりました。これからの変更は自動で同期します。');
    return true;
  } catch (e) {
    notify('同期できませんでした', e instanceof SyncError ? e.message : 'しばらくしてからもう一度試してください。');
    return false;
  }
}

/** 設定タブの「別の端末と同期」 */
export function SyncCard() {
  const status = useSyncStatus();
  const hasLocalRecords = useHasLocalRecords();
  const [input, setInput] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    try {
      await startSync();
      setShowCode(true);
    } catch (e) {
      notify(
        '同期を始められませんでした',
        e instanceof SyncError ? e.message : 'しばらくしてからもう一度試してください。',
      );
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    setBusy(true);
    try {
      if (await joinWithConfirm(input, hasLocalRecords)) setInput('');
    } finally {
      setBusy(false);
    }
  }

  async function toggleQr(code: string) {
    if (qr) {
      setQr(null);
      return;
    }
    setQr(await QRCode.toDataURL(syncLink(formatSyncCode(code)), { margin: 1, width: 220 }));
  }

  async function copyLink(code: string) {
    try {
      await navigator.clipboard.writeText(syncLink(formatSyncCode(code)));
      notify(
        'リンクをコピーしました',
        'ほかの端末でこのリンクを開くと同期できます。リンクは自分だけで使ってください。',
      );
    } catch {
      notify('コピーできませんでした', `ほかの端末で同期コード ${formatSyncCode(code)} を入れてください。`);
    }
  }

  async function stop() {
    if (
      !(await confirmAsync('この端末の同期をやめますか？', 'データはこの端末に残ります。ほかの端末の同期は続きます。'))
    )
      return;
    stopSync();
    setQr(null);
    setShowCode(false);
  }

  async function remove() {
    if (
      !(await confirmAsync(
        '同期のデータを消しますか？',
        '保存先のデータを消し、すべての端末で同期できなくなります（各端末のデータは残ります）。',
      ))
    ) {
      return;
    }
    try {
      await deleteSyncData();
      setQr(null);
      setShowCode(false);
    } catch (e) {
      notify('消せませんでした', e instanceof SyncError ? e.message : 'しばらくしてからもう一度試してください。');
    }
  }

  if (status.state === 'off' || !status.code) {
    return (
      <Card>
        <SectionTitle title="別の端末と同期" />
        <Text style={styles.hint}>
          スマホとパソコンなど、ほかの端末と同じデータを使えます。ログインは要りません。「同期コード」を作り、ほかの端末でそのコードを入れます。データはこの端末の中で暗号化してから保存するので、保存先でも中身は読めません。
        </Text>
        <Button title="この端末で同期を始める" onPress={start} disabled={busy} />
        <Text style={styles.label}>ほかの端末で作った同期コードがあるとき</Text>
        <Input
          value={input}
          onChangeText={setInput}
          placeholder="ABCD-EFGH-…"
          autoCapitalize="characters"
          autoCorrect={false}
          accessibilityLabel="同期コード"
        />
        <Button title="このコードで同期する" variant="secondary" onPress={join} disabled={busy || !input.trim()} />
      </Card>
    );
  }

  const code = status.code;
  return (
    <Card>
      <SectionTitle title="別の端末と同期" action={<TextLink title="今すぐ同期" onPress={() => void syncNow()} />} />
      <Text style={[styles.status, status.state === 'error' && styles.error]}>
        {status.state === 'syncing'
          ? '同期しています…'
          : status.state === 'error' || status.state === 'conflict'
            ? status.message
            : status.lastSyncedAt
              ? `同期済み（${time(status.lastSyncedAt)}）`
              : '同期しています'}
      </Text>
      {status.state === 'conflict' ? (
        <View style={styles.actions}>
          <TextLink title="この端末の内容を残す" onPress={() => void resolveConflict('local')} />
          <TextLink title="ほかの端末の内容を使う" onPress={() => void resolveConflict('remote')} />
        </View>
      ) : null}
      <Text style={styles.hint}>
        ほかの端末では、設定の「別の端末と同期」で同期コードを入れるか、下のリンク・QR
        コードを開きます。同期コードを知っている人は誰でもデータを読み書きできるので、人に教えないでください。
      </Text>
      <View style={styles.codeRow}>
        <Text style={styles.code} selectable>
          {showCode ? formatSyncCode(code) : '••••-••••-••••-••••-••••-••••-••'}
        </Text>
        <TextLink title={showCode ? '隠す' : '表示'} onPress={() => setShowCode(!showCode)} />
      </View>
      <View style={styles.actions}>
        <TextLink title={qr ? 'QR コードを閉じる' : 'QR コードを出す'} onPress={() => void toggleQr(code)} />
        <TextLink title="リンクをコピー" onPress={() => void copyLink(code)} />
      </View>
      {qr ? <Image source={{ uri: qr }} style={styles.qr} accessibilityLabel="同期用の QR コード" /> : null}
      <Text style={styles.hint}>レシートの写真（未登録のレシート）は同期しません。</Text>
      <View style={styles.actions}>
        <TextLink title="この端末の同期をやめる" onPress={() => void stop()} />
        <TextLink title="同期のデータを消す" onPress={() => void remove()} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  label: { fontSize: 13, fontWeight: '600', color: colors.text, marginTop: spacing.sm },
  status: { fontSize: 14, fontWeight: '600', color: colors.income },
  error: { color: colors.danger },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  code: { flex: 1, minWidth: 0, fontSize: 15, fontWeight: '700', color: colors.text, fontFamily: 'monospace' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.lg },
  qr: { width: 220, height: 220, alignSelf: 'center' },
});

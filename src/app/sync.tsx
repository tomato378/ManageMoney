import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import { useSyncStatus } from '@/data/sync';
import { formatSyncCode, normalizeSyncCode } from '@/lib/syncCrypto';
import { Button, Card, Screen } from '@/ui/components';
import { joinWithConfirm, useHasLocalRecords } from '@/ui/SyncCard';
import { colors } from '@/ui/theme';

/** 共有リンク（/sync#同期コード）を開いたときの画面。コードは # のあとなのでサーバーには送られない */
function codeFromLink(): string | null {
  if (typeof window === 'undefined') return null;
  return normalizeSyncCode(decodeURIComponent(window.location.hash.replace(/^#/, '')));
}

export default function SyncScreen() {
  const [code] = useState(codeFromLink);
  const status = useSyncStatus();
  const hasLocalRecords = useHasLocalRecords();
  const [busy, setBusy] = useState(false);
  const already = status.code !== null && status.code === code;

  async function join() {
    if (!code) return;
    setBusy(true);
    const joined = await joinWithConfirm(code, hasLocalRecords);
    setBusy(false);
    if (joined) router.replace('/');
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: '別の端末と同期' }} />
      <Card>
        {!code ? (
          <Text style={styles.text}>
            リンクに同期コードが入っていません。設定タブの「別の端末と同期」で同期コードを入れてください。
          </Text>
        ) : already ? (
          <Text style={styles.text}>この端末はもうこの同期コードで同期しています。</Text>
        ) : (
          <>
            <Text style={styles.text}>
              同期コード {formatSyncCode(code)} のデータを読み込んで、この端末を同期します。
            </Text>
            {hasLocalRecords ? (
              <Text style={styles.warn}>この端末に今あるデータは、同期しているデータに置き換わります。</Text>
            ) : null}
            <Button title="この端末を同期する" onPress={join} disabled={busy} />
          </>
        )}
        <Button title="ホームへ" variant="secondary" onPress={() => router.replace('/')} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 14, color: colors.text, lineHeight: 21 },
  warn: { fontSize: 13, color: colors.danger, lineHeight: 20 },
});

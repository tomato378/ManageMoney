import { router, Stack } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { addReceipt } from '@/data/receiptInbox';
import { useReceiptCapture } from '@/ui/receiptPhotos';
import { colors, spacing } from '@/ui/theme';

type CameraState = { status: 'starting' } | { status: 'ready' } | { status: 'error'; message: string };

function cameraErrorMessage(error: unknown): string {
  const name = (error as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'カメラの使用が許可されていません。ブラウザの設定でこのサイトのカメラを許可してください。';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'カメラが見つかりませんでした。';
  if (name === 'NotReadableError') return 'カメラをほかのアプリが使っているため開けませんでした。';
  return `カメラを開けませんでした（${name ?? String(error)}）`;
}

/**
 * レシートを続けて撮る画面。シャッターを押すたびに未登録のレシートに保存し、カメラはそのまま次を撮れる。
 * ブラウザの中でカメラを使う（getUserMedia）。使えないときはスマホのカメラアプリで 1 枚ずつ撮る。
 */
export default function CaptureScreen() {
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<CameraState>({ status: 'starting' });
  const [count, setCount] = useState(0);
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const [saving, setSaving] = useState(0);
  const fallback = useReceiptCapture((added) => setCount((c) => c + added));

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamera({ status: 'error', message: 'このブラウザでは画面の中でカメラを使えません。' });
        return;
      }
      try {
        // 背面カメラを、できるだけ高い解像度で（文字が読めるように）
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
          audio: false,
        });
        if (cancelled) return;
        const element = video.current;
        if (element) {
          element.srcObject = stream;
          await element.play().catch(() => {});
        }
        setCamera({ status: 'ready' });
      } catch (error) {
        if (!cancelled) setCamera({ status: 'error', message: cameraErrorMessage(error) });
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  // 最後に撮った写真のサムネイルを、新しいものに替えるたびに解放する
  useEffect(() => {
    if (!lastUrl) return;
    return () => URL.revokeObjectURL(lastUrl);
  }, [lastUrl]);

  async function shoot() {
    const element = video.current;
    if (!element || !element.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = element.videoWidth;
    canvas.height = element.videoHeight;
    canvas.getContext('2d')?.drawImage(element, 0, 0);
    // 撮れたことが分かるよう、一瞬白くする
    setFlash(true);
    setTimeout(() => setFlash(false), 120);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) return;
    setSaving((n) => n + 1);
    const id = await addReceipt(blob);
    setSaving((n) => n - 1);
    if (id) {
      setCount((c) => c + 1);
      setLastUrl(URL.createObjectURL(blob));
    }
  }

  function done() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ headerShown: false }} />

      <View style={styles.viewfinder}>
        <video
          ref={video}
          autoPlay
          playsInline
          muted
          aria-label="カメラの映像"
          style={{ width: '100%', height: '100%', objectFit: 'contain', backgroundColor: '#000' }}
        />
        {flash ? <View style={styles.flash} /> : null}
        {camera.status === 'starting' ? <Text style={styles.message}>カメラを起動しています…</Text> : null}
        {camera.status === 'error' ? (
          <View style={styles.errorBox}>
            <Text style={styles.message}>{camera.message}</Text>
            <Pressable onPress={fallback.openCamera} style={styles.fallbackButton} accessibilityRole="button">
              <Text style={styles.fallbackText}>📷 カメラアプリで撮る（1 枚ずつ）</Text>
            </Pressable>
            {fallback.inputs}
          </View>
        ) : null}
        <Text style={styles.tip}>レシート全体が入るように、明るい場所で真上から</Text>
      </View>

      <View style={styles.controls}>
        <View style={styles.side}>
          {lastUrl ? <Image source={{ uri: lastUrl }} style={styles.thumb} resizeMode="cover" /> : null}
          <Text style={styles.count}>
            {count} 枚{saving > 0 ? '（保存中）' : ''}
          </Text>
        </View>
        <Pressable
          onPress={shoot}
          disabled={camera.status !== 'ready'}
          style={({ pressed }) => [
            styles.shutter,
            camera.status !== 'ready' && styles.disabled,
            pressed && styles.shutterPressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="シャッター"
        >
          <View style={styles.shutterInner} />
        </Pressable>
        <View style={styles.side}>
          <Pressable onPress={done} style={styles.doneButton} accessibilityRole="button">
            <Text style={styles.doneText}>完了</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  viewfinder: { flex: 1, position: 'relative' },
  flash: { ...FILL, backgroundColor: '#FFFFFF', opacity: 0.7 },
  message: { color: '#FFFFFF', fontSize: 15, textAlign: 'center', padding: spacing.lg, lineHeight: 22 },
  errorBox: { ...FILL, justifyContent: 'center', alignItems: 'center', gap: spacing.lg },
  fallbackButton: { backgroundColor: colors.primary, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 14 },
  fallbackText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  tip: { position: 'absolute', top: 16, left: 0, right: 0, textAlign: 'center', color: '#FFFFFFCC', fontSize: 13 },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
    paddingBottom: spacing.xl,
    backgroundColor: '#000',
  },
  side: { width: 80, alignItems: 'center', gap: 4 },
  thumb: { width: 48, height: 64, borderRadius: 6, borderWidth: 2, borderColor: '#FFFFFF' },
  count: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  shutter: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 4,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterPressed: { transform: [{ scale: 0.92 }] },
  shutterInner: { width: 60, height: 60, borderRadius: 30, backgroundColor: '#FFFFFF' },
  disabled: { opacity: 0.4 },
  doneButton: { backgroundColor: '#FFFFFF', borderRadius: 20, paddingHorizontal: 18, paddingVertical: 10 },
  doneText: { color: '#000', fontSize: 15, fontWeight: '700' },
});

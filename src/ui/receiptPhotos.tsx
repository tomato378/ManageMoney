import { useEffect, useRef, useState } from 'react';

import { addReceipt, getReceiptImage } from '@/data/receiptInbox';
import { formatDate, toDateString } from '@/lib/date';

/** 撮った日時「12月3日(水) 14:05」 */
export function formatTakenAt(createdAt: number): string {
  const d = new Date(createdAt);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${formatDate(toDateString(d))} ${time}`;
}

/** 保存しておいたレシート写真を、画面に出せる URL にする（表示しなくなったら解放） */
export function useReceiptImageUrl(id: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    getReceiptImage(id).then((blob) => {
      if (cancelled || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);
  return url;
}

/**
 * レシートを撮って（または選んで）未登録のレシートに保存する。
 * openCamera はすぐカメラを開き、openGallery は複数枚まとめて選べる。
 */
export function useReceiptCapture(onAdded?: (count: number) => void) {
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);

  async function save(files: File[]) {
    let count = 0;
    for (const file of files) if (await addReceipt(file)) count++;
    if (count > 0) onAdded?.(count);
  }

  const inputs = (
    <>
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="レシートをカメラで撮る"
        style={{ display: 'none' }}
        onChange={(event) => {
          // 入力を空に戻す前にファイルを取り出しておく
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          save(files);
        }}
      />
      <input
        ref={gallery}
        type="file"
        accept="image/*"
        multiple
        aria-label="レシートの写真を選ぶ"
        style={{ display: 'none' }}
        onChange={(event) => {
          // 入力を空に戻す前にファイルを取り出しておく
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          save(files);
        }}
      />
    </>
  );

  return { inputs, openCamera: () => camera.current?.click(), openGallery: () => gallery.current?.click() };
}

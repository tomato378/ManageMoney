import type Tesseract from 'tesseract.js';

import { prepareForOcr } from './imagePrep';

/**
 * レシート画像をブラウザ内で文字認識する（Tesseract.js）。画像は外部に送信しない。
 * エンジンと日本語モデルは自分のサイトの /ocr/ から読む（scripts/copy-ocr-assets.mjs がコピー）。
 * 店名・品目・合計を続けて読むので、ワーカーは使い回し、画面を離れるときに disposeOcr() で片付ける。
 */

export interface OcrProgress {
  /** 画面に出す説明 */
  label: string;
  /** 0〜1 */
  ratio: number;
}

/**
 * 文字の大きさをそろえるための画像の幅。レシートは 1 行の文字数がほぼ決まっているので、
 * 幅をそろえると文字の大きさも Tesseract が読みやすい大きさ（1 文字 30px 前後）になる。
 * 近づけて撮った写真をそのまま大きく使うと、文字が大きすぎてかえって読めない（計測済み）。
 */
const TARGET_WIDTH = 1000;
/** 縦に長すぎる写真で処理が重くならないようにする上限 */
const MAX_HEIGHT = 6000;

/** 大きさをそろえ、影を消してコントラストを上げ、文字認識しやすい画像にする */
async function prepareImage(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(3, TARGET_WIDTH / bitmap.width, MAX_HEIGHT / bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return file;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const gray = prepareForOcr(image.data, canvas.width, canvas.height);
  for (let i = 0; i < gray.length; i++) {
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = gray[i];
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? file), 'image/png'));
}

function progressOf(message: Tesseract.LoggerMessage): OcrProgress {
  // 準備（エンジン・日本語モデルの読み込み）を前半 30%、認識を後半 70% として表示する
  if (message.status === 'recognizing text') {
    return { label: '文字を読み取り中', ratio: 0.3 + message.progress * 0.7 };
  }
  return { label: '読み取りの準備中（初回は少し時間がかかります）', ratio: Math.min(0.3, message.progress * 0.3) };
}

let workerPromise: Promise<Tesseract.Worker> | null = null;
let reportProgress: ((progress: OcrProgress) => void) | null = null;

function getWorker(): Promise<Tesseract.Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker, OEM, PSM } = await import('tesseract.js');
      // ワーカーは blob URL から動くので、相対パスではなく絶対 URL で渡す
      const base = `${window.location.origin}/ocr`;
      const worker = await createWorker('jpn', OEM.LSTM_ONLY, {
        workerPath: `${base}/worker.min.js`,
        corePath: `${base}/core`,
        langPath: `${base}/lang`,
        logger: (message) => reportProgress?.(progressOf(message)),
      });
      // 近づけて撮った一部分なので「1つの文字ブロック」として読み、品名と値段の間の空白を残す
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' });
      return worker;
    })();
    // 失敗したら次回に作り直せるようにする
    workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

/** 写真 1 枚の文字を読む。同時に読むのは 1 枚だけ（呼び出し側でボタンを止める） */
export async function recognize(file: Blob, onProgress: (progress: OcrProgress) => void): Promise<string> {
  reportProgress = onProgress;
  onProgress({ label: '画像を準備中', ratio: 0 });
  try {
    const [worker, image] = await Promise.all([getWorker(), prepareImage(file)]);
    const result = await worker.recognize(image);
    return result.data.text;
  } finally {
    reportProgress = null;
  }
}

/** 読み取り画面を離れるときにワーカーを止めてメモリを空ける */
export function disposeOcr() {
  const pending = workerPromise;
  workerPromise = null;
  pending?.then((worker) => worker.terminate()).catch(() => {});
}

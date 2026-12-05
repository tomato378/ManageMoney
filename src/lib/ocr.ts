import type Tesseract from 'tesseract.js';

import { prepareForOcr } from './imagePrep';
import { cardRereadLine, isCardNumberLine, lastFourDigits } from './receipt';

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
async function prepareImage(file: Blob): Promise<{ image: Blob; canvas: HTMLCanvasElement | null }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(3, TARGET_WIDTH / bitmap.width, MAX_HEIGHT / bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { image: file, canvas: null };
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
  const prepared = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob ?? file), 'image/png'));
  return { image: prepared, canvas };
}

function progressOf(message: Tesseract.LoggerMessage): OcrProgress {
  // 準備（エンジン・日本語モデルの読み込み）を前半 30%、認識を後半 70% として表示する
  if (message.status === 'recognizing text') {
    return { label: '文字を読み取り中', ratio: 0.3 + message.progress * 0.7 };
  }
  return { label: '読み取りの準備中（初回は少し時間がかかります）', ratio: Math.min(0.3, message.progress * 0.3) };
}

let workerPromise: Promise<Tesseract.Worker> | null = null;
let PSM: typeof Tesseract.PSM | null = null;
let reportProgress: ((progress: OcrProgress) => void) | null = null;

function getWorker(): Promise<Tesseract.Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const tesseract = await import('tesseract.js');
      const { createWorker, OEM } = tesseract;
      PSM = tesseract.PSM;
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

/**
 * カード番号の行だけを、数字と「*」「X」「-」しか読まない設定でもう一度読み、下4桁を返す。
 * 日本語の設定のままだと「****」が漢字（「天」「赤」など）に読まれて、数字まで崩れるため。
 */
async function rereadCardNumber(
  worker: Tesseract.Worker,
  canvas: HTMLCanvasElement,
  blocks: Tesseract.Block[] | null,
): Promise<string | null> {
  if (!PSM) return null;
  const lines = (blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  const candidates = lines.filter((line) => isCardNumberLine(line.text)).slice(0, 2);
  if (candidates.length === 0) return null;
  // Tesseract の rectangle 指定はこの用途ではうまく読めなかったので、行を自分で切り出して読む
  await worker.setParameters({ tessedit_char_whitelist: '0123456789*X-' });
  try {
    for (const line of candidates) {
      // 行の上下に少し余白をとり、横は番号が右端に離れて印字されていても入るよう画像の幅いっぱい
      const pad = Math.round((line.bbox.y1 - line.bbox.y0) * 0.3);
      const top = Math.max(0, line.bbox.y0 - pad);
      const height = Math.min(canvas.height - top, line.bbox.y1 - line.bbox.y0 + pad * 2);
      const crop = document.createElement('canvas');
      crop.width = canvas.width;
      crop.height = height;
      crop.getContext('2d')?.drawImage(canvas, 0, top, canvas.width, height, 0, 0, canvas.width, height);
      const blob = await new Promise<Blob | null>((resolve) => crop.toBlob(resolve, 'image/png'));
      if (!blob) continue;
      const last4 = lastFourDigits((await worker.recognize(blob)).data.text);
      if (last4) return last4;
    }
    return null;
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: '' });
  }
}

/**
 * 写真 1 枚の文字を読む。同時に読むのは 1 枚だけ（呼び出し側でボタンを止める）。
 * readCardNumber のときは、カード番号の行を数字だけで読み直した結果を最後の行に足す。
 */
export async function recognize(
  file: Blob,
  onProgress: (progress: OcrProgress) => void,
  { readCardNumber = false }: { readCardNumber?: boolean } = {},
): Promise<string> {
  reportProgress = onProgress;
  onProgress({ label: '画像を準備中', ratio: 0 });
  try {
    const [worker, { image, canvas }] = await Promise.all([getWorker(), prepareImage(file)]);
    const result = await worker.recognize(image, {}, { text: true, blocks: readCardNumber });
    if (!readCardNumber || !canvas) return result.data.text;
    reportProgress = null; // 読み直しの進み具合は出さない
    const last4 = await rereadCardNumber(worker, canvas, result.data.blocks);
    return last4 ? `${result.data.text.trimEnd()}\n${cardRereadLine(last4)}` : result.data.text;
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

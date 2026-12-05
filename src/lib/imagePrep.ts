/**
 * 写真を文字認識しやすい画像にする前処理（純粋関数）。
 * 片側に影がかかった写真や、感熱紙の薄い印字でも読めるように、
 *   1. 明るさだけにする
 *   2. 周りの平均の明るさ（＝紙の色と影）で割って影を消す
 *   3. 一番暗い所〜一番明るい所を 0〜255 に引き伸ばす
 * の順に処理する。ブラウザの canvas の filter（古い iPhone では使えない）には頼らない。
 */

/** RGBA の画素列から明るさ（0〜255）の配列を作る */
export function toGray(rgba: ArrayLike<number>, pixelCount: number): Uint8ClampedArray {
  const gray = new Uint8ClampedArray(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    gray[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  return gray;
}

/**
 * 各画素を「周り（半径 radius の四角）の平均の明るさ」で割り、紙の色や影のムラを消す。
 * 文字は周りより暗いので暗いまま残り、紙の部分は影があってもほぼ白になる。
 */
export function flattenBackground(gray: ArrayLike<number>, width: number, height: number, radius: number) {
  // 積分画像で、任意の四角形の明るさの合計を O(1) で求める
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      rowSum += gray[y * width + x];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + rowSum;
    }
  }
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(width, x + radius + 1);
      const sum =
        integral[y2 * stride + x2] -
        integral[y1 * stride + x2] -
        integral[y2 * stride + x1] +
        integral[y1 * stride + x1];
      const background = sum / ((x2 - x1) * (y2 - y1));
      const value = gray[y * width + x];
      // 周りより明るい画素は紙とみなして白にする
      out[y * width + x] = (value / Math.max(1, background, value)) * 255;
    }
  }
  return out;
}

/** 暗い方・明るい方の端（clip の割合）を除いて、残りを 0〜255 に引き伸ばす */
export function stretchContrast(gray: Uint8ClampedArray, clip = 0.01): Uint8ClampedArray {
  const histogram = new Array<number>(256).fill(0);
  for (const v of gray) histogram[v]++;
  const limit = gray.length * clip;
  let low = 0;
  for (let acc = histogram[0]; low < 255 && acc <= limit; acc += histogram[++low]);
  let high = 255;
  for (let acc = histogram[255]; high > 0 && acc <= limit; acc += histogram[--high]);
  // 明るさの幅がほとんどない（真っ白な紙だけなど）ときは引き伸ばさない
  if (high - low < 8) return Uint8ClampedArray.from(gray);
  const out = new Uint8ClampedArray(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = ((gray[i] - low) * 255) / (high - low);
  return out;
}

/** 文字認識用の明るさの配列を作る。影を消す範囲は画像の幅の 1/25 */
export function prepareForOcr(rgba: ArrayLike<number>, width: number, height: number): Uint8ClampedArray {
  const gray = toGray(rgba, width * height);
  const flat = flattenBackground(gray, width, height, Math.max(1, Math.round(width / 25)));
  return stretchContrast(flat);
}

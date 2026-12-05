import { flattenBackground, prepareForOcr, stretchContrast, toGray } from '../imagePrep';

/** 左から右へ暗くなる影がかかった紙に、薄い文字（周りの 7 割の明るさ）を置いた画像 */
function shadowedPaper(width: number, height: number, text: [number, number][]) {
  const gray = new Uint8ClampedArray(width * height);
  const shade = (x: number) => 240 - (x / width) * 140; // 240 → 100
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) gray[y * width + x] = shade(x);
  for (const [x, y] of text) gray[y * width + x] = shade(x) * 0.7;
  return gray;
}

describe('toGray', () => {
  it('RGBA から明るさを出す', () => {
    expect(Array.from(toGray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255], 3))).toEqual([255, 0, 76]);
  });
});

describe('flattenBackground', () => {
  const width = 60;
  const height = 10;
  const text: [number, number][] = [
    [3, 5],
    [30, 5],
    [57, 5],
  ];
  const flat = flattenBackground(shadowedPaper(width, height, text), width, height, 4);

  it('影がかかった紙は明るい所も暗い所もほぼ白になる', () => {
    for (const x of [1, 20, 45, 58]) expect(flat[1 * width + x]).toBeGreaterThanOrEqual(250);
  });

  it('文字は影の位置に関係なく同じくらいの暗さで残る', () => {
    const values = text.map(([x, y]) => flat[y * width + x]);
    for (const v of values) expect(v).toBeLessThan(200);
    expect(Math.max(...values) - Math.min(...values)).toBeLessThan(15);
  });
});

describe('stretchContrast', () => {
  it('薄い範囲（150〜210）を 0〜255 に引き伸ばす', () => {
    const gray = new Uint8ClampedArray([150, 170, 190, 210]);
    expect(Array.from(stretchContrast(gray, 0))).toEqual([0, 85, 170, 255]);
  });

  it('明るさの幅がない画像（真っ白な紙）はそのまま', () => {
    expect(Array.from(stretchContrast(new Uint8ClampedArray([255, 255]), 0))).toEqual([255, 255]);
  });
});

describe('prepareForOcr', () => {
  it('影のある薄い文字が、白い紙の上の濃い文字になる', () => {
    const width = 100;
    const height = 20;
    const text: [number, number][] = [
      [10, 10],
      [50, 10],
      [90, 10],
    ];
    const gray = shadowedPaper(width, height, text);
    const rgba = new Uint8ClampedArray(width * height * 4);
    gray.forEach((v, i) => rgba.set([v, v, v, 255], i * 4));
    const out = prepareForOcr(rgba, width, height);
    for (const [x, y] of text) expect(out[y * width + x]).toBeLessThan(60);
    expect(out[2 * width + 90]).toBeGreaterThanOrEqual(250);
  });
});

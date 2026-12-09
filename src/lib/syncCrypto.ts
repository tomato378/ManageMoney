/**
 * 同期コードと、同期するデータの暗号化（端末の中だけで行う。Web Crypto を使う）。
 * - 同期コード：ランダム 128 ビットを base32（26 文字）で。4 文字ごとに「-」で区切って見せる
 * - 保存場所の ID：SHA-256("managemoney:id:" + コード) の hex（サーバーにはこれだけが届く）
 * - 暗号鍵：コードから HKDF で導いた AES-GCM-256
 * - 中身：JSON → gzip（使えれば）→ AES-GCM → base64。先頭 1 バイトが形式（1 = 圧縮なし、2 = gzip）
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 0/O・1/I を除いた 32 文字
const CODE_LENGTH = 26;

export function generateSyncCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(17));
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < CODE_LENGTH) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

/** 入力されたコードを整える（区切り・空白・全角・小文字を直す）。形が違えば null */
export function normalizeSyncCode(input: string): string | null {
  const code = input
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s\-ー－]/g, '');
  if (code.length !== CODE_LENGTH || [...code].some((c) => !ALPHABET.includes(c))) return null;
  return code;
}

/** 見せる形「ABCD-EFGH-…」 */
export function formatSyncCode(code: string): string {
  return code.match(/.{1,4}/g)!.join('-');
}

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function syncId(code: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(`managemoney:id:${code}`)));
}

async function syncKey(code: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', encoder.encode(code), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('managemoney:sync'), info: encoder.encode('data-key') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

const canCompress = () => typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

export async function encryptSyncData(code: string, value: unknown, compress = canCompress()): Promise<string> {
  const plain = encoder.encode(JSON.stringify(value));
  const body = compress ? await pipe(plain, new CompressionStream('gzip')) : plain;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await syncKey(code), body as BufferSource),
  );
  const out = new Uint8Array(1 + iv.length + sealed.length);
  out[0] = compress ? 2 : 1;
  out.set(iv, 1);
  out.set(sealed, 1 + iv.length);
  return toBase64(out);
}

/** 復号できない（コードが違う・壊れている）ときは例外 */
export async function decryptSyncData(code: string, text: string): Promise<unknown> {
  const bytes = fromBase64(text);
  const format = bytes[0];
  if (format !== 1 && format !== 2) throw new Error('unknown format');
  const iv = bytes.slice(1, 13);
  const opened = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await syncKey(code), bytes.slice(13)),
  );
  const plain = format === 2 ? await pipe(opened, new DecompressionStream('gzip')) : opened;
  return JSON.parse(new TextDecoder().decode(plain));
}

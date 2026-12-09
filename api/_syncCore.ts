/**
 * 同期データの保存（サーバー側の処理。保存先を差し替えられるようにして、テストではメモリを使う）。
 * 中身は端末で暗号化された文字列で、サーバーは読めない。ID も同期コードから端末で作ったハッシュ。
 */

export interface SyncRecord {
  rev: number;
  data: string;
  updatedAt: string;
}

export interface SyncStore {
  get(id: string): Promise<SyncRecord | null>;
  /** rev が baseRev と同じときだけ保存する。保存できたら新しい rev、できなければ null */
  put(id: string, baseRev: number, data: string, updatedAt: string): Promise<number | null>;
  delete(id: string): Promise<void>;
}

/** 1 件の大きさの上限（暗号化して base64 にしたあと） */
export const MAX_DATA_LENGTH = 900_000;

const ID = /^[0-9a-f]{64}$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export async function handleGet(store: SyncStore, url: URL): Promise<Response> {
  const id = url.searchParams.get('id') ?? '';
  if (!ID.test(id)) return json({ error: 'bad id' }, 400);
  const record = await store.get(id);
  return record ? json(record) : json({ error: 'not found' }, 404);
}

export async function handlePut(store: SyncStore, body: unknown, now = new Date()): Promise<Response> {
  if (typeof body !== 'object' || body === null) return json({ error: 'bad body' }, 400);
  const { id, baseRev, data } = body as Record<string, unknown>;
  if (typeof id !== 'string' || !ID.test(id)) return json({ error: 'bad id' }, 400);
  if (typeof baseRev !== 'number' || !Number.isInteger(baseRev) || baseRev < 0) {
    return json({ error: 'bad rev' }, 400);
  }
  if (typeof data !== 'string' || data.length === 0) return json({ error: 'bad data' }, 400);
  if (data.length > MAX_DATA_LENGTH) return json({ error: 'too large' }, 413);
  const rev = await store.put(id, baseRev, data, now.toISOString());
  if (rev !== null) return json({ rev });
  // ほかの端末が先に保存していた：最新を返す
  const current = await store.get(id);
  return json(current ?? { rev: 0, data: null, updatedAt: null }, 409);
}

export async function handleDelete(store: SyncStore, url: URL): Promise<Response> {
  const id = url.searchParams.get('id') ?? '';
  if (!ID.test(id)) return json({ error: 'bad id' }, 400);
  await store.delete(id);
  return json({ ok: true });
}

export function notConfigured(): Response {
  return json({ error: 'not configured' }, 503);
}

/** テスト・E2E 用のメモリの保存先 */
export function memoryStore(): SyncStore {
  const items = new Map<string, SyncRecord>();
  return {
    async get(id) {
      return items.get(id) ?? null;
    },
    async put(id, baseRev, data, updatedAt) {
      const current = items.get(id)?.rev ?? 0;
      if (current !== baseRev) return null;
      items.set(id, { rev: current + 1, data, updatedAt });
      return current + 1;
    },
    async delete(id) {
      items.delete(id);
    },
  };
}

// rev が同じときだけ保存する（比べて保存するまでを 1 回で）
const PUT_SCRIPT = `
local cur = tonumber(redis.call('HGET', KEYS[1], 'rev') or '0')
if cur ~= tonumber(ARGV[1]) then return -1 end
local nextRev = cur + 1
redis.call('HSET', KEYS[1], 'rev', nextRev, 'data', ARGV[2], 'updatedAt', ARGV[3])
return nextRev
`;

/** Upstash Redis（REST）の保存先。fetch だけで呼ぶ */
export function upstashStore(url: string, token: string): SyncStore {
  const key = (id: string) => `managemoney:sync:${id}`;
  async function command(args: (string | number)[]): Promise<unknown> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    const body = (await res.json()) as { result?: unknown; error?: string };
    if (!res.ok || body.error) throw new Error(body.error ?? `upstash ${res.status}`);
    return body.result;
  }
  return {
    async get(id) {
      const result = (await command(['HGETALL', key(id)])) as string[] | null;
      if (!result || result.length === 0) return null;
      const fields: Record<string, string> = {};
      for (let i = 0; i + 1 < result.length; i += 2) fields[result[i]] = result[i + 1];
      if (!fields.data) return null;
      return { rev: Number(fields.rev), data: fields.data, updatedAt: fields.updatedAt };
    },
    async put(id, baseRev, data, updatedAt) {
      const rev = Number(await command(['EVAL', PUT_SCRIPT, 1, key(id), baseRev, data, updatedAt]));
      return rev < 0 ? null : rev;
    },
    async delete(id) {
      await command(['DEL', key(id)]);
    },
  };
}

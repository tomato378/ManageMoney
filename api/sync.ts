import { handleDelete, handleGet, handlePut, notConfigured, upstashStore, type SyncStore } from './_syncCore';

/**
 * 別の端末との同期の保存先（Vercel Function）。
 * 保存先は Vercel Marketplace の Upstash Redis（つなぐと KV_REST_API_URL / KV_REST_API_TOKEN が入る）。
 */
declare const process: { env: Record<string, string | undefined> };

function store(): SyncStore | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? upstashStore(url, token) : null;
}

export async function GET(request: Request): Promise<Response> {
  const s = store();
  return s ? handleGet(s, new URL(request.url)) : notConfigured();
}

export async function PUT(request: Request): Promise<Response> {
  const s = store();
  if (!s) return notConfigured();
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    // 下で 400 にする
  }
  return handlePut(s, body);
}

export async function DELETE(request: Request): Promise<Response> {
  const s = store();
  return s ? handleDelete(s, new URL(request.url)) : notConfigured();
}

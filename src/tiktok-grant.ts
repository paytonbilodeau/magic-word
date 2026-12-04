import { z } from 'zod';
import type { Env } from './setter';

const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const bytes = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
type Pair = { access: string; refresh: string; scope: string };
type Row = { encrypted: string | null; expires: number; lease_until: number };
const renewed = z.object({
  code: z.literal(0),
  data: z.object({
    open_id: z.string(), token_type: z.literal('Bearer'), access_token: z.string().min(1),
    refresh_token: z.string().min(1), expires_in: z.int().positive(), scope: z.string(),
  }),
});

export async function tikTokToken(env: Env, permission = 'message.list.send'): Promise<string> {
  if (!env.TIKTOK_REFRESH_TOKEN) {
    if (!env.TIKTOK_ACCESS_TOKEN) throw Error('TikTok requires owner authorization.');
    return env.TIKTOK_ACCESS_TOKEN;
  }
  // A fresh manual authorization starts a separate grant. Stored rows never contain either token in plaintext.
  const grantId = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([
    env.TIKTOK_APP_ID, env.TIKTOK_BUSINESS_ID, env.TIKTOK_REFRESH_TOKEN,
  ])))));
  const input = await crypto.subtle.importKey('raw', encoder.encode(env.TIKTOK_APP_SECRET!), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: bytes(grantId), info: encoder.encode('magic-word/tiktok-grant/v1'),
  }, input, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const use = (pair: Pair) => {
    if (!pair.scope.split(/[ ,]+/).includes(permission)) throw Error('TikTok grant lacks the required permission.');
    return pair.access;
  };
  await env.DB.prepare('INSERT OR IGNORE INTO tiktok_grants(grant_id) VALUES (?1)').bind(grantId).run();
  const deadline = Date.now() + 14_000;
  do {
    const row = await env.DB.prepare('SELECT encrypted,expires,lease_until FROM tiktok_grants WHERE grant_id=?1').bind(grantId).first<Row>();
    if (!row) throw Error('TikTok grant missing.');
    let pair: Pair | null = null;
    if (row.encrypted) {
      const [iv, ciphertext] = row.encrypted.split('.');
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv) }, key, bytes(ciphertext));
      pair = JSON.parse(new TextDecoder().decode(plain)) as Pair;
      if (row.expires > Date.now() + 300_000) return use(pair);
    }
    if (row.lease_until > Date.now()) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      continue;
    }
    const lease = crypto.randomUUID(), now = Date.now();
    const lock = await env.DB.prepare('UPDATE tiktok_grants SET lease=?2,lease_until=?3 WHERE grant_id=?1 AND lease_until<=?4 AND expires=?5')
      .bind(grantId, lease, now + 30_000, now, row.expires).run();
    if (!lock.meta.changes) continue;
    // Let the lease time out on an ambiguous failure; no other process should rotate during this request.
    const response = await fetch('https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: env.TIKTOK_APP_ID, client_secret: env.TIKTOK_APP_SECRET,
        grant_type: 'refresh_token', refresh_token: pair?.refresh ?? env.TIKTOK_REFRESH_TOKEN }),
    });
    const parsed = response.ok && renewed.safeParse(await response.json());
    if (!parsed || !parsed.success || parsed.data.data.open_id !== env.TIKTOK_BUSINESS_ID)
      throw Error('TikTok could not renew the selected account grant.');
    const fresh = parsed.data.data;
    pair = { access: fresh.access_token, refresh: fresh.refresh_token, scope: fresh.scope };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(pair)));
    const wrote = await env.DB.prepare('UPDATE tiktok_grants SET encrypted=?3,expires=?4,lease=NULL,lease_until=0 WHERE grant_id=?1 AND lease=?2')
      .bind(grantId, lease, b64(iv) + '.' + b64(new Uint8Array(ciphertext)), now + fresh.expires_in * 1000).run();
    if (!wrote.meta.changes) throw Error('TikTok grant changed during renewal.');
    return use(pair);
  } while (Date.now() < deadline);
  throw Error('TikTok renewal is already in progress.');
}

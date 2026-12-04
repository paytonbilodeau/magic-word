import { afterEach, expect, it, vi } from 'vitest';
import type { Env } from '../src/setter';
import { tikTokToken } from '../src/tiktok-grant';
import { makeD1 } from './d1shim';
const env = () => ({ DB: makeD1(), TIKTOK_APP_ID: 'app', TIKTOK_APP_SECRET: 'fixture-app-secret',
  TIKTOK_BUSINESS_ID: 'owner', TIKTOK_REFRESH_TOKEN: 'fixture-seed-refresh' }) as Env;
const grant = (n: number, owner = 'owner', scope = 'message.list.send,message.list.read') => Response.json({ code: 0, data: {
  token_type: 'Bearer', access_token: 'access-' + n, refresh_token: 'rotated-' + n, expires_in: 86400, open_id: owner, scope,
} });
afterEach(() => vi.unstubAllGlobals());

it('renews once across concurrent calls, stores encrypted grants, and uses the rotated token at the next renewal', async () => {
  const e = env(), bodies: Record<string,string>[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/');
    bodies.push(JSON.parse(String(init.body)));
    return grant(bodies.length);
  });
  expect(await Promise.all([tikTokToken(e), tikTokToken(e)])).toEqual(['access-1', 'access-1']);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ grant_type: 'refresh_token', client_id: 'app', refresh_token: 'fixture-seed-refresh' });
  const stored = JSON.stringify((await e.DB.prepare('SELECT * FROM tiktok_grants').all()).results);
  for (const field of ['access-1','rotated-1','fixture-seed-refresh','fixture-app-secret']) expect(stored).not.toContain(field);
  await e.DB.prepare('UPDATE tiktok_grants SET expires=1').run();
  expect(await tikTokToken(e)).toBe('access-2');
  expect(bodies[1].refresh_token).toBe('rotated-1');
});
it('rejects cross-account grants and renewals with missing messaging permissions', async () => {
  const e = env();
  vi.stubGlobal('fetch', () => Promise.resolve(grant(1, 'someone-else')));
  await expect(tikTokToken(e)).rejects.toThrow(/selected account/);
  expect((await e.DB.prepare('SELECT encrypted FROM tiktok_grants').first<{ encrypted: string | null }>())?.encrypted).toBeNull();
  const second = env();
  vi.stubGlobal('fetch', () => Promise.resolve(grant(2, 'owner', 'video.publish')));
  await expect(tikTokToken(second)).rejects.toThrow(/permission/);
});

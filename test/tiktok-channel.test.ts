import { afterEach, describe, expect, it, vi } from 'vitest';
import { channelAdmin, channelWebhook } from '../src/channels';
import { hmacHex } from '../src/meta';
import type { Env } from '../src/setter';
import { makeD1 } from './d1shim';
const now = 1_800_000_000_000;
const env = () => ({
  DB: makeD1(), TIKTOK_APP_ID: 'owned-app', TIKTOK_APP_SECRET: 'fixture-secret',
  TIKTOK_BUSINESS_ID: 'owned-business', TIKTOK_ACCESS_TOKEN: 'fixture-owner-token',
} as Env);
const textDM = {
  from_user: { role: 'personal_account', id: 'user' }, to_user: { role: 'business_account', id: 'owned-business' },
  conversation_id: 'opaque/conversation', message_id: 'opaque-message-id', timestamp: now,
  type: 'text', text: { body: 'GUIDE please' },
};
const envelope = (inner = textDM) => ({
  client_key: 'owned-app', user_openid: 'owned-business', event: 'im_receive_msg', create_time: now / 1000,
  content: JSON.stringify(inner),
});
async function request(input: unknown, stamp = now, secret = 'fixture-secret') {
  const body = JSON.stringify(input), t = String(Math.floor(stamp / 1000));
  return new Request('https://worker.invalid/hooks/tiktok', {
    method: 'POST', body, headers: { 'TikTok-Signature': 't=' + t + ',s=' + await hmacHex(secret, t + '.' + body) },
  });
}
const rule = (e: Env, enabled: boolean, confirm?: boolean) => channelAdmin(new Request('https://worker.invalid/admin/api/channels/rule', {
  method: 'POST', body: JSON.stringify({ channel: 'tiktok', enabled, keyword: 'guide', reply: 'Test link', confirm }),
}), e, 'rule', now);
const inbox = async (e: Env) => (await channelAdmin(new Request('https://worker.invalid/admin/api/channels/inbox?channel=tiktok'), e, 'inbox')).json();
afterEach(() => vi.unstubAllGlobals());

describe('TikTok Business Messaging', () => {
  it('keeps drafts off and requires explicit activation even via the direct admin API', async () => {
    const e = env(), fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    expect((await rule(e, false)).status).toBe(200);
    expect((await rule(e, true)).status).toBe(400);
    await channelWebhook(await request(envelope()), e, 'tiktok', now);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await inbox(e)).toMatchObject([{ state: 'received', text: 'GUIDE please' }]);
  });
  it('claims duplicate input once, uses the documented recipient and authenticates the real response envelope', async () => {
    const e = env();
    const fetcher = vi.fn(async () => Response.json({ code: 0, data: { message: { message_id: 'receipt' } } }));
    vi.stubGlobal('fetch', fetcher);
    await rule(e, true, true);
    const req = await request(envelope());
    await Promise.all([channelWebhook(req.clone(), e, 'tiktok', now), channelWebhook(req.clone(), e, 'tiktok', now)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = (fetcher.mock.calls as unknown as [string, RequestInit][])[0];
    expect(url).toBe('https://business-api.tiktok.com/open_api/v1.3/business/message/send/');
    expect(options.headers).toMatchObject({ 'Access-Token': 'fixture-owner-token' });
    expect(JSON.parse(String(options.body))).toEqual({ business_id: 'owned-business', recipient_type: 'CONVERSATION',
      recipient: 'opaque/conversation', message_type: 'TEXT', text: { body: 'Test link' } });
    expect(await inbox(e)).toMatchObject([{ state: 'accepted', provider_id: 'receipt', contact: 'opaque/conversation' }]);
  });
  it('checks app identity, business ownership, event direction, content availability and signature age', async () => {
    const e = env(), fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    await rule(e, true, true);
    for (const payload of [
      { ...envelope(), client_key: 'other' }, { ...envelope(), user_openid: 'other' },
      { ...envelope(), event: 'im_send_msg' }, { ...envelope(), event: 'im_receive_msg_eu' },
      envelope({ ...textDM, to_user: { role: 'business_account', id: 'other' } }),
      envelope({ ...textDM, from_user: { role: 'business_account', id: 'owned-business' } }),
      envelope({ ...textDM, type: 'image' }),
    ]) expect((await channelWebhook(await request(payload), e, 'tiktok', now)).status).toBe(200);
    for (const req of [await request(envelope(), now - 360_000), await request(envelope(), now + 360_000), await request(envelope(), now, 'wrong')])
      expect((await channelWebhook(req, e, 'tiktok', now)).status).toBe(401);
    expect(await inbox(e)).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('retains old inbound text without sending after the provider window', async () => {
    const e = env(), fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    await rule(e, true, true);
    await channelWebhook(await request(envelope({ ...textDM, timestamp: now - 48 * 3600_000 })), e, 'tiktok', now);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await inbox(e)).toMatchObject([{ state: 'received' }]);
  });
  it.each([
    [{ code: 40002 }, 'rejected'], [{ code: 0, data: {} }, 'unknown'],
  ])('records provider rejection or missing ID without retrying', async (reply, state) => {
    const e = env(), fetcher = vi.fn(async () => Response.json(reply)); vi.stubGlobal('fetch', fetcher);
    await rule(e, true, true);
    for (let i = 0; i < 2; i++) await channelWebhook(await request(envelope()), e, 'tiktok', now);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await inbox(e)).toMatchObject([{ state, provider_id: null }]);
  });
});

it('opens two independent offers with real reply buttons and unlocks each only on its own verified tap', async () => {
  const e = env(), requests: Record<string, any>[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ code: 0, data: { message: { message_id: 'receipt-' + requests.length } } });
  });
  for (const keyword of ['cut', 'style']) {
    const setting = { channel: 'tiktok', keyword, reply: 'https://example.invalid/' + keyword, enabled: true, confirm: true,
      tiktok_opening: { question: 'Send the ' + keyword + ' guide?', button: 'Yes please' } };
    expect((await channelAdmin(new Request('https://worker.invalid/admin/api/channels/rule', { method: 'POST', body: JSON.stringify(setting) }), e, 'rule')).status).toBe(200);
    await channelWebhook(await request(envelope({ ...textDM, message_id: keyword, text: { body: keyword } })), e, 'tiktok', now);
  }
  expect(requests).toHaveLength(2);
  for (const offer of requests) {
    expect(offer).toMatchObject({ message_type: 'TEMPLATE', template: { type: 'QA_BUTTON_CARD', buttons: [{ type: 'REPLY', title: 'Yes please' }] } });
    expect(JSON.stringify(offer)).not.toContain('https://example.invalid/');
  }
  const tap = (i: number, mid: string, conversation = textDM.conversation_id) => ({ ...envelope(),
    content: JSON.stringify({ ...textDM, message_id: mid, conversation_id: conversation, text: { body: 'Yes please' },
      reply_source_payload: { reply_source_unique_id: requests[i].template.buttons[0].id, reply_source_msg_id: mid } }) });
  await channelWebhook(await request(tap(0, 'foreign', 'another')), e, 'tiktok', now);
  await channelWebhook(await request(envelope({ ...textDM, message_id: 'typed', text: { body: 'Yes please' } })), e, 'tiktok', now);
  expect(requests).toHaveLength(2);
  for (const i of [1, 0]) {
    const one = await request(tap(i, 'tap' + i)), another = await request(tap(i, 'again' + i));
    await Promise.all([channelWebhook(one, e, 'tiktok', now), channelWebhook(another, e, 'tiktok', now)]);
  }
  expect(requests.slice(2).map((r) => r.text.body)).toEqual(['https://example.invalid/style', 'https://example.invalid/cut']);
});

it('reads only the selected account and projects the official conversation list into safe metadata', async () => {
  const e = env();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const target = new URL(url);
    expect(target.pathname).toBe('/open_api/v1.3/business/message/conversation/list/');
    expect(Object.fromEntries(target.searchParams)).toEqual({ business_id: 'owned-business', conversation_type: 'STRANGER', limit: '3', cursor: '5' });
    expect(init.headers).toMatchObject({ 'Access-Token': 'fixture-owner-token' });
    return Response.json({ code: 0, data: { has_more: true, cursor: 8, conversations: [
      { conversation_id: 'opaque', update_time: now, sensitive_extra: 'excluded' },
    ] } });
  });
  const response = await channelAdmin(new Request('https://worker.invalid/admin/api/channels/tiktok-conversations?type=STRANGER&limit=3&cursor=5&business_id=foreign'), e, 'tiktok-conversations');
  expect(await response.json()).toEqual({ has_more: true, cursor: 8, conversations: [{ conversation_id: 'opaque', update_time: now }] });
});

it('keeps one TikTok DM rule across casing updates; only explicit aliases match and ambiguous aliases stay silent', async () => {
  const e = env();
  const fetcher = vi.fn(async () => Response.json({code:0,data:{message:{message_id:'got'}}}));
  vi.stubGlobal('fetch',fetcher);
  const save = async (keyword: string, aliases?: string[]) => channelAdmin(new Request('https://worker.invalid/admin/api/channels/rule',{
    method:'POST',body:JSON.stringify({channel:'tiktok',keyword,aliases,reply:'offer',enabled:true,confirm:true})
  }),e,'rule',now);
  const send = async (id: string, text: string) => channelWebhook(await request(envelope({...textDM,message_id:id,text:{body:text}})),e,'tiktok',now);
  expect((await save('GUIDE',['Giude','GIUDE','Guide'])).status).toBe(200);
  await save('guide');
  const read = () => channelAdmin(new Request('https://worker.invalid/admin/api/channels/rules'),e,'rules',now).then(r=>r.json());
  expect(await read()).toMatchObject([{keyword:'GUIDE',aliases:['Giude']}]);
  await send('sub','biggiudebook'); await send('typo','gudie');
  await send('hit','GiUdE, please'); expect(fetcher).toHaveBeenCalledTimes(1);
  await save('other',['giude']); await send('collision','giude'); expect(fetcher).toHaveBeenCalledTimes(1);
  await save('guide',[]); await send('now-unique','giude'); expect(fetcher).toHaveBeenCalledTimes(2);
  expect((await save('guide',['*'])).status).toBe(400);
});

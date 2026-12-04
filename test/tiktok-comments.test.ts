import { afterEach, expect, it, vi } from 'vitest';
import { channelAdmin, channelWebhook } from '../src/channels';
import { hmacHex } from '../src/meta';
import { makeD1 } from './d1shim';
import type { Env } from '../src/setter';

const now = 1_800_000_000_000,
  day = 86400000;
const env = () =>
  ({
    DB: makeD1(),
    TIKTOK_APP_ID: 'app',
    TIKTOK_APP_SECRET: 'synthetic-key',
    TIKTOK_BUSINESS_ID: 'owner',
    TIKTOK_ACCESS_TOKEN: 'synthetic-token',
  }) as Env;
const rule = { business_id: 'owner', video_id: '123', keyword: 'guide', reply: 'Here is the guide' };
const notification = {
  event: 'im_receive_high_intent_comment',
  client_key: 'app',
  user_openid: 'owner',
  create_time: now / 1000,
};
const inner = {
  comment_id: 'comment',
  comment_text: 'I want the guide',
  unique_identifier: 'person',
  from_user: { id: 'person', role: 'personal_account' },
  to_user: { id: 'owner', role: 'business_account' },
};
const comment = {
  comment_id: 'comment',
  video_id: '123',
  text: inner.comment_text,
  unique_identifier: 'person',
  create_time: String(now / 1000),
  status: 'PUBLIC',
  owner: false,
};
function save(e: Env, extra: object = {}) {
  return channelAdmin(
    new Request('https://worker.invalid/admin/api/channels/tiktok-comments', {
      method: 'POST',
      body: JSON.stringify({ ...rule, ...extra }),
    }),
    e,
    'tiktok-comments',
    now - 1000,
  );
}
async function webhook(e: Env, patch = {}, outside = {}, secret = 'synthetic-key') {
  const body = JSON.stringify({ ...notification, content: JSON.stringify({ ...inner, ...patch }), ...outside });
  const stamp = String(now / 1000);
  const req = new Request('https://worker.invalid/hooks/tiktok', {
    method: 'POST',
    body,
    headers: {
      'TikTok-Signature': 't=' + stamp + ',s=' + (await hmacHex(secret, stamp + '.' + body)),
    },
  });
  return channelWebhook(req, e, 'tiktok', now);
}
async function receipts(e: Env) {
  return (
    await channelAdmin(
      new Request('https://worker.invalid/admin/api/channels/tiktok-comments?view=receipts'),
      e,
      'tiktok-comments',
    )
  ).json();
}
const enabled = { enabled: true, confirm: true };
function provider() {
  const data = {
    advanced: true,
    setting: 'ENABLE',
    readFails: false,
    rows: [comment] as Record<string, unknown>[],
    sent: [] as Record<string, unknown>[],
    result: { code: 0, data: { message: { message_id: 'receipt' } } } as unknown,
    onLookup: async () => {},
  };
  const fetcher = vi.fn(async (u: string, req: RequestInit) => {
    const url = new URL(u);
    expect(url.origin).toBe('https://business-api.tiktok.com');
    expect(req.headers).toHaveProperty('Access-Token', 'synthetic-token');
    const path = url.pathname.split('/v1.3/')[1];
    if (req.method === 'POST') {
      expect(path).toBe('business/message/send/');
      data.sent.push(JSON.parse(String(req.body)));
      if (data.result instanceof Error) throw data.result;
      return Response.json(data.result);
    }
    expect(url.searchParams.get('business_id')).toBe('owner');
    if (path === 'business/get/')
      return Response.json({ code: 0, data: { has_advanced_access: data.advanced } });
    if (path === 'business/message/direct_reply/get/') {
      expect(url.searchParams.get('direct_reply_type')).toBe('COMMENT_TO_MESSAGE');
      return Response.json({
        code: 0,
        data: { business_id: 'owner', direct_reply_type: 'COMMENT_TO_MESSAGE', operation_status: data.setting },
      });
    }
    expect(path).toBe('business/comment/list/');
    expect(url.searchParams.get('status')).toBe('PUBLIC');
    expect(url.searchParams.get('include_replies')).toBe('false');
    expect(JSON.parse(url.searchParams.get('comment_ids')!)).toHaveLength(1);
    await data.onLookup();
    if (data.readFails) return Response.json({ code: 1234 });
    return Response.json({
      code: 0,
      data: { comments: data.rows.filter((r) => r.video_id === url.searchParams.get('video_id')) },
    });
  });
  vi.stubGlobal('fetch', fetcher);
  return { data, fetcher };
}
afterEach(() => vi.unstubAllGlobals());

it('isolates drafts by owner and video, rejects catch-all and requires explicit activation plus TikTok eligibility', async () => {
  const e = env(),
    { data, fetcher } = provider();
  expect((await save(e)).status).toBe(200);
  expect((await save(e, { business_id: 'another' })).status).toBe(409);
  expect((await save(e, { keyword: '*' })).status).toBe(400);
  expect((await save(e, { enabled: true })).status).toBe(400);
  await webhook(e);
  expect(fetcher).not.toHaveBeenCalled();
  data.advanced = false;
  expect((await save(e, enabled)).status).toBe(409);
  data.advanced = true;
  data.setting = 'DISABLE';
  expect((await save(e, enabled)).status).toBe(409);
  await webhook(e);
  expect(data.sent).toHaveLength(0);
});

it('matches the eligible event to the exact owned video and sends one documented text reply across concurrent retries', async () => {
  const e = env(),
    { data } = provider();
  await save(e, { ...enabled, video_id: '999', reply: 'wrong video' });
  await save(e, enabled);
  await Promise.all([webhook(e), webhook(e)]);
  expect(data.sent).toEqual([
    {
      business_id: 'owner',
      direct_reply: { reply_type: 'COMMENT_REPLY', comment_reply: { comment_id: 'comment' } },
      message_type: 'TEXT',
      text: { body: 'Here is the guide' },
    },
  ]);
  expect(await receipts(e)).toMatchObject([
    { comment_id: 'comment', video_id: '123', state: 'accepted', provider_id: 'receipt' },
  ]);
  await webhook(e);
  expect(data.sent).toHaveLength(1);
});

it('ignores foreign, ordinary, expired, mismatched and unsigned notifications before any provider read', async () => {
  const e = env(),
    { fetcher } = provider();
  await save(e, enabled);
  fetcher.mockClear();
  for (const outer of [
    { client_key: 'other' },
    { user_openid: 'other' },
    { event: 'comment.update' },
    { event: 'im_receive_msg' },
    { create_time: (now - 2 * day) / 1000 },
    { create_time: (now + 2 * day) / 1000 },
  ])
    await webhook(e, {}, outer);
  for (const patch of [
    { to_user: { id: 'other', role: 'business_account' } },
    { unique_identifier: 'other' },
    { comment_text: 'different' },
  ])
    await webhook(e, patch);
  expect((await webhook(e, {}, {}, 'wrong')).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});
it.each([
  { unique_identifier: 'other' },
  { comment_id: 'different' },
  { owner: true },
  { parent_comment_id: 'parent' },
  { text: 'different guide' },
  { status: 'HIDDEN' },
  { video_id: '555' },
  { create_time: String((now - day) / 1000) },
  { create_time: String((now + 1000) / 1000) },
])('suppresses %o on the current owned video', async (patch) => {
  const e = env(),
    { data } = provider();
  await save(e, enabled);
  data.rows = [{ ...comment, ...patch }];
  await webhook(e);
  expect(data.sent).toEqual([]);
});
it('suppresses a disabled feature, conflicting offers and a rule disabled during the ownership lookup', async () => {
  const e = env(),
    { data } = provider();
  await save(e, enabled);
  data.setting = 'DISABLE';
  await webhook(e);
  data.setting = 'ENABLE';
  await save(e, { ...enabled, keyword: 'want' });
  await webhook(e);
  await save(e, { keyword: 'want' });
  data.onLookup = async () => {
    await save(e);
  };
  await webhook(e);
  expect(data.sent).toEqual([]);
});
it('suppresses a newly overlapping rule created while the selected comment was being verified', async () => {
  const e = env(),
    { data } = provider();
  await save(e, enabled);
  data.onLookup = async () => {
    await save(e, { ...enabled, keyword: 'want' });
  };
  await webhook(e);
  expect(data.sent).toEqual([]);
});
it('retries an unavailable read without making or consuming a send', async () => {
  const e = env(),
    { data } = provider();
  await save(e, enabled);
  data.readFails = true;
  expect((await webhook(e)).status).toBe(503);
  expect(await receipts(e)).toEqual([]);
  data.readFails = false;
  await webhook(e);
  expect(data.sent).toHaveLength(1);
});
it.each([
  [new Error('timeout'), 'unknown'],
  [{ code: 0, data: {} }, 'unknown'],
  [{ code: 40001 }, 'rejected'],
])('does not replay a send with result %s', async (result, state) => {
  const e = env(),
    { data } = provider();
  await save(e, enabled);
  data.result = result;
  await webhook(e);
  await webhook(e);
  expect(data.sent).toHaveLength(1);
  expect(await receipts(e)).toMatchObject([{ state }]);
  if (state === 'unknown') {
    data.rows = [{ ...comment, comment_id: 'second' }];
    await webhook(e, { comment_id: 'second' });
    expect(data.sent).toHaveLength(1);
  }
});

it('matches a selected TikTok video by explicit alias, preserves an omitted alias list and suppresses conflicting offers', async () => {
  const e = env(), {data} = provider();
  await save(e,{...enabled,aliases:['Giude','GIUDE','guide']});
  await save(e,{...enabled,keyword:'GUIDE'});
  const list = await channelAdmin(new Request('https://worker.invalid/admin/api/channels/tiktok-comments'),e,'tiktok-comments');
  expect(await list.json()).toMatchObject([{keyword:'guide',aliases:['Giude']}]);
  data.rows = [{...comment,text:'please send GIUDE'}];
  await save(e,{...enabled,keyword:'second',aliases:['giude']});
  await webhook(e,{comment_text:'please send GIUDE'});
  expect(data.sent).toHaveLength(0);
  await save(e,{keyword:'second'});
  await webhook(e,{comment_text:'please send GIUDE'});
  expect(data.sent).toHaveLength(1);
});

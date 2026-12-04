// TikTok API for Business, Business Messaging v1.3. Only ordinary inbound text DMs have
// the conversation and text needed to match a rule. The EU notification omits both.
import { tikTokToken } from './tiktok-grant';
import { z } from 'zod';
import { verifySignature } from './meta';
import type { Env } from './setter';

const id = z.string().min(1).max(500);
const notification = z.object({
  client_key: id,
  event: z.literal('im_receive_msg'),
  user_openid: id,
  content: z.string(),
});
const message = z.object({
  from_user: z.object({ id, role: z.enum(['personal_account', 'business_account']) }),
  to_user: z.object({ id, role: z.literal('business_account') }),
  conversation_id: id,
  message_id: id,
  type: z.literal('text'),
  text: z.object({ body: z.string().min(1).max(6000) }),
  timestamp: z.int().positive(),
  reply_source_payload: z.object({ reply_source_unique_id: id }).optional(),
});

export async function verifyTikTok(secret: string, body: string, header: string | null, now: number) {
  const match = /^t=(\d{1,12}),\s*s=([a-f0-9]{64})$/i.exec(header || '');
  if (!match || Math.abs(Number(match[1]) * 1000 - now) > 5 * 60_000) return false;
  return verifySignature(secret, match[1] + '.' + body, 'sha256=' + match[2].toLowerCase());
}

export function tikTokEvents(input: unknown, env: Env) {
  const outer = notification.safeParse(input);
  if (!outer.success || outer.data.client_key !== env.TIKTOK_APP_ID || outer.data.user_openid !== env.TIKTOK_BUSINESS_ID)
    return [];
  let data: unknown;
  try { data = JSON.parse(outer.data.content); } catch { return []; }
  const inner = message.safeParse(data);
  if (!inner.success || inner.data.to_user.id !== env.TIKTOK_BUSINESS_ID || inner.data.from_user.id === env.TIKTOK_BUSINESS_ID) return [];
  const m = inner.data;
  return [{ id: m.message_id, contact: m.conversation_id, text: m.text.body, at: m.timestamp, buttonId: m.reply_source_payload?.reply_source_unique_id }];
}

export type TikTokCard = { question: string; title: string; id: string };
export async function sendTikTok(env: Env, conversation: string, text: string, card?: TikTokCard) {
  return postTikTokMessage(env, { recipient_type: 'CONVERSATION', recipient: conversation,
    ...(card ? { message_type: 'TEMPLATE', template: { type: 'QA_BUTTON_CARD', title: card.question,
      buttons: [{ type: 'REPLY', title: card.title, id: card.id }] } } : { message_type: 'TEXT', text: { body: text } }),
  });
}

export function sendTikTokComment(env: Env, commentId: string, text: string) {
  return postTikTokMessage(env, { direct_reply: { reply_type: 'COMMENT_REPLY', comment_reply: { comment_id: commentId } },
    message_type: 'TEXT', text: { body: text } });
}

async function postTikTokMessage(env: Env, message: Record<string, unknown>) {
  const unknown = { state: 'unknown' as const, provider_id: null };
  let token: string;
  try { token = await tikTokToken(env); } catch { return { state: 'rejected' as const, provider_id: null }; }
  try {
    const res = await fetch('https://business-api.tiktok.com/open_api/v1.3/business/message/send/', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'Access-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ business_id: env.TIKTOK_BUSINESS_ID, ...message }),
    });
    if (res.status >= 500) return unknown;
    if (!res.ok) return { state: 'rejected' as const, provider_id: null };
    const result = await res.json() as { code?: number; data?: { message?: { message_id?: string } } };
    if (typeof result.code !== 'number') return unknown;
    if (result.code !== 0) return { state: 'rejected' as const, provider_id: null };
    const receipt = result.data?.message?.message_id;
    return typeof receipt === 'string' && receipt.length ? { state: 'accepted' as const, provider_id: receipt } : unknown;
  } catch { return unknown; }
}

export async function tikTokConversations(env: Env, params: URLSearchParams) {
  if (!env.TIKTOK_BUSINESS_ID) return Response.json({ error: 'TikTok is disconnected.' }, { status: 409 });
  const page = z.object({
    type: z.enum(['SINGLE', 'STRANGER']), limit: z.coerce.number().int().min(1).max(100),
    cursor: z.coerce.number().int().nonnegative().optional(),
  }).safeParse({ type: params.get('type') || 'SINGLE', limit: params.get('limit') || 10, cursor: params.get('cursor') ?? undefined });
  if (!page.success) return new Response('Invalid TikTok page', { status: 400 });
  const q = new URLSearchParams({ business_id: env.TIKTOK_BUSINESS_ID, conversation_type: page.data.type, limit: String(page.data.limit) });
  if (page.data.cursor !== undefined) q.set('cursor', String(page.data.cursor));
  try {
    const token = await tikTokToken(env, 'message.list.read');
    const result = await fetch('https://business-api.tiktok.com/open_api/v1.3/business/message/conversation/list/?' + q, {
      headers: { 'Access-Token': token }, redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (result.ok) {
      const response = z.object({ code: z.literal(0), data: z.object({
        conversations: z.array(z.object({ conversation_id: id, update_time: z.int() })),
        has_more: z.boolean(), cursor: z.int().optional(),
      }) }).safeParse(await result.json());
      if (response.success) return Response.json(response.data.data);
    }
  } catch { /* The provider response and grant remain private. */ }
  return Response.json({ error: 'TikTok conversation access could not be verified.' }, { status: 502 });
}

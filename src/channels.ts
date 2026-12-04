// Additional adapters support inbound private text, keyword replies and human replies.
// These channel rules are independent from the Instagram graph editor.
import { z } from 'zod';
import { sendTikTok, tikTokConversations, tikTokEvents, verifyTikTok } from './tiktok';
import { pageCommentRules, processPageComments } from './page_comments';
import { processTikTokComment, tikTokCommentRules } from './tiktok-comments';
import { aliasInput, chooseKeywordRule, readAliases } from './keyword-rules';
import { normalizeAliases } from './keywords.mjs';
import { verifySignature } from './meta';
import type { Env } from './setter';

const manualChannels = z.enum(['telegram', 'messenger', 'whatsapp']);
const channelType = z.enum([...manualChannels.options, 'tiktok']);
type Channel = z.infer<typeof channelType>;
type Event = { id: string; contact: string; text: string; at: number; buttonId?: string };
type Delivered = { state: 'accepted' | 'rejected' | 'unknown'; provider_id: string | null };
const minDay = 24 * 60 * 60 * 1000;
const update = z.object({
  update_id: z.int(),
  message: z
    .object({
      chat: z.object({ id: z.int(), type: z.string() }),
      from: z.object({ is_bot: z.boolean() }).optional(),
      text: z.string(),
      date: z.int(),
    })
    .optional(),
});
const wa = z.object({
  id: z.string(),
  from: z.string(),
  timestamp: z.string(),
  type: z.literal('text'),
  text: z.object({ body: z.string() }),
});
const fb = z.object({
  sender: z.object({ id: z.string() }),
  recipient: z.object({ id: z.string() }),
  timestamp: z.number(),
  message: z.object({ mid: z.string(), text: z.string(), is_echo: z.boolean().optional() }),
});
const metaEnvelope = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string(),
      messaging: z.array(z.unknown()).optional(),
      changes: z
        .array(
          z.object({
            field: z.string(),
            value: z.object({
              metadata: z.object({ phone_number_id: z.string() }).optional(),
              messages: z.array(z.unknown()).optional(),
            }),
          }),
        )
        .optional(),
    }),
  ),
});

function events(channel: Channel, data: unknown, env: Env): Event[] {
  if (channel === 'tiktok') return tikTokEvents(data, env);
  if (channel === 'telegram') {
    const parsed = update.safeParse(data);
    if (!parsed.success) return [];
    const m = parsed.data.message;
    return m && m.chat.type === 'private' && !m.from?.is_bot
      ? [{ id: String(parsed.data.update_id), contact: String(m.chat.id), text: m.text, at: m.date * 1000 }]
      : [];
  }
  const parsed = metaEnvelope.safeParse(data);
  if (
    !parsed.success ||
    parsed.data.object !== (channel === 'messenger' ? 'page' : 'whatsapp_business_account')
  )
    return [];
  const result: Event[] = [];
  for (const e of parsed.data.entry) {
    if (channel === 'messenger' && e.id === env.FB_PAGE_ID) {
      for (const raw of e.messaging || []) {
        const p = fb.safeParse(raw);
        if (!p.success) continue;
        const m = p.data;
        if (!m.message.is_echo && m.recipient.id === env.FB_PAGE_ID && m.sender.id !== e.id)
          result.push({ id: m.message.mid, contact: m.sender.id, text: m.message.text, at: m.timestamp });
      }
    } else if (channel === 'whatsapp') {
      for (const c of e.changes || []) {
        if (c.field !== 'messages' || c.value.metadata?.phone_number_id !== env.WA_PHONE_ID) continue;
        for (const raw of c.value.messages || []) {
          const p = wa.safeParse(raw);
          if (p.success) {
            const m = p.data;
            result.push({ id: m.id, contact: m.from, text: m.text.body, at: Number(m.timestamp) * 1000 });
          }
        }
      }
    }
  }
  return result;
}
function configured(c: Channel, e: Env) {
  if (c === 'tiktok') return !!(e.TIKTOK_APP_ID && e.TIKTOK_APP_SECRET && e.TIKTOK_BUSINESS_ID && (e.TIKTOK_ACCESS_TOKEN || e.TIKTOK_REFRESH_TOKEN));
  if (c === 'telegram') return !!(e.TG_BOT_TOKEN && e.TG_WEBHOOK_SECRET);
  return !!(
    e.CHANNEL_META_SECRET &&
    e.CHANNEL_VERIFY_TOKEN &&
    (c === 'messenger' ? e.FB_PAGE_ID && e.FB_PAGE_TOKEN : e.WA_PHONE_ID && e.WA_TOKEN)
  );
}
async function deliver(
  channel: Channel,
  contact: string,
  text: string,
  env: Env,
  toComment = false,
): Promise<Delivered> {
  if (channel === 'tiktok') return sendTikTok(env, contact, text);
  const base = 'https://graph.facebook.com/v26.0/';
  const url =
    channel === 'telegram'
      ? 'https://api.telegram.org/bot' + env.TG_BOT_TOKEN + '/sendMessage'
      : base + (channel === 'messenger' ? env.FB_PAGE_ID : env.WA_PHONE_ID) + '/messages';
  const body =
    channel === 'telegram'
      ? { chat_id: contact, text }
      : channel === 'messenger'
        ? {
            recipient: toComment ? { comment_id: contact } : { id: contact },
            messaging_type: 'RESPONSE',
            message: { text },
          }
        : { messaging_product: 'whatsapp', to: contact, type: 'text', text: { body: text } };
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (channel !== 'telegram')
    headers.Authorization = 'Bearer ' + (channel === 'messenger' ? env.FB_PAGE_TOKEN : env.WA_TOKEN);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) return { state: response.status >= 500 ? 'unknown' : 'rejected', provider_id: null };
    const data = (await response.json()) as {
      result?: { message_id: number };
      message_id?: string;
      messages?: { id: string }[];
    };
    const id = data.result?.message_id ?? data.message_id ?? data.messages?.[0]?.id;
    return { state: id ? 'accepted' : 'unknown', provider_id: id ? String(id) : null };
  } catch {
    return { state: 'unknown', provider_id: null };
  }
}
async function completeDelivery(env: Env, channel: Channel, eventId: string, receipt: Delivered) {
  await env.DB.prepare('UPDATE channel_events SET state=?3,provider_id=?4 WHERE channel=?1 AND event_id=?2')
    .bind(channel, eventId, receipt.state, receipt.provider_id).run();
}
export async function channelWebhook(req: Request, env: Env, channel: Channel, now = Date.now()) {
  if (!configured(channel, env)) return new Response('Channel is disconnected', { status: 503 });
  const q = new URL(req.url).searchParams;
  if (req.method === 'GET' && (channel === 'messenger' || channel === 'whatsapp')) {
    const ok = q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === env.CHANNEL_VERIFY_TOKEN;
    return new Response(ok ? q.get('hub.challenge') : 'Forbidden', { status: ok ? 200 : 403 });
  }
  if (req.method !== 'POST') return new Response('POST required', { status: 405 });
  const raw = await req.text();
  let authentic;
  if (channel === 'telegram') authentic = req.headers.get('X-Telegram-Bot-Api-Secret-Token') === env.TG_WEBHOOK_SECRET;
  else if (channel === 'tiktok') authentic = await verifyTikTok(env.TIKTOK_APP_SECRET!, raw, req.headers.get('TikTok-Signature'), now);
  else authentic = await verifySignature(env.CHANNEL_META_SECRET!, raw, req.headers.get('x-hub-signature-256'));
  if (!authentic) return new Response('Invalid signature', { status: 401 });
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }
  if (channel === 'tiktok') {
    const retry = await processTikTokComment(input, env, now);
    if (retry) return new Response('TikTok lookup unavailable', { status: 503 });
  }
  if (channel === 'messenger')
    await processPageComments(input, env, now, (id, text) => deliver('messenger', id, text, env, true));
  for (const m of events(channel, input, env)) {
    if (!Number.isSafeInteger(m.at) || m.at > now + 60_000 || !m.text) continue;
    const windowMs = channel === 'tiktok' ? 2 * minDay : minDay;
    const fresh = now - m.at < windowMs;
    if (m.buttonId && channel === 'tiktok') {
      if (!fresh) continue;
      // A single database claim binds this tap to an enabled offer and conversation, even across concurrent redeliveries.
      const tap = await env.DB.prepare(`
        INSERT OR IGNORE INTO channel_events(channel,event_id,contact,text,at,rule_id,reply,state,tiktok_tap)
        SELECT 'tiktok',?1,?2,?3,?4,rule_id,tiktok_answer,'sending',tiktok_button_id FROM channel_events
        WHERE channel='tiktok' AND contact=?2 AND tiktok_button_id=?5 AND state IN ('accepted','unknown','sending')
          AND rule_id IN (SELECT id FROM channel_rules WHERE channel='tiktok' AND enabled=1)
        RETURNING reply`).bind(m.id, m.contact, m.text, m.at, m.buttonId).first<{ reply: string }>();
      if (tap) await completeDelivery(env, channel, m.id, await sendTikTok(env, m.contact, tap.reply));
      continue;
    }
    const rules = await env.DB.prepare(
      'SELECT id,keyword,aliases,reply,tiktok_question,tiktok_button FROM channel_rules WHERE channel=?1 AND enabled=1 ORDER BY id',
    ).bind(channel).all<{ id: number; keyword: string; aliases: string; reply: string; tiktok_question?: string; tiktok_button?: string }>();
    const { rule } = chooseKeywordRule(rules.results, m.text);
    const active = Boolean(rule && fresh);
    const card = active && channel === 'tiktok' && rule?.tiktok_question && rule.tiktok_button
      ? { id: crypto.randomUUID(), question: rule.tiktok_question, title: rule.tiktok_button } : undefined;
    const claim = await env.DB.prepare(
      'INSERT OR IGNORE INTO channel_events(channel,event_id,contact,text,at,rule_id,reply,state,tiktok_button_id,tiktok_answer) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)',
    ).bind(channel, m.id, m.contact, m.text, m.at, rule?.id ?? null,
      active ? (card?.question ?? rule!.reply) : null, active ? 'sending' : 'received', card?.id ?? null, card ? rule!.reply : null).run();
    if (!claim.meta.changes || !active) continue;
    const receipt = card ? await sendTikTok(env, m.contact, rule!.reply, card) : await deliver(channel, m.contact, rule!.reply, env);
    await completeDelivery(env, channel, m.id, receipt);
  }
  return Response.json({ received: true });
}
const ruleInput = z.object({
  channel: channelType,
  keyword: z.string().trim().min(1).max(200),
  aliases: aliasInput.optional(),
  reply: z.string().trim().min(1).max(1000),
  enabled: z.boolean(),
  confirm: z.boolean().optional(),
  tiktok_opening: z.object({ question: z.string().trim().min(1).max(40), button: z.string().trim().min(1).max(20) }).optional(),
});
const replyInput = z.object({
  channel: manualChannels,
  contact: z.string().regex(/^\d+$/),
  text: z.string().trim().min(1).max(1000),
  request_id: z.uuid(),
});
export async function channelAdmin(req: Request, env: Env, op: string, now = Date.now()) {
  if (op === 'tiktok-comments') return tikTokCommentRules(req, env, now);
  if (op === 'page-comments') return pageCommentRules(req, env);
  const q = new URL(req.url).searchParams;
  if (req.method === 'GET') {
    if (op === 'tiktok-conversations') return tikTokConversations(env, q);
    if (op === 'connections')
      return Response.json(Object.fromEntries(channelType.options.map((k) => [k, configured(k, env)])));
    if (op === 'rules')
      return Response.json((await env.DB.prepare('SELECT * FROM channel_rules ORDER BY id').all<{ keyword: string; aliases: string }>()).results.map(r => ({ ...r, aliases: readAliases(r) })));
    if (op === 'inbox') {
      const offset = Math.max(0, Number(q.get('offset')) || 0);
      const rows = await env.DB.prepare(
        "SELECT * FROM (SELECT channel,event_id,contact,text,reply,at,state,provider_id FROM channel_events UNION ALL SELECT channel,request_id,contact,NULL,text,at,state,provider_id FROM channel_manual) WHERE (?1='' OR channel=?1) AND (?2='' OR contact=?2) ORDER BY at DESC,event_id LIMIT 50 OFFSET ?3",
      )
        .bind(q.get('channel') || '', q.get('contact') || '', offset)
        .all();
      return Response.json(rows.results);
    }
  }
  if (req.method === 'POST') {
    const body = await req.json().catch(() => null);
    if (op === 'rule') {
      const p = ruleInput.safeParse(body);
      if (!p.success) return new Response('Invalid rule', { status: 400 });
      const a = p.data;
      if (a.tiktok_opening && a.channel !== 'tiktok') return new Response('TikTok only', { status: 400 });
      if (a.channel === 'tiktok' && a.enabled && !a.confirm)
        return new Response('Confirm before activating a TikTok reply', { status: 400 });
      return Response.json(
        await env.DB.prepare(
          `INSERT INTO channel_rules(channel,keyword,aliases,reply,enabled,tiktok_question,tiktok_button)
           VALUES(?1,COALESCE((SELECT keyword FROM channel_rules WHERE channel=?1 AND keyword=?2 COLLATE NOCASE ORDER BY (keyword=?2) DESC,id LIMIT 1),?2),
             COALESCE(?7,'[]'),?3,?4,?5,?6)
           ON CONFLICT(channel,keyword) DO UPDATE SET aliases=COALESCE(?7,channel_rules.aliases),reply=excluded.reply,
             enabled=excluded.enabled,tiktok_question=excluded.tiktok_question,tiktok_button=excluded.tiktok_button RETURNING id,enabled`,
        )
          .bind(a.channel, a.keyword, a.reply, Number(a.enabled), a.tiktok_opening?.question ?? null, a.tiktok_opening?.button ?? null,
            a.aliases === undefined ? null : JSON.stringify(normalizeAliases(a.aliases, a.keyword)))
          .first(),
      );
    }
    if (op === 'reply') {
      const p = replyInput.safeParse(body);
      if (!p.success) return new Response('Invalid reply', { status: 400 });
      const a = p.data;
      const prior = await env.DB.prepare('SELECT * FROM channel_manual WHERE request_id=?1')
        .bind(a.request_id)
        .first<{
          channel: string;
          contact: string;
          text: string;
          state: string;
          provider_id: string | null;
        }>();
      if (prior)
        return prior.channel === a.channel && prior.contact === a.contact && prior.text === a.text
          ? Response.json({ state: prior.state, provider_id: prior.provider_id })
          : new Response('Request ID already used', { status: 409 });
      const last = await env.DB.prepare(
        'SELECT max(at) AS at FROM channel_events WHERE channel=?1 AND contact=?2',
      )
        .bind(a.channel, a.contact)
        .first<{ at: number | null }>();
      if (!configured(a.channel, env) || !last?.at || now - last.at >= minDay)
        return Response.json(
          { error: 'A configured channel and recent inbound message are required.' },
          { status: 409 },
        );
      const claim = await env.DB.prepare(
        "INSERT OR IGNORE INTO channel_manual VALUES(?1,?2,?3,?4,?5,'sending',NULL)",
      )
        .bind(a.request_id, a.channel, a.contact, a.text, now)
        .run();
      if (!claim.meta.changes) return new Response('Request already in progress', { status: 409 });
      const receipt = await deliver(a.channel, a.contact, a.text, env);
      await env.DB.prepare('UPDATE channel_manual SET state=?2,provider_id=?3 WHERE request_id=?1')
        .bind(a.request_id, receipt.state, receipt.provider_id)
        .run();
      return Response.json(receipt);
    }
  }
  return new Response('Unknown operation', { status: 404 });
}

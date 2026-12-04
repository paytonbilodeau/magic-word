// TikTok's signed high-intent notification identifies a comment but omits its video ID.
import { z } from 'zod';
import type { Env } from './setter';
import { aliasInput, readAliases } from './keyword-rules';
import { matchesKeywords, normalizeAliases } from './keywords.mjs';
import { hmacHex } from './meta';
import { tikTokToken } from './tiktok-grant';
import { sendTikTokComment } from './tiktok';

const id = z.string().min(1).max(500);
const videoId = z.string().regex(/^\d{1,30}$/);
const ruleInput = z.object({
  business_id: id,
  video_id: videoId,
  keyword: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((v) => !v.split(',').some((k) => !k.trim() || k.trim() === '*')),
  aliases: aliasInput.optional(),
  reply: z.string().trim().min(1).max(6000),
  enabled: z.boolean().default(false),
  confirm: z.boolean().optional(),
});
const event = z.object({
  event: z.literal('im_receive_high_intent_comment'),
  client_key: id,
  user_openid: id,
  create_time: z.int().positive(),
  content: z.string(),
});
const content = z.object({
  comment_id: id,
  comment_text: z.string().min(1),
  unique_identifier: id,
  from_user: z.object({ role: z.enum(['personal_account', 'business_account']), id }),
  to_user: z.object({ role: z.literal('business_account'), id }),
});
const commentList = z.object({
  comments: z.array(
    z.object({
      video_id: videoId,
      comment_id: id,
      unique_identifier: id,
      text: z.string(),
      create_time: z.string().regex(/^\d{1,12}$/),
      owner: z.boolean(),
      status: z.string(),
      parent_comment_id: id.optional(),
    }),
  ),
});
type Rule = { id: number; video_id: string; keyword: string; aliases: string; reply: string; since: number; revision: number };
const day = 86_400_000;

async function readApi(env: Env, path: string, params: Record<string, string>) {
  const token = await tikTokToken(env);
  const q = new URLSearchParams({ business_id: env.TIKTOK_BUSINESS_ID!, ...params });
  const res = await fetch('https://business-api.tiktok.com/open_api/v1.3/' + path + '/?' + q, {
    headers: { 'Access-Token': token },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Error('TikTok read unavailable');
  const result = z.object({ code: z.literal(0), data: z.unknown() }).parse(await res.json());
  return result.data;
}
async function featureEnabled(env: Env) {
  const response = await readApi(env, 'business/message/direct_reply/get', {
    direct_reply_type: 'COMMENT_TO_MESSAGE',
  });
  return z
    .object({
      business_id: z.literal(env.TIKTOK_BUSINESS_ID!),
      direct_reply_type: z.literal('COMMENT_TO_MESSAGE'),
      operation_status: z.literal('ENABLE'),
    })
    .safeParse(response).success;
}

export async function tikTokCommentRules(req: Request, env: Env, now: number) {
  const business = env.TIKTOK_BUSINESS_ID;
  if (req.method === 'GET') {
    if (!business) return Response.json([]);
    const receipts = new URL(req.url).searchParams.get('view') === 'receipts';
    const sql = receipts
      ? 'SELECT a.comment_id,r.video_id,a.rule_id,a.at,a.state,a.provider_id FROM tiktok_comment_attempts a JOIN tiktok_comment_rules r ON r.id=a.rule_id WHERE a.business_id=?1 ORDER BY a.at DESC LIMIT 50'
      : 'SELECT id,business_id,video_id,keyword,aliases,reply,enabled,since FROM tiktok_comment_rules WHERE business_id=?1 ORDER BY video_id,id';
    const { results } = await env.DB.prepare(sql).bind(business).all<{ keyword: string; aliases: string }>();
    return Response.json(receipts ? results : results.map(r => ({ ...r, aliases: readAliases(r) })));
  }
  if (req.method !== 'POST') return new Response('GET or POST required', { status: 405 });
  const parsed = ruleInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return new Response('Invalid TikTok comment rule', { status: 400 });
  const r = parsed.data;
  if (r.business_id !== business) return new Response('Select the configured TikTok account', { status: 409 });
  if (r.enabled) {
    if (!r.confirm) return new Response('Confirm before enabling a TikTok comment reply', { status: 400 });
    try {
      const profile = await readApi(env, 'business/get', { fields: JSON.stringify(['has_advanced_access']) });
      if (
        !z.object({ has_advanced_access: z.literal(true) }).safeParse(profile).success ||
        !(await featureEnabled(env))
      )
        return new Response('This account requires advanced access and enabled Comment-to-Message', {
          status: 409,
        });
    } catch {
      return new Response('TikTok eligibility could not be confirmed', { status: 502 });
    }
  }
  const saved = await env.DB.prepare(
    `
    INSERT INTO tiktok_comment_rules(business_id,video_id,keyword,reply,enabled,since,revision,aliases)
    VALUES(?1,?2,COALESCE((SELECT keyword FROM tiktok_comment_rules WHERE business_id=?1 AND video_id=?2 AND keyword=?3 COLLATE NOCASE ORDER BY (keyword=?3) DESC,id LIMIT 1),?3),?4,?5,?6,(SELECT COALESCE(MAX(revision),0)+1 FROM tiktok_comment_rules WHERE business_id=?1),COALESCE(?7,'[]'))
    ON CONFLICT(business_id,video_id,keyword) DO UPDATE SET reply=excluded.reply, enabled=excluded.enabled, aliases=COALESCE(?7,tiktok_comment_rules.aliases),
      revision=CASE WHEN enabled=excluded.enabled AND reply=excluded.reply AND aliases=COALESCE(?7,aliases) THEN revision ELSE excluded.revision END,
      since=CASE WHEN enabled=excluded.enabled AND reply=excluded.reply AND aliases=COALESCE(?7,aliases) THEN since ELSE excluded.since END
    RETURNING id,business_id,video_id,enabled,since`,
  )
    .bind(r.business_id, r.video_id, r.keyword, r.reply, Number(r.enabled), now, r.aliases === undefined ? null : JSON.stringify(normalizeAliases(r.aliases, r.keyword)))
    .first();
  return Response.json(saved);
}

// Return true only when a provider read failed before a send was claimed, allowing safe webhook redelivery.
export async function processTikTokComment(input: unknown, env: Env, now: number): Promise<boolean> {
  const outer = event.safeParse(input);
  if (
    !outer.success ||
    outer.data.client_key !== env.TIKTOK_APP_ID ||
    outer.data.user_openid !== env.TIKTOK_BUSINESS_ID
  )
    return false;
  const business = outer.data.user_openid;
  const received = outer.data.create_time * 1000;
  if (received > now + 60_000 || now - received >= 2 * day) return false;
  let payload: unknown;
  try {
    payload = JSON.parse(outer.data.content);
  } catch {
    return false;
  }
  const parsed = content.safeParse(payload);
  if (!parsed.success) return false;
  const c = parsed.data;
  if (
    c.to_user.id !== business ||
    c.from_user.id === business ||
    (c.from_user.role === 'personal_account' && c.from_user.id !== c.unique_identifier)
  )
    return false;
  const rules = (
    await env.DB.prepare(
      `SELECT id,video_id,keyword,aliases,reply,since,
    (SELECT MAX(revision) FROM tiktok_comment_rules WHERE business_id=?1) AS revision
    FROM tiktok_comment_rules WHERE business_id=?1 AND enabled=1 ORDER BY id`,
    )
      .bind(business)
      .all<Rule>()
  ).results.filter((r) => matchesKeywords(r.keyword, c.comment_text, readAliases(r)));
  if (!rules.length) return false;
  const seen = await env.DB.prepare(
    'SELECT 1 FROM tiktok_comment_attempts WHERE business_id=?1 AND comment_id=?2',
  )
    .bind(business, c.comment_id)
    .first();
  if (seen) return false;
  let readFailed = false;
  for (const video of new Set(rules.map((r) => r.video_id))) {
    const candidates = rules.filter((r) => r.video_id === video);
    if (candidates.length !== 1) continue;
    const rule = candidates[0];
    try {
      const data = commentList.parse(
        await readApi(env, 'business/comment/list', {
          video_id: video,
          comment_ids: JSON.stringify([c.comment_id]),
          status: 'PUBLIC',
          include_replies: 'false',
        }),
      );
      const row = data.comments.find((v) => v.comment_id === c.comment_id && v.video_id === video);
      if (!row) continue;
      const created = Number(row.create_time) * 1000;
      if (
        row.owner ||
        row.parent_comment_id ||
        row.status !== 'PUBLIC' ||
        row.text !== c.comment_text ||
        row.unique_identifier !== c.unique_identifier ||
        created < rule.since ||
        created > now ||
        now - created >= 2 * day
      )
        return false;
      if (!(await featureEnabled(env))) return false;
    } catch {
      readFailed = true;
      continue;
    }
    // Recheck the approved version in the atomic claim. Uncertain sends remain terminal for this comment.
    const senderKey = await hmacHex(
      env.TIKTOK_APP_SECRET!,
      JSON.stringify(['tiktok-comment', business, c.unique_identifier]),
    );
    const claim = await env.DB.prepare(
      `
      INSERT OR IGNORE INTO tiktok_comment_attempts(business_id,comment_id,sender,rule_id,at,state)
      SELECT business_id,?2,?3,id,?4,'sending' FROM tiktok_comment_rules
      WHERE business_id=?1 AND id=?5 AND enabled=1 AND reply=?6 AND since=?7
        AND (SELECT MAX(revision) FROM tiktok_comment_rules WHERE business_id=?1)=?9
        AND NOT EXISTS (SELECT 1 FROM tiktok_comment_attempts WHERE business_id=?1 AND sender=?3
          AND at>?8 AND state IN ('sending','accepted','unknown'))`,
    )
      .bind(business, c.comment_id, senderKey, now, rule.id, rule.reply, rule.since, now - day, rule.revision)
      .run();
    if (!claim.meta.changes) return false;
    const receipt = await sendTikTokComment(env, c.comment_id, rule.reply);
    await env.DB.prepare(
      'UPDATE tiktok_comment_attempts SET state=?3,provider_id=?4 WHERE business_id=?1 AND comment_id=?2',
    )
      .bind(business, c.comment_id, receipt.state, receipt.provider_id)
      .run();
    return false;
  }
  return readFailed;
}

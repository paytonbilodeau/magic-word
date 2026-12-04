import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { hostedCredentials } from '../mcp/hosted-profile.mjs';
import { connection } from '../mcp/server.mjs';

const execute = promisify(execFile);
const base = 'https://graph.instagram.com/v26.0/';
export const sha = (s) => createHash('sha256').update(s).digest('hex');
export function check(condition, reason) {
  if (!condition) throw Error(reason);
}
export const user = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
export class UnsupportedFormat extends Error {}
export class ProviderRefusal extends Error {}
export class ProviderLimit extends Error {}

export function decodeProvider(raw, failed = false) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error('Provider response unavailable.');
  }
  check(data && typeof data === 'object', 'Invalid provider response.');
  const error = data.error;
  if (error) {
    const code = Number(error.code),
      msg = String(error.message || '');
    const typeRefusal =
      /(?:attachment|template|message type|button).{0,80}(?:not supported|unsupported)|(?:not supported|unsupported).{0,65}(?:attachment|template|message type|button)/i;
    const ambiguous =
      /permission|access token|authenticat|unauthori|unsupported post request|rate.limit|quota|temporar|not approved|not eligible|not enabled|app review|access level|restricted|for (?:your|this|the) account/i;
    if (
      code === 100 &&
      !error.is_transient &&
      !data.message_id &&
      typeRefusal.test(msg) &&
      !ambiguous.test(msg)
    )
      throw new UnsupportedFormat('Meta rejected this message format.');
    if ([4, 17, 32, 613, 80004].includes(code) || /rate.limit|quota/i.test(msg))
      throw new ProviderLimit('Provider rate limit reached.');
    if ([10, 190, 200].includes(code))
      throw new ProviderRefusal('Provider denied access (code ' + code + ').');
    throw Error(
      'Provider rejected or could not confirm the request' +
        (Number.isSafeInteger(code) ? ' (code ' + code + ')' : '') +
        '.',
    );
  }
  check(!failed, 'Provider did not confirm the request.');
  return data;
}

export class InstagramTransport {
  constructor(profilePath, { signal } = {}) {
    const c = hostedCredentials(profilePath);
    check(
      c?.composio?.accounts?.instagram && c.composio.instagramHandle,
      'Connect an authorized Instagram account with npm run connect:host -- --composio.',
    );
    this.command = process.env.COMPOSIO_BIN || c.composio.command || 'composio';
    check(
      this.command === 'composio' || isAbsolute(this.command),
      'COMPOSIO_BIN must be an absolute executable path.',
    );
    this.owner = user(c.composio.instagramHandle);
    this.account = c.composio.accounts.instagram;
    this.origin = c.url;
    this.host = connection({ MAGICWORD_URL: c.url, MAGICWORD_ADMIN_PASSWORD: c.password }, (url, init) =>
      fetch(url, {
        ...init,
        signal: this.signal ? AbortSignal.any([this.signal, init.signal]) : init.signal,
      }),
    );
    this.threads = new Map();
    this.signal = signal;
  }
  async proxy(path, query = {}, body) {
    const url = new URL(base + path);
    check(url.origin === new URL(base).origin, 'Unexpected provider destination.');
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const args = ['proxy', url.href, '--toolkit', 'instagram', '--account', this.account];
    if (body) args.push('-X', 'POST', '-H', 'Content-Type: application/json', '-d', JSON.stringify(body));
    else this.readCheck?.();
    let stdout;
    try {
      ({ stdout } = await execute(this.command, args, {
        timeout: 25000,
        maxBuffer: 2 * 1024 * 1024,
        signal: this.signal,
      }));
    } catch (e) {
      return decodeProvider(e.stdout || '', true);
    }
    return decodeProvider(stdout);
  }
  async draft(flow) {
    const [status, row] = await Promise.all([
      this.host('/admin/api/status'),
      this.host('/admin/api/flow', { query: { id: flow } }),
    ]);
    check(
      user(status.instagram_handle) === this.owner,
      'The hosted owner does not match the authorized profile.',
    );
    check(
      status.instagram_connected === false,
      'Native Instagram is connected. Use the hosted webhook or resolve overlapping delivery first.',
    );
    return row;
  }
  async verify(reel) {
    const [me, post] = await Promise.all([
      this.proxy('me', { fields: 'id,username' }),
      this.proxy(reel, { fields: 'id,username,permalink' }),
    ]);
    check(
      user(me.username) === this.owner && me.id && user(post.username) === this.owner && post.id === reel,
      'Instagram owner or media identity does not match.',
    );
    const url = new URL(post.permalink);
    check(
      url.protocol === 'https:' &&
        ['instagram.com', 'www.instagram.com'].includes(url.hostname) &&
        /^\/(?:reel|p)\/[\w-]+\/?$/.test(url.pathname),
      'Invalid Instagram media permalink.',
    );
    this.accountId = me.id;
    return {
      binding: sha(JSON.stringify([this.origin, this.account, me.id])),
      owner: this.owner,
      permalink: url.href,
    };
  }
  async comments(reel, cursor) {
    const page = await this.proxy(reel + '/comments', {
      fields: 'id,from,text,timestamp',
      limit: 50,
      after: cursor || undefined,
    });
    check(Array.isArray(page.data), 'Instagram comment page unavailable.');
    const after = page.paging?.next ? page.paging.cursors?.after : null;
    check(
      !page.paging?.next || typeof after === 'string',
      'Instagram returned an incomplete comment cursor.',
    );
    return { items: page.data, after };
  }
  async confirmation(opening, label, now) {
    const key = opening.recipient + ':' + opening.handle;
    let thread = this.threads.get(key);
    if (!thread) {
      const rows = await this.proxy('me/conversations', {
        platform: 'instagram',
        user_id: opening.recipient,
        fields: 'id,participants',
        limit: 5,
      });
      check(Array.isArray(rows.data), 'Instagram thread listing unavailable.');
      if (!rows.data.length) return null;
      check(rows.data.length === 1 && !rows.paging?.next, 'Recipient thread is ambiguous.');
      const people = rows.data[0].participants?.data || [];
      const owner = people.find((p) => user(p.username) === this.owner);
      const actor = people.find((p) => user(p.username) === opening.handle && p.id === opening.recipient);
      check(
        people.length === 2 && owner?.id && actor?.id && owner.id !== actor.id && rows.data[0].id,
        'Thread participants did not verify.',
      );
      thread = { id: rows.data[0].id, owner: owner.id, actor: actor.id };
      this.threads.set(key, thread);
    }
    const messages = await this.proxy(encodeURIComponent(thread.id) + '/messages', {
      fields: 'id,from,message,created_time',
      limit: 50,
    });
    check(Array.isArray(messages.data), 'Instagram message history unavailable.');
    const anchor = messages.data.findIndex(
      (m) => m.id === opening.opening_mid && m.from?.id === thread.owner,
    );
    if (anchor < 0) return null;
    const hits = [];
    for (const m of messages.data.slice(0, anchor)) {
      const at = Date.parse(m.created_time);
      if (m.from?.id === thread.owner) return null; // another owner message makes a typed label ambiguous
      if (
        m.from?.id === thread.actor &&
        m.message === label &&
        m.id &&
        at >= Math.floor(opening.attempt_at / 1000) * 1000 &&
        at <= now &&
        now - at < 86400000
      )
        hits.push({ id: m.id, at });
    }
    return hits.length === 1 ? hits[0] : null;
  }
  send(recipient, message) {
    return this.proxy('me/messages', {}, { recipient, message });
  }
}

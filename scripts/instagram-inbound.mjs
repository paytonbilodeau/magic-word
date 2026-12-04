import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { openLedger, atomic } from './instagram-ledger.mjs';
import {
  check,
  sha,
  user,
  ProviderLimit,
  ProviderRefusal,
  UnsupportedFormat,
} from './instagram-transport.mjs';
import { normalizeAliases, normalizeKeyword, matchesKeywords } from '../src/keywords.mjs';
import { websiteButtonMessage, isDirectWebsiteUrl } from '../src/instagram-website-button.mjs';

const day = 86_400_000;
const literal = (v, n) => typeof v === 'string' && v.trim().length > 0 && v.length <= n && !v.includes('{{');
const number = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const digest = (x) => sha(JSON.stringify(x));

function inboundOffer(row, id) {
  check(
    row?.id === id && row.enabled === false && row.deleted === false && row.validation?.length === 0,
    'Select a valid disabled Instagram DM draft.',
  );
  const g = row.graph,
    trigger = g?.trigger;
  check(
    trigger?.source === 'dm' &&
      trigger.media_id == null &&
      !trigger.public_reply &&
      literal(trigger.keyword, 500) &&
      !trigger.keyword.includes('*') &&
      trigger.keyword.split(',').every((k) => normalizeKeyword(k)),
    'Select a DM trigger with explicit keywords.',
  );
  const aliases = normalizeAliases(trigger.aliases ?? [], trigger.keyword);
  const first = g.nodes?.find((n) => n.kind === 'trigger'),
    message = g.nodes?.find((n) => n.kind === 'message'),
    edge = g.edges?.[0];
  check(
    g.nodes?.length === 2 &&
      first &&
      message &&
      first.id !== message.id &&
      g.edges?.length === 1 &&
      edge.from === first.id &&
      edge.port === 'next' &&
      edge.to === message.id,
    'Connect the DM trigger directly to one website-button message.',
  );
  const b = message.data?.bubbles?.[0];
  check(
    message.data?.bubbles?.length === 1 &&
      !message.data.quick_replies?.length &&
      literal(b?.text, 640) &&
      !/(?:https?:\/\/|www\.)/i.test(b.text),
    'Supply literal DM text of at most 640 characters and put the URL in its button.',
  );
  check(
    number(b.buttons?.length, 1, 3) &&
      b.buttons.every((k) => k.direct === true && literal(k.title, 20) && isDirectWebsiteUrl(k.url)),
    'Use one to three explicitly direct HTTPS website buttons.',
  );
  return {
    flow: id,
    keyword: trigger.keyword,
    aliases,
    text: b.text,
    buttons: b.buttons.map((k) => ({ title: k.title, url: k.url })),
  };
}
async function inspect(api, flows) {
  check(
    Array.isArray(flows) &&
      number(flows.length, 1, 20) &&
      flows.every((id) => number(id, 1, Number.MAX_SAFE_INTEGER)) &&
      new Set(flows).size === flows.length,
    'Select one to twenty distinct DM flow IDs.',
  );
  const me = await api.proxy('me', { fields: 'id,username' });
  check(
    me.id && user(me.username) === api.owner,
    'Instagram owner does not match the selected provider connection.',
  );
  const offers = [];
  for (const f of [...flows].sort((a, b) => a - b)) offers.push(inboundOffer(await api.draft(f), f));
  const words = new Set();
  for (const offer of offers)
    for (const word of new Set([...offer.keyword.split(','), ...offer.aliases].map(normalizeKeyword))) {
      check(!words.has(word), 'The selected offers share a trigger. Resolve the overlap before starting.');
      words.add(word);
    }
  const pin = digest([api.origin, api.account, me.id, api.owner, offers]);
  return { owner: api.owner, offers, pin, identity: me.id };
}
function ledger(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS dm_button_attempt(scope TEXT NOT NULL, incoming TEXT NOT NULL, flow INTEGER NOT NULL,
    at INTEGER NOT NULL, state TEXT NOT NULL, provider_id TEXT, PRIMARY KEY(scope,incoming));
    CREATE TABLE IF NOT EXISTS dm_button_watch(scope TEXT PRIMARY KEY,lease TEXT NOT NULL,expires INTEGER NOT NULL);`);
}
const leaseBusy = 'Another foreground DM watch is already active for this owner.';
class Stop extends Error {}

async function websiteMessage(api, offer) {
  const buttons = [];
  for (const b of offer.buttons) {
    let url = b.url;
    if (url === new URL('/youtube/latest', api.origin).href) {
      const video = await api.host('/admin/api/youtube_latest_video');
      check(
        typeof video?.id === 'string' &&
          /^[A-Za-z0-9_-]{11}$/.test(video.id) &&
          video.url === 'https://www.youtube.com/watch?v=' + video.id &&
          /^UC[A-Za-z0-9_-]{22}$/.test(video.channel_id),
        'The configured latest YouTube video could not be verified.',
      );
      url = video.url;
    }
    buttons.push(websiteButtonMessage(offer.text, b.title, url).attachment.payload.buttons[0]);
  }
  return {
    attachment: { type: 'template', payload: { template_type: 'button', text: offer.text, buttons } },
  };
}

export async function runInstagramInbound(
  action,
  args,
  {
    transport: api,
    runnerDir,
    signal,
    clock = Date.now,
    wait = (ms) => sleep(ms, undefined, { signal }),
  } = {},
) {
  check(['dm_preview', 'dm_watch'].includes(action), 'Unknown inbound DM action.');
  const started = clock(),
    approved = await inspect(api, args.flows);
  if (action === 'dm_preview')
    return { owner: approved.owner, pin: approved.pin, offers: approved.offers, mode: 'preview' };
  check(
    args.confirm === true && args.overlap_off === true && approved.pin === args.pin,
    'Confirm this exact preview and switch off overlapping native/third-party rules first.',
  );
  const seconds = args.seconds ?? 30,
    maxReads = args.max_reads ?? 45,
    maxSends = args.max_sends ?? 6;
  check(
    number(seconds, 1, 300) && number(maxReads, 1, 120) && number(maxSends, 1, 20),
    'Invalid foreground watch budget.',
  );
  const recipient = args.recipient;
  check(
    !recipient || (/^\d{1,30}$/.test(recipient.id) && /^[A-Za-z0-9._]{1,30}$/.test(recipient.username)),
    'The optional test recipient needs an Instagram-scoped ID and username.',
  );
  const since = args.since === undefined ? started : Date.parse(args.since);
  check(
    Number.isFinite(since) && since <= started && (since === started || (recipient && started - since < day)),
    'Earlier starts require one named consenting recipient within the current 24-hour window.',
  );
  const until = started + seconds * 1000,
    scope = digest(['instagram-inbound', approved.identity]),
    shared = digest(['magic-word:instagram', api.origin, api.account, api.owner]),
    lease = randomUUID(),
    db = openLedger(runnerDir);
  const report = {
    reads: 1,
    attempts: 0,
    accepted: 0,
    unknown: 0,
    rejected: 0,
    ambiguous: 0,
    stop_reason: 'deadline',
  };
  const atMost = Number(process.env.MAGICWORD_INSTAGRAM_REQUESTS_PER_HOUR ?? 180);
  const seen = new Set(),
    lastUpdated = new Map();
  function guard() {
    if (signal?.aborted) throw new Stop('cancelled');
    if (clock() >= until) throw new Stop('deadline');
    if (db.prepare('SELECT lease FROM dm_button_watch WHERE scope=?').get(scope)?.lease !== lease)
      throw new Stop('stopped');
  }
  // Use the same provider budget and cooldown as the existing comment runner.
  function budget(kind) {
    guard();
    if (kind === 'read' && report.reads >= maxReads) throw new Stop('read_budget');
    if (kind === 'send' && report.attempts >= maxSends) throw new Stop('send_budget');
    const at = clock();
    atomic(db, () => {
      db.prepare('DELETE FROM usage WHERE at<?').run(at - 3600000);
      if ((db.prepare('SELECT until FROM cooldown WHERE scope=?').get(shared)?.until ?? 0) > at)
        throw new Stop('provider_cooldown');
      if (db.prepare('SELECT COUNT(*) AS n FROM usage WHERE scope=?').get(shared).n >= atMost)
        throw new Stop('hourly_request_budget');
      db.prepare('INSERT INTO usage VALUES(?,?,?)').run(shared, at, kind);
    });
    if (kind === 'read') report.reads++;
  }
  async function latest(thread) {
    budget('read');
    const page = await api.proxy(encodeURIComponent(thread) + '/messages', {
      fields: 'id,from,message,created_time',
      limit: 1,
    });
    check(Array.isArray(page?.data), 'Instagram did not confirm message history.');
    return page.data[0];
  }
  async function processThread(thread) {
    const updated = Date.parse(thread.updated_time),
      people = thread.participants?.data;
    if (
      !thread.id ||
      thread.is_owner === false ||
      !Number.isFinite(updated) ||
      updated + 999 < since ||
      !Array.isArray(people) ||
      people.length !== 2 ||
      thread.participants?.paging?.next
    )
      return;
    const owner = people.find((p) => user(p.username) === api.owner),
      actor = people.find((p) => user(p.username) !== api.owner);
    if (
      !owner?.id ||
      !actor?.id ||
      actor.id === owner.id ||
      (recipient && !(actor.id === recipient.id && user(actor.username) === user(recipient.username)))
    )
      return;
    if (lastUpdated.get(thread.id) === updated && clock() - updated > 5000) return;
    const m = await latest(thread.id);
    lastUpdated.set(thread.id, updated);
    if (!m?.id || m.from?.id !== actor.id || typeof m.message !== 'string' || seen.has(m.id)) return;
    const at = Date.parse(m.created_time);
    if (!Number.isFinite(at) || at < since || at > clock() || clock() - at >= day) return;
    seen.add(m.id);
    const hits = approved.offers.filter((o) => matchesKeywords(o.keyword, m.message, o.aliases));
    if (hits.length !== 1) {
      if (hits.length > 1) report.ambiguous++;
      return;
    }
    const offer = hits[0],
      key = digest([approved.identity, m.id]);
    if (db.prepare('SELECT 1 FROM dm_button_attempt WHERE scope=? AND incoming=?').get(scope, key)) return;
    // Hold while the comment runner is waiting for this participant's tap, even if its label contains an inbound keyword.
    const commentPending = () =>
      Boolean(
        db
          .prepare(
            `SELECT 1 FROM event WHERE scope=? AND (recipient=? OR actor=?) AND
      (reply_mid=? OR (attempt_at>=? AND state IN ('opening_attempt','format_refused','waiting','delivery_attempt','unknown'))) LIMIT 1`,
          )
          .get(shared, actor.id, actor.id, m.id, clock() - day),
      );
    if (commentPending()) return;
    for (const pinned of approved.offers) {
      const updatedOffer = inboundOffer(await api.draft(pinned.flow), pinned.flow);
      check(
        digest(updatedOffer) === digest(pinned),
        'A selected DM draft changed. Preview the offer set again.',
      );
    }
    const message = await websiteMessage(api, offer),
      current = await latest(thread.id);
    if (
      current?.id !== m.id ||
      current.from?.id !== actor.id ||
      current.message !== m.message ||
      clock() - at >= day ||
      commentPending()
    )
      return;
    budget('send');
    if (
      !db
        .prepare(
          "INSERT OR IGNORE INTO dm_button_attempt(scope,incoming,flow,at,state) VALUES(?,?,?,?,'attempting')",
        )
        .run(scope, key, offer.flow, clock()).changes
    )
      return;
    report.attempts++;
    let state = 'unknown',
      mid = null,
      halt;
    try {
      const sent = await api.send({ id: actor.id }, message);
      if (sent?.recipient_id === actor.id && typeof sent.message_id === 'string' && sent.message_id) {
        state = 'accepted';
        mid = sent.message_id;
      }
    } catch (e) {
      if (e instanceof ProviderRefusal || e instanceof UnsupportedFormat) state = 'rejected';
      if (e instanceof ProviderLimit) halt = e;
    }
    db.prepare('UPDATE dm_button_attempt SET state=?,provider_id=? WHERE scope=? AND incoming=?').run(
      state,
      mid ? digest(mid) : null,
      scope,
      key,
    );
    report[state]++;
    if (halt) throw halt;
    if (state !== 'accepted') throw new Stop(state === 'unknown' ? 'uncertain_send' : 'provider_rejected');
    if (report.attempts >= maxSends) throw new Stop('send_budget');
  }
  try {
    ledger(db);
    check(number(atMost, 1, 10000), 'Invalid hourly request budget.');
    const acquired = atomic(db, () => {
      db.prepare('DELETE FROM dm_button_watch WHERE expires<=?').run(clock());
      return db
        .prepare('INSERT OR IGNORE INTO dm_button_watch VALUES(?,?,?)')
        .run(scope, lease, until + 30000).changes;
    });
    check(acquired, leaseBusy);
    while (clock() < until) {
      let after;
      do {
        budget('read');
        const page = await api.proxy('me/conversations', {
          platform: 'instagram',
          fields: 'id,participants,updated_time,is_owner',
          limit: 25,
          after,
          user_id: recipient?.id,
        });
        check(Array.isArray(page.data), 'Instagram did not confirm the conversations.');
        if (recipient)
          check(
            page.data.length <= 1 && !page.paging?.next,
            'The selected recipient has an ambiguous conversation.',
          );
        for (const thread of page.data) await processThread(thread);
        const more =
          page.paging?.next &&
          page.data.length &&
          page.data.some((t) => Date.parse(t.updated_time) + 999 >= since);
        after = more ? page.paging.cursors?.after : null;
        check(!more || typeof after === 'string', 'Incomplete Instagram cursor.');
      } while (after);
      guard();
      await wait(Math.min(recipient ? 3000 : 25000, until - clock()));
    }
  } catch (e) {
    if (e instanceof ProviderLimit) {
      db.prepare('INSERT OR REPLACE INTO cooldown VALUES(?,?)').run(shared, clock() + 3600000);
      report.stop_reason = 'provider_cooldown';
    } else if (e instanceof Stop || signal?.aborted)
      report.stop_reason = signal?.aborted ? 'cancelled' : e.message;
    else throw e;
  } finally {
    try {
      db.prepare('DELETE FROM dm_button_watch WHERE scope=? AND lease=?').run(scope, lease);
    } finally {
      db.close();
    }
  }
  return report;
}

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { atomic, expire, openLedger, status } from './instagram-ledger.mjs';
import { isDirectWebsiteUrl, isWebsiteButtonText, resolveDirectWebsiteUrl, websiteButtonMessage } from '../src/instagram-website-button.mjs';
import { matchesKeywords, normalizeAliases, normalizeKeyword } from '../src/keywords.mjs';
import {
  check,
  InstagramTransport,
  ProviderLimit,
  ProviderRefusal,
  sha,
  UnsupportedFormat,
  user,
} from './instagram-transport.mjs';

const day = 86400000;
const int = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const keys = (obj, allowed) =>
  obj && typeof obj === 'object' && Object.keys(obj).every((k) => allowed.includes(k));
const canon = (x) =>
  Array.isArray(x)
    ? x.map(canon)
    : x && typeof x === 'object'
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, canon(x[k])]),
        )
      : x;
const textValue = (s, max) =>
  typeof s === 'string' && s.trim().length > 0 && s.length <= max && !s.includes('{{');
const nowISO = (s) => (typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN);

// A single keyword keeps the exact whole-comment behavior used by already-approved campaigns.
function matchesCampaign(words, comment) {
  if (typeof comment !== 'string') return false;
  return words.includes(',') ? matchesKeywords(words, comment) : user(comment.trim()) === user(words);
}

export function offerFromDraft(row, reel, flow) {
  check(
    row?.id === flow &&
      row.enabled === false &&
      row.deleted === false &&
      Array.isArray(row.validation) &&
      !row.validation.length,
    'Select a valid disabled hosted draft.',
  );
  const g = row.graph,
    trigger = g?.trigger;
  check(
    trigger?.source === 'comment' &&
      [null, reel].includes(trigger.media_id) &&
      !trigger.public_reply &&
      textValue(trigger.keyword, 200) &&
      !/[|\r\n]/.test(trigger.keyword),
    'Use literal comment keywords for this media without a public reply.',
  );
  check(
    g.nodes?.length === 3 && g.edges?.length === 2,
    'Use a trigger, one opening button and one delivery message.',
  );
  const n = new Map(g.nodes.map((node) => [node.id, node])),
    start = g.nodes.filter((node) => node.kind === 'trigger');
  check(n.size === 3 && start.length === 1, 'Invalid trigger.');
  const edge = (node, port) => {
    const e = g.edges.find((e) => e.from === node.id && e.port === port);
    return n.get(e?.to);
  };
  const bubble = (node) => {
    const d = node?.data,
      b = d?.bubbles?.[0];
    check(
      node?.kind === 'message' &&
        keys(d, ['bubbles', 'quick_replies']) &&
        !d.quick_replies?.length &&
        d.bubbles.length === 1 &&
        keys(b, ['text', 'buttons']) &&
        textValue(b.text, 1000),
      'Only one literal text bubble per step is supported.',
    );
    return b;
  };
  const opening = edge(start[0], 'next'),
    b = bubble(opening),
    button = b.buttons?.[0];
  check(
    b.buttons?.length === 1 &&
      keys(button, ['id', 'title']) &&
      textValue(button.id, 100) &&
      textValue(button.title, 20),
    'The opening requires one reply button.',
  );
  const final = edge(opening, button.id),
    answer = bubble(final);
  check(
    final.id !== opening.id && (answer.buttons?.length ?? 0) <= 1,
    'Connect the opening button directly to one final message with at most one website button.',
  );
  const keyword = trigger.keyword.trim();
  const aliases = normalizeAliases(trigger.aliases === undefined ? [] : trigger.aliases, keyword);
  const words = [keyword, ...aliases].join(',');
  if (words.includes(',')) {
    check(
      !keyword.includes('*') && keyword.split(',').every(part => normalizeKeyword(part)),
      'Each keyword in an alias campaign must contain letters or numbers without wildcards.',
    );
  }
  const links = answer.text.match(/https?:\/\/[^\s<>"]+/gi) || [];
  const website = answer.buttons?.[0];
  if (website) {
    check(
      keys(website, ['id', 'title', 'url', 'direct']) && textValue(website.id, 100) &&
      textValue(website.title, 20) && isDirectWebsiteUrl(website.url) && isWebsiteButtonText(answer.text),
      'Use one website button with a title and direct HTTPS destination. Keep URLs out of the final message text.',
    );
  } else {
    check(links.length === 1, 'The final message must contain one HTTPS destination.');
  }
  const url = new URL(website?.url ?? links[0]);
  check(
    url.protocol === 'https:' && url.hostname && !url.username && !url.password,
    'Use a public HTTPS destination without credentials.',
  );
  return {
    pin: sha(JSON.stringify(canon(g))),
    keyword,
    aliases,
    words,
    opening: b.text,
    label: button.title,
    delivery: answer.text,
    delivery_node: final.id,
    destination: website?.url ?? links[0],
    direct_website: website?.direct === true,
    website_button: website ? { id: website.id, title: website.title, url: website.url } : null,
  };
}

const localScope = (api) =>
  sha(JSON.stringify(['magic-word:instagram', api.origin, api.account, api.owner]));
const active = (db, scope, reel, flow) =>
  db
    .prepare("SELECT * FROM campaign WHERE scope=? AND reel=? AND flow=? AND state='active'")
    .get(scope, reel, flow);
function stillActive(db, c, at) {
  check(
    db
      .prepare("SELECT 1 FROM campaign WHERE id=? AND state='active' AND start<=? AND end>?")
      .get(c.id, at, at),
    'Campaign is stopped, scheduled or expired.',
  );
}
async function inspect(api, reel, flow) {
  const [identity, row] = await Promise.all([api.verify(reel), api.draft(flow)]);
  return { ...identity, ...offerFromDraft(row, reel, flow) };
}
function bounded(value, fallback, min, max, name) {
  const result = value === undefined ? fallback : Number(value);
  check(int(result, min, max), 'Invalid ' + name + ' (range ' + min + '–' + max + ').');
  return result;
}

class WatchLimit extends Error {}
function quota(db, scope, kind, at, max) {
  // Count calls across concurrent watches. Local ceilings are conservative; Meta can impose lower limits.
  return atomic(db, () => {
    db.prepare('DELETE FROM usage WHERE at<?').run(at - 3600000);
    const cool = db.prepare('SELECT until FROM cooldown WHERE scope=?').get(scope)?.until || 0;
    if (cool > at) throw new WatchLimit('provider_cooldown');
    if (db.prepare('SELECT COUNT(*) AS n FROM usage WHERE scope=?').get(scope).n >= max)
      throw new WatchLimit('hourly_request_budget');
    db.prepare('INSERT INTO usage VALUES(?,?,?)').run(scope, at, kind);
  });
}

async function watch(db, api, c, args, opt) {
  let offer;
  const clock = opt.clock || Date.now,
    wait = opt.sleep || ((ms) => sleep(ms, undefined, { signal: opt.signal }));
  const seconds = bounded(args.seconds, 20, 1, 300, 'seconds'),
    maxReads = bounded(args.max_reads, 45, 1, 120, 'max_reads'),
    maxSends = bounded(args.max_sends, 6, 1, 20, 'max_sends');
  const maxHourly = bounded(
    process.env.MAGICWORD_INSTAGRAM_REQUESTS_PER_HOUR,
    180,
    1,
    10000,
    'hourly request budget',
  );
  const deadline = clock() + seconds * 1000,
    report = {
      reads: 0,
      send_attempts: 0,
      openings_accepted: 0,
      deliveries_accepted: 0,
      stop_reason: 'deadline',
    };
  const guard = () => {
    if (opt.signal?.aborted) throw new WatchLimit('cancelled');
    if (clock() >= deadline) throw new WatchLimit('deadline');
    if (clock() >= c.end) throw new WatchLimit('expired');
    if (clock() < c.start) throw Error('Campaign is scheduled to start later.');
    if (active(db, c.scope, c.reel, c.flow)?.id !== c.id) throw new WatchLimit('stopped');
  };
  const checkDraft = async () => {
    guard();
    const latest = offerFromDraft(await api.draft(c.flow), c.reel, c.flow);
    if (latest.pin !== c.pin) throw Error('The hosted flow changed. Stop and preview it again.');
    guard();
  };
  let readKind = 'verify';
  api.readCheck = () => {
    guard();
    if (report.reads >= maxReads) throw new WatchLimit('read_budget');
    quota(db, c.scope, readKind, clock(), maxHourly);
    report.reads++;
  };
  const spending = () => {
    guard();
    if (report.send_attempts >= maxSends) throw new WatchLimit('send_budget');
    quota(db, c.scope, 'send', clock(), maxHourly);
  };
  const record = (cid, stage, format, state) => {
    db.prepare(
      'UPDATE attempt SET state=?,finished=? WHERE scope=? AND comment=? AND stage=? AND format=?',
    ).run(state, clock(), c.scope, cid, stage, format);
  };
  async function dispatch(cid, stage, format, recipient, message, claim) {
    await checkDraft();
    spending();
    const claimed = atomic(db, () => {
      stillActive(db, c, clock());
      if (!claim()) return false;
      db.prepare("INSERT INTO attempt VALUES(?,?,?,?,?,'attempted',NULL)").run(
        c.scope,
        cid,
        stage,
        format,
        clock(),
      );
      return true;
    });
    if (!claimed) return false;
    report.send_attempts++;
    try {
      const result = await api.send(recipient, message);
      check(
        typeof result?.message_id === 'string' && result.message_id.length > 0,
        'Provider acceptance was not established.',
      );
      const mid = result.message_id;
      atomic(db, () => {
        if (stage === 'opening') {
          const actor = db
            .prepare('SELECT actor FROM event WHERE scope=? AND comment=?')
            .get(c.scope, cid).actor;
          const target = result.recipient_id || actor;
          check(
            typeof target === 'string' && /^\d+$/.test(target),
            'Private-reply recipient identity could not be verified.',
          );
          db.prepare(
            "UPDATE event SET state='waiting',opening_mid=?,recipient=? WHERE scope=? AND comment=?",
          ).run(mid, target, c.scope, cid);
        } else {
          check(
            !result.recipient_id || result.recipient_id === recipient.id,
            'Unexpected final recipient.',
          );
          db.prepare("UPDATE event SET state='finished',final_mid=? WHERE scope=? AND comment=?").run(
            mid,
            c.scope,
            cid,
          );
        }
        record(cid, stage, format, 'accepted');
      });
      if (stage === 'opening') report.openings_accepted++;
      else report.deliveries_accepted++;
      return true;
    } catch (error) {
      const unsupported = error instanceof UnsupportedFormat && stage === 'opening' && format === 'button';
      const state = unsupported
        ? 'unsupported'
        : error instanceof ProviderRefusal || error instanceof UnsupportedFormat
          ? 'denied'
          : 'unknown';
      atomic(db, () => {
        record(cid, stage, format, state);
        db.prepare('UPDATE event SET state=? WHERE scope=? AND comment=?').run(
          unsupported ? 'format_refused' : state,
          c.scope,
          cid,
        );
        if (error instanceof ProviderLimit || error instanceof ProviderRefusal)
          db.prepare('INSERT OR REPLACE INTO cooldown VALUES(?,?)').run(c.scope, clock() + 3600000);
      });
      // A receipt may already exist at Meta. Only an explicit pre-acceptance format rejection allows a second wire format.
      if (unsupported) return 'unsupported';
      throw error;
    }
  }
  async function confirmations() {
    // Half the rolling allowance stays available for comments, identity checks and sends.
    const checked = db
      .prepare("SELECT COUNT(*) AS n FROM usage WHERE scope=? AND kind='confirmation' AND at>?")
      .get(c.scope, clock() - 3600000).n;
    if (checked >= Math.max(1, Math.floor(maxHourly / 2))) return 0;
    const current = clock();
    const waiting = db
      .prepare(
        `SELECT * FROM event WHERE campaign=? AND state='waiting' AND checked<=? - CASE
      WHEN ?-attempt_at<15000 THEN 800 WHEN ?-attempt_at<60000 THEN 6000
      WHEN ?-attempt_at<300000 THEN 45000 WHEN ?-attempt_at<1800000 THEN 300000 ELSE 1800000 END
      ORDER BY CASE WHEN ?-attempt_at<60000 THEN 0 ELSE 1 END,checked,attempt_at LIMIT 2`,
      )
      .all(c.id, current, current, current, current, current, current);
    readKind = 'confirmation';
    for (const e of waiting) {
      guard();
      const reply = await api.confirmation(e, offer.label, clock());
      db.prepare('UPDATE event SET checked=? WHERE scope=? AND comment=?').run(clock(), c.scope, e.comment);
      if (!reply || !reply.id || reply.at > clock() || clock() - reply.at >= day) continue;
      const seen = clock();
      const website = offer.website_button;
      let message = { text: offer.delivery };
      if (website) {
        const url = offer.direct_website
          ? await resolveDirectWebsiteUrl(website.url, api.origin, () => api.host('/admin/api/youtube_latest_video'))
          : website.url;
        message = websiteButtonMessage(offer.delivery, website.title, url);
      }
      await dispatch(e.comment, 'delivery', website ? 'web_url' : 'text', { id: e.recipient }, message, () => {
        if (clock() - reply.at >= day) return false;
        return (
          db
            .prepare(
              "UPDATE OR IGNORE event SET state='delivery_attempt',reply_mid=?,reply_at=?,detected_at=? WHERE scope=? AND comment=? AND state='waiting'",
            )
            .run(reply.id, reply.at, seen, c.scope, e.comment).changes === 1
        );
      });
    }
    return waiting.length;
  }
  async function fallback(comment, posted) {
    const payload = 'mw:' + c.pin.slice(0, 16) + ':' + comment;
    const message = {
      text: offer.opening,
      quick_replies: [{ content_type: 'text', title: offer.label, payload }],
    };
    return dispatch(
      comment,
      'opening',
      'quick_reply',
      { comment_id: comment },
      message,
      () =>
        clock() - posted < 7 * day &&
        db
          .prepare(
            "UPDATE event SET state='opening_attempt' WHERE scope=? AND comment=? AND state='format_refused'",
          )
          .run(c.scope, comment).changes === 1,
    );
  }
  async function comments() {
    readKind = 'comments';
    const progress = db.prepare('SELECT cursor,head_scans FROM campaign WHERE id=?').get(c.id);
    // Check the head regularly on busy posts, while making progress through older pages.
    const cursor = progress.cursor && progress.head_scans % 3 !== 0 ? progress.cursor : null;
    const page = await api.comments(c.reel, cursor);
    for (const m of page.items) {
      const at = Date.parse(m.timestamp),
        actor = m.from?.id,
        handle = user(m.from?.username);
      if (
        !/^\d+$/.test(m.id || '') ||
        !/^\d+$/.test(actor || '') ||
        !handle ||
        handle === api.owner ||
        !matchesCampaign(offer.words, m.text) ||
        !Number.isFinite(at) ||
        at < c.start ||
        at >= c.end ||
        at > clock() ||
        clock() - at >= 7 * day
      )
        continue;
      if (
        db
          .prepare(`SELECT 1 FROM event WHERE scope=? AND (comment=? OR (reel=? AND flow=? AND actor=?))
            UNION ALL SELECT 1 FROM ambiguous_comment WHERE scope=? AND comment=? LIMIT 1`)
          .get(c.scope, m.id, c.reel, c.flow, actor, c.scope, m.id)
      )
        continue;
      const payload = 'mw:' + c.pin.slice(0, 16) + ':' + m.id;
      const target = { comment_id: m.id };
      const card = {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: offer.opening,
            buttons: [{ type: 'postback', title: offer.label, payload }],
          },
        },
      };
      const opened = await dispatch(m.id, 'opening', 'button', target, card, () => {
        if (clock() - at >= 7 * day) return false;
        // Separate CTAs can both occur in one sentence. Never let watcher order choose the offer.
        const otherCampaigns = db.prepare(
          "SELECT word FROM campaign WHERE scope=? AND reel=? AND id!=? AND state='active' AND start<=? AND end>?",
        ).all(c.scope, c.reel, c.id, at, at);
        if (otherCampaigns.some(other => matchesCampaign(other.word, m.text))) {
          db.prepare('INSERT OR IGNORE INTO ambiguous_comment VALUES(?,?)').run(c.scope, m.id);
          return false;
        }
        if (db.prepare('SELECT 1 FROM ambiguous_comment WHERE scope=? AND comment=?').get(c.scope, m.id))
          return false;
        return (
          db
            .prepare(
              "INSERT OR IGNORE INTO event(scope,comment,campaign,reel,flow,actor,handle,recipient,comment_at,state,attempt_at) VALUES(?,?,?,?,?,?,?,?,?,'opening_attempt',?)",
            )
            .run(c.scope, m.id, c.id, c.reel, c.flow, actor, handle, actor, at, clock()).changes === 1
        );
      });
      if (opened === 'unsupported') await fallback(m.id, at);
    }
    const next = cursor || !progress.cursor ? page.after : progress.cursor;
    db.prepare('UPDATE campaign SET cursor=?,head_scans=head_scans+1 WHERE id=?').run(next || null, c.id);
  }
  let nextComment = 0;
  const priorSignal = api.signal;
  const timeout = AbortSignal.timeout(seconds * 1000);
  api.signal = priorSignal ? AbortSignal.any([priorSignal, timeout]) : timeout;
  try {
    offer = await inspect(api, c.reel, c.flow);
    check(
      c.pin === offer.pin && c.binding === offer.binding,
      'The saved draft or provider binding changed. Stop and preview again.',
    );
    while (clock() < deadline) {
      guard();
      expire(db, clock());
      const refused = db
        .prepare(
          "SELECT e.* FROM event e JOIN attempt a ON a.scope=e.scope AND a.comment=e.comment WHERE e.campaign=? AND e.state='format_refused' AND a.stage='opening' AND a.format='button' AND a.state='unsupported' LIMIT 1",
        )
        .get(c.id);
      if (refused && clock() - refused.comment_at < 7 * day)
        await fallback(refused.comment, refused.comment_at);
      const waiting = await confirmations();
      if (clock() >= nextComment) {
        await comments();
        nextComment = clock() + (opt.idleMs || (waiting ? 5000 : 1500));
      }
      if (report.send_attempts >= maxSends) throw new WatchLimit('send_budget');
      const remaining = deadline - clock();
      if (remaining > 0)
        await wait(Math.min(waiting ? 800 : Math.min(1100, nextComment - clock()), remaining));
    }
  } catch (e) {
    if (e instanceof WatchLimit) report.stop_reason = e.message;
    else if (e.name === 'AbortError' || timeout.aborted || opt.signal?.aborted)
      report.stop_reason = opt.signal?.aborted ? 'cancelled' : 'deadline';
    else if (e instanceof ProviderLimit) {
      db.prepare('INSERT OR REPLACE INTO cooldown VALUES(?,?)').run(c.scope, clock() + 3600000);
      report.stop_reason = 'provider_cooldown';
    } else throw e;
  } finally {
    delete api.readCheck;
    api.signal = priorSignal;
  }
  expire(db, clock());
  return { ...report, ...status(db, c.scope, c.reel, c.flow) };
}

export async function runInstagramCampaign(action, args = {}, options = {}) {
  if (action === 'simulate')
    return (await import('./instagram-simulation.mjs')).simulate(runInstagramCampaign);
  check(
    ['preview', 'start', 'status', 'stop', 'watch'].includes(action),
    'Unknown Instagram campaign action.',
  );
  const selected = args.reel !== undefined || args.flow !== undefined;
  const reel = String(args.reel || ''),
    flow = Number(args.flow);
  if (action !== 'status' || selected)
    check(
      /^\d{1,40}$/.test(reel) && int(flow, 1, Number.MAX_SAFE_INTEGER),
      'Select a numeric Instagram media ID and a positive hosted flow ID.',
    );
  const signal = options.signal;
  signal?.throwIfAborted();
  const api =
    options.transport ||
    new InstagramTransport(options.profilePath || process.env.MAGICWORD_HOSTED_PROFILE || undefined, {
      signal,
    });
  const scope = localScope(api),
    clock = options.clock || Date.now;
  if (action === 'preview') {
    const x = await inspect(api, reel, flow);
    return {
      owner: x.owner,
      permalink: x.permalink,
      reel,
      flow,
      pin: x.pin,
      keyword: x.keyword,
      aliases: x.aliases,
      match_mode: x.words.includes(',') ? 'whole_words' : 'exact_comment',
      opening: x.opening,
      button: x.label,
      delivery: x.delivery,
      delivery_node: x.delivery_node,
      destination: x.destination,
      website_button: x.website_button,
      dispatch: false,
    };
  }
  const ownDb = !options.db,
    db = options.db || openLedger(options.runnerDir);
  try {
    expire(db, clock());
    if (action === 'status') return status(db, scope, selected ? reel : null, selected ? flow : null);
    check(args.confirm === true, 'This action requires explicit operator confirmation.');
    if (action === 'stop') {
      atomic(db, () => {
        db.prepare(
          "UPDATE campaign SET state='stopped' WHERE scope=? AND reel=? AND flow=? AND state='active'",
        ).run(scope, reel, flow);
        expire(db, clock());
      });
      return status(db, scope, reel, flow);
    }
    if (action === 'start') {
      const binding = await inspect(api, reel, flow);
      const now = clock(),
        start = args.start === 'now' ? now : nowISO(args.start),
        end = nowISO(args.end);
      check(
        Number.isFinite(start) && Number.isFinite(end) && end > start && end > now,
        'Supply an explicit future end and a valid start (now or a timezone-qualified timestamp).',
      );
      check(
        args.overlap_off === true && args.pin === binding.pin,
        'Confirm overlapping native rules are off and supply the previewed graph pin.',
      );
      atomic(db, () => {
        expire(db, now);
        const prior = active(db, scope, reel, flow);
        if (prior) {
          check(
            prior.binding === binding.binding &&
              prior.pin === binding.pin &&
              prior.end === end &&
              (args.start === 'now' || prior.start === start),
            'Another activation is in effect. Stop it before changing this campaign.',
          );
          return;
        }
        check(start >= now, 'Choose now or a future start; past comments are excluded.');
        // Live rows created by older runners have one plain word in this column.
        const requested = new Set(binding.words.split(',').map(normalizeKeyword));
        const others = db.prepare(
          "SELECT word FROM campaign WHERE scope=? AND reel=? AND state='active'",
        ).all(scope, reel);
        check(
          !others.some(({ word }) => {
            if (!binding.words.includes(',') && !word.includes(',')) return word === user(binding.words);
            return word.split(',').some(term => requested.has(normalizeKeyword(term)));
          }),
          'The selected post already has an active offer using this keyword or alias.',
        );
        db.prepare(
          "INSERT INTO campaign(scope,reel,flow,binding,pin,word,start,end,state) VALUES(?,?,?,?,?,?,?,?,'active')",
        ).run(scope, reel, flow, binding.binding, binding.pin, user(binding.words), start, end);
      });
      return status(db, scope, reel, flow);
    }
    const c = active(db, scope, reel, flow);
    check(c, 'No active campaign matches this flow and owner connection.');
    return await watch(db, api, c, args, options);
  } finally {
    if (ownDb) db.close();
  }
}

export async function followInstagramCampaign(args, options = {}) {
  check(args.confirm === true, 'Following a live campaign requires explicit confirmation.');
  const clock = options.clock || Date.now;
  const wait = options.sleep || ((ms) => sleep(ms, undefined, { signal: options.signal }));
  const api =
    options.transport ||
    new InstagramTransport(options.profilePath || process.env.MAGICWORD_HOSTED_PROFILE || undefined, {
      signal: options.signal,
    });
  const db = options.db || openLedger(options.runnerDir),
    scope = localScope(api);
  const selection = { reel: args.reel, flow: args.flow };
  check(
    /^\d{1,40}$/.test(String(selection.reel)) && int(Number(selection.flow), 1, Number.MAX_SAFE_INTEGER),
    'Invalid reel or flow.',
  );
  const hourly = bounded(
    process.env.MAGICWORD_INSTAGRAM_REQUESTS_PER_HOUR,
    180,
    1,
    10000,
    'hourly request budget',
  );
  let target;
  try {
    expire(db, clock());
    target = active(db, scope, String(selection.reel), Number(selection.flow));
    check(target, 'Select an active campaign before following.');
    // A foreground process can run through this explicit end. Replacing a campaign requires a new invocation.
    while (clock() < target.end && !options.signal?.aborted) {
      const selected = active(db, scope, String(selection.reel), Number(selection.flow));
      if (!selected || selected.id !== target.id) break;
      if (clock() < target.start) {
        await wait(Math.min(15000, target.start - clock()));
        continue;
      }
      const cool = db.prepare('SELECT until FROM cooldown WHERE scope=?').get(scope)?.until || 0;
      const quota = db
        .prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM usage WHERE scope=? AND at>?')
        .get(scope, clock() - 3600000);
      const available = Math.max(cool, quota.n >= hourly ? quota.first + 3600001 : 0);
      if (available > clock()) {
        await wait(Math.min(15000, available - clock(), target.end - clock()));
        continue;
      }
      const result = await runInstagramCampaign(
        'watch',
        { ...args, seconds: Math.max(1, Math.min(300, Math.ceil((target.end - clock()) / 1000))) },
        { ...options, db, transport: api, idleMs: Math.max(1500, Math.ceil((3600000 / hourly) * 1.5)) },
      );
      options.onWindow?.(result);
      if (result.stop_reason === 'cancelled') break;
    }
    expire(db, clock());
    return status(db, scope, String(args.reel), Number(args.flow));
  } finally {
    if (!options.db) db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [action, ...flags] = process.argv.slice(2),
      args = {};
    const names = new Set([
      'reel',
      'flow',
      'start',
      'end',
      'pin',
      'overlap_off',
      'confirm',
      'seconds',
      'max_reads',
      'max_sends',
    ]);
    for (let i = 0; i < flags.length; i++) {
      const match = /^--([\w-]+)(?:=(.*))?$/.exec(flags[i]);
      check(match, 'Invalid campaign option.');
      const key = match[1].replaceAll('-', '_');
      check(names.has(key) && !(key in args), 'Unknown or duplicate campaign option.');
      if (['confirm', 'overlap_off'].includes(key))
        args[key] = match[2] === undefined || match[2] === 'true';
      else {
        args[key] = match[2] ?? flags[++i];
        check(args[key] !== undefined, 'Missing campaign option value.');
      }
    }
    const result =
      action === 'follow'
        ? await followInstagramCampaign(args, {
            onWindow: (r) =>
              console.error(
                JSON.stringify({
                  stop_reason: r.stop_reason,
                  reads: r.reads,
                  openings: r.openings_accepted,
                  deliveries: r.deliveries_accepted,
                }),
              ),
          })
        : await runInstagramCampaign(action, args);
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}

import { afterEach, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { openLedger } from '../scripts/instagram-ledger.mjs';
import { fixture } from '../scripts/instagram-simulation.mjs';
import {
  followInstagramCampaign,
  offerFromDraft,
  runInstagramCampaign,
} from '../scripts/instagram-runner.mjs';
import {
  decodeProvider,
  InstagramTransport,
  ProviderLimit,
  ProviderRefusal,
  UnsupportedFormat,
} from '../scripts/instagram-transport.mjs';
const cleanup = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});
function setup() {
  const f = fixture(),
    db = openLedger(':memory:');
  cleanup.push(() => db.close());
  const args = { reel: f.reel, flow: f.flow },
    options = { transport: f.api, db, clock: f.clock, sleep: f.sleep };
  const call = (action, extras = {}) => runInstagramCampaign(action, { ...args, ...extras }, options);
  const end = new Date(f.date + 120000).toISOString();
  async function start() {
    const x = await call('preview');
    return call('start', { start: 'now', end, pin: x.pin, overlap_off: true, confirm: true });
  }
  return { ...f, args, options, call, start, end, db };
}
it('exercises the normal CLI simulation without accessing an account or file-backed ledger', async () => {
  expect(await runInstagramCampaign('simulate')).toMatchObject({
    mode: 'offline_simulation',
    external_requests: 0,
    matched_alias: 'prnt',
    opening: 'attached_postback_button',
    deliveries: 1,
  });
});
it('requires a reviewed selection and activation window, and refuses changed graphs while armed', async () => {
  const f = setup();
  await expect(f.call('watch', { confirm: true, seconds: 2 })).rejects.toThrow(/No active/);
  await expect(
    f.call('start', { confirm: true, start: 'now', end: f.end, pin: 'wrong', overlap_off: true }),
  ).rejects.toThrow(/graph pin/);
  await f.start();
  f.graph.nodes[2].data.bubbles[0].text = 'Other https://example.org/changed';
  await expect(f.call('watch', { confirm: true, seconds: 2 })).rejects.toThrow(/changed/);
  expect(f.api.calls).toHaveLength(0);
});
it('does not send on preview, before the start, or after stop', async () => {
  const f = setup();
  const x = await f.call('preview');
  await f.call('start', {
    confirm: true,
    overlap_off: true,
    start: new Date(f.date + 10000).toISOString(),
    end: f.end,
    pin: x.pin,
  });
  await expect(f.call('watch', { confirm: true, seconds: 2 })).rejects.toThrow(/scheduled/);
  await f.call('stop', { confirm: true });
  await expect(f.call('watch', { confirm: true, seconds: 2 })).rejects.toThrow(/No active/);
  expect(f.api.calls).toEqual([]);
});
it('persists opening and final claims across restarts, reads actual marker and stage times', async () => {
  const f = setup(),
    dir = mkdtempSync(join(tmpdir(), 'mw-ledger-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  delete f.options.db;
  f.options.runnerDir = dir;
  await f.start();
  // First invocation sends opening only, second correlates the reply; repeat polling does not send again.
  await f.call('watch', { confirm: true, seconds: 3 });
  expect(f.api.calls).toHaveLength(1);
  const watched = await f.call('watch', { confirm: true, seconds: 9 });
  await f.call('watch', { confirm: true, seconds: 2 });
  expect(f.api.calls).toHaveLength(2);
  expect(watched.campaigns[0].recent_timings[0].reply_to_accept_ms).toBeGreaterThanOrEqual(0);
  expect(watched.campaigns[0].events).toEqual([{ state: 'finished', count: 1 }]);
});
it('allows a quick reply only on an explicit Meta format refusal', async () => {
  const f = setup(),
    real = f.api.send.bind(f.api);
  const formats = [];
  f.api.send = async (target, message) => {
    formats.push(message.attachment ? 'button' : message.quick_replies ? 'quick_reply' : 'text');
    if (message.attachment) throw new UnsupportedFormat('unsupported');
    return real(target, message);
  };
  await f.start();
  await f.call('watch', { confirm: true, seconds: 8 });
  expect(formats).toEqual(['button', 'quick_reply', 'text']);
});
it.each([new Error('timeout'), new ProviderRefusal('denied'), new ProviderLimit('limit')])(
  'never tries another send after ambiguous acceptance, permissions denial or rate limit',
  async (error) => {
    const f = setup();
    let n = 0;
    f.api.send = async () => {
      n++;
      throw error;
    };
    await f.start();
    await f.call('watch', { confirm: true, seconds: 4 }).catch(() => {});
    await f.call('watch', { confirm: true, seconds: 4 }).catch(() => {});
    expect(n).toBe(1);
  },
);
it('stops a foreground follow at the selected campaign end across bounded windows', async () => {
  const f = setup(),
    x = await f.call('preview');
  await f.call('start', {
    confirm: true,
    start: 'now',
    end: new Date(f.date + 8000).toISOString(),
    pin: x.pin,
    overlap_off: true,
  });
  const result = await followInstagramCampaign({ ...f.args, confirm: true }, f.options);
  expect(result.campaigns[0].state).toBe('expired');
});
it('rejects offers with public replies, extra branches, other media and final credentials', async () => {
  for (const change of [
    (g) => {
      g.trigger.public_reply = 'thanks';
    },
    (g) => {
      g.trigger.media_id = '999';
    },
    (g) => {
      g.edges.push({});
    },
    (g) => {
      g.nodes[2].data.bubbles[0].text = 'https://someone:pw@example.org/';
    },
  ]) {
    const f = fixture();
    change(f.graph);
    expect(() =>
      offerFromDraft(
        { id: f.flow, enabled: false, deleted: false, validation: [], graph: f.graph },
        f.reel,
        f.flow,
      ),
    ).toThrow();
  }
});
it('requires a definitive formatting error and excludes scope, ambiguous and transient rejections', () => {
  const parse =
    (msg, extra = {}) =>
    () =>
      decodeProvider(JSON.stringify({ error: { code: 100, message: msg, ...extra } }), true);
  expect(parse('This attachment template is not supported')).toThrow(UnsupportedFormat);
  for (const fn of [
    parse('Unsupported post request'),
    parse('Button not supported for this account'),
    parse('Button not supported', { is_transient: true }),
  ]) {
    expect(fn).toThrow();
    expect(fn).not.toThrow(UnsupportedFormat);
  }
});
it('caches one verified two-party conversation, anchors on accepted opening, rejects lookalike messages', async () => {
  const api = Object.create(InstagramTransport.prototype);
  api.owner = 'artist';
  api.threads = new Map();
  const calls = [];
  const date = Date.UTC(2030, 0, 1),
    iso = new Date(date).toISOString();
  let messages = [
    { id: 'tap', from: { id: '4' }, message: 'Show it', created_time: iso },
    { id: 'open', from: { id: '3' } },
  ];
  api.proxy = async (path) => {
    calls.push(path);
    return {
      data:
        path === 'me/conversations'
          ? [
              {
                id: 'thread',
                participants: {
                  data: [
                    { username: 'artist', id: '3' },
                    { username: 'reader', id: '4' },
                  ],
                },
              },
            ]
          : messages,
    };
  };
  const e = { recipient: '4', handle: 'reader', opening_mid: 'open', attempt_at: date - 1000 };
  expect(await api.confirmation(e, 'Show it', date)).toEqual({ id: 'tap', at: date });
  messages = [{ id: 'later', from: { id: '3' } }, ...messages];
  expect(await api.confirmation(e, 'Show it', date)).toBeNull();
  messages = [{ id: 'typed', from: { id: '4' }, message: 'Show it', created_time: iso }];
  expect(await api.confirmation(e, 'Show it', date)).toBeNull();
  expect(calls.filter((p) => p === 'me/conversations')).toHaveLength(1);
});

it('resumes only a durable explicit format rejection when the prior send budget ended at one', async () => {
  const f = setup();
  const actual = f.api.send.bind(f.api);
  const wire = [];
  f.api.send = (target, message) => {
    if (message.attachment) {
      wire.push('button');
      throw new UnsupportedFormat('unsupported');
    }
    wire.push(message.quick_replies ? 'quick_reply' : 'text');
    return actual(target, message);
  };
  await f.start();
  await f.call('watch', { confirm: true, seconds: 4, max_sends: 1 });
  expect(wire).toEqual(['button']);
  await f.call('watch', { confirm: true, seconds: 8 });
  expect(wire).toEqual(['button', 'quick_reply', 'text']);
});

it('paces ignored openings and reserves reads for new comments', async () => {
  const f = setup();
  let scans = 0,
    polls = 0;
  const previous = f.api.comments.bind(f.api);
  f.api.comments = (...args) => {
    scans++;
    return previous(...args);
  };
  f.api.confirmation = async () => {
    f.api.readCheck();
    polls++;
    return null;
  };
  const p = await f.call('preview');
  await f.call('start', {
    start: 'now',
    end: new Date(f.date + 2 * 3600000).toISOString(),
    pin: p.pin,
    overlap_off: true,
    confirm: true,
  });
  await runInstagramCampaign(
    'watch',
    { ...f.args, seconds: 300, max_reads: 120, confirm: true },
    { ...f.options, idleMs: 30000 },
  );
  expect(polls).toBeGreaterThan(0);
  expect(polls).toBeLessThan(45);
  expect(scans).toBeGreaterThanOrEqual(9);
  await f.sleep(45 * 60000);
  const before = polls;
  await runInstagramCampaign(
    'watch',
    { ...f.args, seconds: 300, max_reads: 120, confirm: true },
    { ...f.options, idleMs: 30000 },
  );
  expect(polls - before).toBeLessThanOrEqual(1);
});

it('rejects unrelated sender and duplicate confirmations even when the title matches', async () => {
  const api = Object.create(InstagramTransport.prototype);
  api.owner = 'artist';
  api.threads = new Map();
  const at = Date.UTC(2030, 0, 1),
    e = { recipient: '4', handle: 'reader', opening_mid: 'open', attempt_at: at - 1000 };
  let messages = [];
  api.proxy = async (path) => ({
    data:
      path === 'me/conversations'
        ? [
            {
              id: 'thread',
              participants: {
                data: [
                  { id: '3', username: 'artist' },
                  { id: '4', username: 'reader' },
                ],
              },
            },
          ]
        : messages,
  });
  const m = (id, actor) => ({
    id,
    from: { id: actor },
    message: 'Show it',
    created_time: new Date(at).toISOString(),
  });
  const opening = m('open', '3');
  messages = [m('third', '5'), opening];
  expect(await api.confirmation(e, 'Show it', at)).toBeNull();
  messages = [m('first', '4'), m('duplicate', '4'), opening];
  expect(await api.confirmation(e, 'Show it', at)).toBeNull();
});

it('previews the reviewed aliases and delivers one opener for a whole term, listed typo, or phrase', async () => {
  const f = setup();
  f.graph.trigger.aliases = [' CATLOG ', 'Print List', 'catlog', 'PRINT'];
  expect(await f.call('preview')).toMatchObject({ keyword: 'PRINT', aliases: ['CATLOG', 'Print List'], match_mode: 'whole_words' });
  const samples = ['Please CATLOG!', 'print AND Catlog', 'please print-list', 'sprint', 'catlogger', 'catlg'];
  const incoming = samples.map((text, i) => ({
    id: String(8000 + i), from: { id: String(9000 + i), username: 'reader' + i }, text,
    timestamp: new Date(f.date).toISOString(),
  }));
  f.api.comments = async () => ({ items: [...incoming, incoming[0]], after: null });
  f.api.confirmation = async () => null;
  f.api.send = async (recipient, message) => {
    f.api.calls.push({ recipient, message });
    return { message_id: 'msg-' + recipient.comment_id };
  };
  await f.start();
  for (let i = 0; i < 2; i++) await f.call('watch', { confirm: true, seconds: 2 });
  expect(f.api.calls.map(send => send.recipient.comment_id)).toEqual(['8000', '8001', '8002']);
});

it('keeps existing single-word activations exact and pins every alias edit', async () => {
  const f = setup();
  const old = await f.call('preview');
  expect(old.match_mode).toBe('exact_comment');
  const original = f.api.comments;
  f.api.comments = async (...args) => {
    const page = await original.call(f.api, ...args);
    page.items[0].text = 'Please print!';
    return page;
  };
  await f.start();
  await f.call('watch', { confirm: true, seconds: 2 });
  expect(f.api.calls).toHaveLength(0);
  f.graph.trigger.aliases = ['catalog'];
  await expect(f.call('watch', { confirm: true, seconds: 2 })).rejects.toThrow(/changed/);
  await f.call('stop', { confirm: true });
  await expect(f.call('start', { confirm: true, overlap_off: true, start: 'now', end: f.end, pin: old.pin })).rejects.toThrow(/pin/);
  expect((await f.call('preview')).pin).not.toBe(old.pin);
});

it('reads older comma-delimited alternatives and rejects wildcard lists or invalid aliases', async () => {
  const f = setup();
  f.graph.trigger.keyword = 'PRINT, catalog';
  expect(await f.call('preview')).toMatchObject({ keyword: 'PRINT, catalog', match_mode: 'whole_words' });
  f.graph.trigger.keyword = 'PRINT, *';
  await expect(f.call('preview')).rejects.toThrow(/wildcards/);
  f.graph.trigger.keyword = 'PRINT';
  f.graph.trigger.aliases = ['*'];
  await expect(f.call('preview')).rejects.toThrow(/wildcards/);
});

it('refuses shared aliases and skips a comment requesting two active offers even after one stops', async () => {
  const f = setup();
  const second = structuredClone(f.graph);
  f.graph.trigger.aliases = ['Catalog'];
  const original = f.api.draft;
  f.api.draft = async id => ({ ...await original.call(f.api), id, graph: id === f.flow ? f.graph : second });
  await f.start();
  const secondId = f.flow + 1;
  const startSecond = async () => {
    const preview = await f.call('preview', { flow: secondId });
    return f.call('start', { flow: secondId, start: 'now', end: f.end, pin: preview.pin, confirm: true, overlap_off: true });
  };
  second.trigger.keyword = 'CATALOG';
  await expect(startSecond()).rejects.toThrow(/alias/);
  second.trigger.keyword = 'FRAME';
  second.trigger.aliases = ['print'];
  await expect(startSecond()).rejects.toThrow(/alias/);
  second.trigger.aliases = ['FRAMES'];
  await startSecond();
  let id = '6810', text = 'Catalog and frames please';
  f.api.comments = async () => ({ items: [{
    id, from: { id: '7300', username: 'reader' }, text, timestamp: new Date(f.date).toISOString(),
  }], after: null });
  for (const flow of [secondId, f.flow]) await f.call('watch', { flow, confirm: true, seconds: 2 });
  await f.call('stop', { flow: secondId, confirm: true });
  await f.call('watch', { confirm: true, seconds: 2 });
  expect(f.api.calls).toHaveLength(0);
  id = '6811'; text = 'Catalog please';
  await f.call('watch', { confirm: true, seconds: 2 });
  expect(f.api.calls[0].recipient).toEqual({ comment_id: '6811' });
});

function finalWebsite(f) {
  const bubble = f.graph.nodes[2].data.bubbles[0];
  bubble.text = 'Your catalog is ready.';
  bubble.buttons = [{ id: 'catalog', title: 'View catalog', url: 'https://example.org/catalog?edition=2', direct: true }];
  return bubble;
}

it('previews and pins the direct website button and sends it once after a confirmed opening', async () => {
  const f = setup();
  const bubble = finalWebsite(f);
  const website = bubble.buttons[0];
  const preview = await f.call('preview');
  expect(preview).toMatchObject({
    delivery: bubble.text, delivery_node: 'b', destination: website.url,
    website_button: { id: website.id, title: website.title, url: website.url }, dispatch: false,
  });
  await f.start();
  await f.call('watch', { confirm: true, seconds: 3 });
  expect(f.api.calls).toHaveLength(1);
  expect(JSON.stringify(f.api.calls[0].message)).not.toContain('https://');
  await f.call('watch', { confirm: true, seconds: 4 });
  const final = f.api.calls[1];
  expect(final.recipient).toEqual({ id: '7300' });
  expect(final.message).toEqual({ attachment: { type: 'template', payload: {
    template_type: 'button', text: bubble.text, buttons: [{ type: 'web_url', title: website.title, url: website.url }],
  } } });
  const result = await f.call('watch', { confirm: true, seconds: 4 });
  expect(result.campaigns[0].attempts).toContainEqual({ stage: 'delivery', format: 'web_url', state: 'accepted', count: 1 });
  expect(f.api.calls).toHaveLength(2);
  website.url = 'https://example.org/changed';
  expect((await f.call('preview')).pin).not.toBe(preview.pin);
  await expect(f.call('watch', { confirm: true, seconds: 2 })).rejects.toThrow(/changed/);
});

it.each([new UnsupportedFormat('unsupported'), new Error('unknown')])('never resends a refused or uncertain final website button as visible text', async error => {
  const f = setup();
  finalWebsite(f);
  const send = f.api.send.bind(f.api);
  let attempts = 0;
  f.api.send = (target, msg) => {
    if (target.id) { attempts++; throw error; }
    return send(target, msg);
  };
  await f.start();
  await expect(f.call('watch', { confirm: true, seconds: 6 })).rejects.toThrow();
  await f.call('watch', { confirm: true, seconds: 5 });
  expect(attempts).toBe(1);
  expect(f.api.calls).toHaveLength(1);
});

it('rejects final website buttons with an unsafe destination, multiple choices, or a raw link in the body', async () => {
  for (const change of [
    b => { b.buttons[0].url = 'http://example.org/x'; },
    b => { b.buttons[0].url = 'https://user:password@example.org/x'; },
    b => { b.buttons.push({ ...b.buttons[0], id: 'second' }); },
    b => { b.text += ' https://example.org/other'; },
    b => { b.buttons[0].title = 'A title far too long for an Instagram button'; },
  ]) {
    const f = setup();
    change(finalWebsite(f));
    await expect(f.call('preview')).rejects.toThrow();
    expect(f.api.calls).toHaveLength(0);
  }
});

it.each(['ready', 'bad receipt', 'legacy'])('resolves an owner latest-video button after its confirmed tap (%s)', async outcome => {
  const f = setup();
  const bubble = finalWebsite(f);
  bubble.buttons[0].url = new URL('/youtube/latest', f.api.origin).href;
  if (outcome === 'legacy') delete bubble.buttons[0].direct;
  const expected = 'https://www.youtube.com/watch?v=abcdefghijk';
  let lookups = 0;
  f.api.host = async route => {
    expect(route).toBe('/admin/api/youtube_latest_video');
    lookups++;
    return { id:'abcdefghijk', url:outcome === 'ready' ? expected : 'https://example.org/old', channel_id:'UC'+'1'.repeat(22) };
  };
  await f.start();
  await f.call('watch', {confirm:true, seconds:3});
  expect(lookups).toBe(0);
  const watch = () => f.call('watch', {confirm:true, seconds:4});
  if (outcome !== 'bad receipt') {
    await watch();
    await watch();
    expect(f.api.calls).toHaveLength(2);
    expect(f.api.calls[1].message.attachment.payload.buttons).toEqual([{type:'web_url',title:'View catalog',url: outcome === 'legacy' ? bubble.buttons[0].url : expected}]);
  } else {
    await expect(watch()).rejects.toThrow(/could not be verified/);
    expect(f.api.calls).toHaveLength(1);
  }
  expect(lookups).toBe(outcome === 'legacy' ? 0 : 1);
});

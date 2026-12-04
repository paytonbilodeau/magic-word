import { it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInstagramInbound } from '../scripts/instagram-inbound.mjs';
import { openLedger } from '../scripts/instagram-ledger.mjs';
import { ProviderRefusal, UnsupportedFormat, sha } from '../scripts/instagram-transport.mjs';

const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});
const start = Date.parse('2026-01-01T12:00:00Z');
const date = (t) => new Date(t).toISOString();
function graph(id = 3, keyword = 'guide', url = 'https://example.com/guide') {
  return {
    id,
    enabled: false,
    deleted: false,
    validation: [],
    graph: {
      trigger: { source: 'dm', keyword, aliases: ['giude'], media_id: null, public_reply: null },
      nodes: [
        { kind: 'trigger', id: 'trigger' },
        {
          kind: 'message',
          id: 'm',
          data: {
            bubbles: [
              { text: 'Here is the guide.', buttons: [{ id: 'b', title: 'Open guide', url, direct: true }] },
            ],
            quick_replies: [],
          },
        },
      ],
      edges: [{ from: 'trigger', port: 'next', to: 'm' }],
    },
  };
}
function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'inbound-button-test-'));
  dirs.push(dir);
  let now = start;
  const opts = { dir, now: () => now };
  const local = {
    owner: 'sample',
    account: 'connection',
    origin: 'https://worker.example',
    row: graph(),
    messages: [
      {
        id: 'mid-example',
        from: { id: '123', username: 'viewer' },
        created_time: date(start),
        message: 'GIUDE please!',
      },
    ],
    sent: [],
    threads: [
      {
        id: 'thread',
        updated_time: date(start),
        participants: {
          data: [
            { id: '987', username: 'sample' },
            { id: '123', username: 'viewer' },
          ],
        },
      },
    ],
    draft: async (id) => (id === 3 ? local.row : local.other),
    proxy: async (path, q) => {
      if (path === 'me') return { id: '987', username: 'sample' };
      if (path === 'me/conversations') return { data: local.threads };
      if (path === 'thread/messages') return { data: local.messages.slice(0, 1) };
      throw Error('Unexpected request');
    },
    send: async (recipient, message) => {
      local.sent.push({ recipient, message });
      return { recipient_id: recipient.id, message_id: 'receipt' };
    },
    host: async (p) => {
      expect(p).toBe('/admin/api/youtube_latest_video');
      return {
        id: 'abcdefghijk',
        url: 'https://www.youtube.com/watch?v=abcdefghijk',
        channel_id: 'UC' + 'a'.repeat(22),
      };
    },
  };
  function run(action, args) {
    return runInstagramInbound(action, args, {
      transport: local,
      runnerDir: dir,
      clock: () => now,
      wait: async (ms) => {
        now += ms;
      },
    });
  }
  const preview = (flows) => run('dm_preview', { flows });
  const watch = (pin, extra = {}) =>
    run('dm_watch', {
      pin,
      flows: [3],
      confirm: true,
      overlap_off: true,
      seconds: 1,
      max_sends: 1,
      recipient: { id: '123', username: 'viewer' },
      since: date(start - 1000),
      ...extra,
    });
  return { local, preview, watch, opts };
}
it('sends a verified attached direct website button once across process restarts and omits the URL from display text', async () => {
  const { local, preview, watch } = rig();
  const { pin } = await preview([3]);
  expect(local.sent).toEqual([]);
  expect(await watch(pin)).toMatchObject({ accepted: 1, attempts: 1 });
  expect(await watch(pin)).toMatchObject({ accepted: 0, attempts: 0 });
  expect(local.sent).toEqual([
    {
      recipient: { id: '123' },
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: 'Here is the guide.',
            buttons: [{ type: 'web_url', title: 'Open guide', url: 'https://example.com/guide' }],
          },
        },
      },
    },
  ]);
});
it('uses a canonical current YouTube watch URL when the reviewed button selects this host’s latest video', async () => {
  const { local, preview, watch } = rig();
  local.row = graph(3, 'guide', local.origin + '/youtube/latest');
  await watch((await preview([3])).pin);
  expect(local.sent[0].message.attachment.payload.buttons[0].url).toBe(
    'https://www.youtube.com/watch?v=abcdefghijk',
  );
});
it('requires every graph, owner, keyword and button to match the reviewed pin and refuses two offers on one fresh message', async () => {
  const { local, preview, watch } = rig();
  local.other = graph(4, 'video', 'https://example.com/video');
  local.other.graph.trigger.aliases = [];
  const { pin } = await preview([3, 4]);
  local.messages[0].message = 'Guide and video please';
  expect(await watch(pin, { flows: [3, 4] })).toMatchObject({ accepted: 0, ambiguous: 1 });
  local.row.graph.nodes[1].data.bubbles[0].buttons[0].url += 'changed';
  await expect(watch(pin, { flows: [3, 4] })).rejects.toThrow('exact preview');
  expect(local.sent).toEqual([]);
});
it.each([
  'later outbound',
  'wrong actor',
  'outside window',
  'subword',
  'other recipient',
  'third participant',
  'stale named start',
])('suppresses %s', async (reason) => {
  const { local, preview, watch } = rig();
  const { pin } = await preview([3]);
  const extra = {};
  if (reason === 'later outbound')
    local.messages.unshift({
      id: 'mine',
      from: { id: '987' },
      created_time: date(start),
      message: 'Already handled',
    });
  if (reason === 'wrong actor') local.messages[0].from.id = '999';
  if (reason === 'outside window') local.messages[0].created_time = date(start - 90000000);
  if (reason === 'subword') local.messages[0].message = 'Misguided';
  if (reason === 'other recipient') extra.recipient = { id: '999', username: 'another' };
  if (reason === 'third participant')
    local.threads[0].participants.data.push({ id: '999', username: 'third' });
  if (reason === 'stale named start') {
    extra.since = date(start - 90000000);
    await expect(watch(pin, extra)).rejects.toThrow('24-hour');
  } else expect(await watch(pin, extra)).toMatchObject({ attempts: 0 });
  expect(local.sent).toEqual([]);
});
it('rechecks that no later owner reply arrived and the graph was not changed before sending', async () => {
  const { local, preview, watch } = rig();
  const { pin } = await preview([3]);
  const base = local.proxy;
  let reads = 0;
  local.proxy = (p, q) =>
    p === 'thread/messages' && ++reads === 2
      ? { data: [{ id: 'owner2', from: { id: '987' }, message: 'handled' }] }
      : base(p, q);
  expect(await watch(pin)).toMatchObject({ attempts: 0 });
  expect(local.sent).toEqual([]);
});
it.each([new Error('timeout'), new UnsupportedFormat('format'), new ProviderRefusal('access')])(
  'never sends a second format or repeats an ambiguous/rejected attempt',
  async (e) => {
    const { local, preview, watch } = rig();
    const { pin } = await preview([3]);
    local.send = async (...args) => {
      local.sent.push(args);
      throw e;
    };
    await watch(pin);
    await watch(pin);
    expect(local.sent).toHaveLength(1);
  },
);
it('excludes pending comment button replies in the shared ledger', async () => {
  const { local, preview, watch, opts } = rig();
  const { pin } = await preview([3]);
  const db = openLedger(opts.dir);
  const scope = sha(JSON.stringify(['magic-word:instagram', local.origin, local.account, local.owner]));
  db.prepare(
    "INSERT INTO event(scope,comment,campaign,reel,flow,actor,handle,recipient,comment_at,state,attempt_at) VALUES(?,'c',1,'r',1,'a','viewer','123',?,'waiting',?)",
  ).run(scope, start, start);
  db.close();
  expect(await watch(pin)).toMatchObject({ attempts: 0 });
  expect(local.sent).toEqual([]);
});
it('requires supported website-button drafts and rejects visible URLs and native mode', async () => {
  const { local, preview } = rig();
  local.row.graph.nodes[1].data.bubbles[0].text = 'Read https://example.com';
  await expect(preview([3])).rejects.toThrow('literal DM text');
  local.row = graph();
  local.row.enabled = true;
  await expect(preview([3])).rejects.toThrow('disabled');
  local.row = graph();
  delete local.row.graph.nodes[1].data.bubbles[0].buttons[0].direct;
  await expect(preview([3])).rejects.toThrow('direct HTTPS');
});
it('honors provider conversation ownership, ambiguous confirmations and duplicate keywords across offers', async () => {
  const { local, preview, watch } = rig();
  local.threads[0].is_owner = false;
  const { pin } = await preview([3]);
  expect(await watch(pin)).toMatchObject({ attempts: 0 });
  local.threads[0].is_owner = true;
  local.send = async (r, m) => {
    local.sent.push([r, m]);
    return { recipient_id: '456', message_id: 'other' };
  };
  expect(await watch(pin)).toMatchObject({ attempts: 1, unknown: 1, accepted: 0 });
  expect(await watch(pin)).toMatchObject({ attempts: 0 });
  local.other = graph(4, 'different');
  await expect(preview([3, 4])).rejects.toThrow('share a trigger');
});
it('rechecks all selected draft versions after an inbound arrives', async () => {
  const { local, preview, watch } = rig();
  const { pin } = await preview([3]);
  let checks = 0;
  local.draft = async () => {
    const row = structuredClone(local.row);
    if (++checks > 1) row.graph.nodes[1].data.bubbles[0].text = 'Edited';
    return row;
  };
  await expect(watch(pin)).rejects.toThrow('draft changed');
  expect(local.sent).toHaveLength(0);
});
it('allows one foreground watcher per owner across independent clients', async () => {
  const { local, preview, watch } = rig();
  const { pin } = await preview([3]);
  const base = local.proxy;
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  local.proxy = async (path, q) => {
    if (path === 'me/conversations') {
      started.resolve();
      await release.promise;
    }
    return base(path, q);
  };
  const active = watch(pin);
  await started.promise;
  try {
    await expect(watch(pin)).rejects.toThrow('already active');
  } finally {
    release.resolve();
  }
  expect(await active).toMatchObject({ attempts: 1, accepted: 1 });
  expect(local.sent).toHaveLength(1);
});

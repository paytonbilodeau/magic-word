import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/setter';
import { makeD1 } from './d1shim';

const ctx = { waitUntil() {} } as unknown as ExecutionContext;
const source = (owner: string) => 'https://www.youtube.com/channel/' + owner + '/videos';
const latest = 'abcdefghijk';
const older = 'lmnopqrstuv';
const published = '2020-12-03T14:00:00Z';
let env: Env;
let channelNo = 0;

beforeEach(() => {
  // The Worker caches a public result per configured owner.
  env = {
    DB: makeD1(),
    ADMIN_PASSWORD: 'test',
    YOUTUBE_CHANNEL_ID: 'UC' + String(++channelNo).padStart(22, '0'),
  } as Env;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function item(id: string) {
  return {
    richItemRenderer: {
      content: {
        lockupViewModel: {
          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          contentId: id,
          metadata: { lockupMetadataViewModel: { title: { content: 'Example ' + id } } },
          rendererContext: {
            commandContext: {
              onTap: {
                innertubeCommand: {
                  watchEndpoint: { videoId: id },
                  commandMetadata: { webCommandMetadata: { url: '/watch?v=' + id } },
                },
              },
            },
          },
        },
      },
    },
  };
}

function page(
  vids = [item(latest), item(older)],
  channel = env.YOUTUBE_CHANNEL_ID,
  selected = 'Latest',
  tab = 'videos',
) {
  return {
    metadata: { channelMetadataRenderer: { externalId: channel } },
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              selected: true,
              endpoint: { commandMetadata: { webCommandMetadata: { url: '/@example/' + tab } } },
              content: {
                richGridRenderer: {
                  header: {
                    chipBarViewModel: { chips: [{ chipViewModel: { selected: true, text: selected } }] },
                  },
                  contents: vids,
                },
              },
            },
          },
        ],
      },
    },
  };
}
function player(id = latest) {
  return {
    videoDetails: { videoId: id, channelId: env.YOUTUBE_CHANNEL_ID, isPrivate: false, isLiveContent: false },
    playabilityStatus: { status: 'OK', reason: '' },
    microformat: { playerMicroformatRenderer: { isUnlisted: false, publishDate: published } },
  };
}
function html(variable: string, value: object) {
  return new Response('<html><script>var ' + variable + ' = ' + JSON.stringify(value) + ';</script></html>');
}
function upstream(channelPage: object, firstPlayer: object = player()) {
  const get = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe('https://www.youtube.com');
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
    expect(init.redirect).toBe('manual');
    if (url.pathname === '/watch')
      return html(
        'ytInitialPlayerResponse',
        url.searchParams.get('v') === latest ? firstPlayer : player(older),
      );
    expect(url.pathname).toBe('/channel/' + env.YOUTUBE_CHANNEL_ID + '/videos');
    return html('ytInitialData', channelPage);
  });
  vi.stubGlobal('fetch', get);
  return get;
}
const api = () =>
  worker.fetch(
    new Request('https://console.example/admin/api/youtube_latest_video', {
      headers: { Authorization: 'Basic ' + btoa('owner:test') },
    }),
    env,
    ctx,
  );
const redirect = (method = 'GET') =>
  worker.fetch(
    new Request('https://console.example/youtube/latest?channel=other&url=https://outside.example', {
      method,
    }),
    env,
    ctx,
  );

it('reads the newest verified regular video over the real admin route and caches the same public redirect', async () => {
  const provider = upstream(page());
  const result = await api();
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({
    id: latest,
    channel_id: env.YOUTUBE_CHANNEL_ID,
    title: 'Example ' + latest,
    published,
    url: 'https://www.youtube.com/watch?v=' + latest,
    source_url: source(env.YOUTUBE_CHANNEL_ID!),
  });
  const link = await redirect('HEAD');
  expect(link.status).toBe(302);
  expect(link.headers.get('Location')).toBe('https://www.youtube.com/watch?v=' + latest);
  expect(provider).toHaveBeenCalledTimes(2);
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 125000);
  await redirect();
  expect(provider).toHaveBeenCalledTimes(4);
});

it('verifies a channel with just one video and no sort control', async () => {
  const listing = page([item(latest)]);
  Reflect.deleteProperty(
    listing.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer,
    'header',
  );
  upstream(listing);
  expect(await (await api()).json()).toMatchObject({ id: latest });
});

it('returns a temporary failure when YouTube redirects a signed-out reader', async () => {
  const provider = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 302, headers: { Location: 'https://outside.example' } }));
  vi.stubGlobal('fetch', provider);
  expect((await api()).status).toBe(502);
  expect((await redirect()).headers.get('Location')).toBeNull();
  expect((await redirect()).status).toBe(503);
  expect(provider).toHaveBeenCalledTimes(2);
});

it.each(['live', 'upcoming', 'private', 'unlisted', 'members'])(
  'skips a confirmed %s video',
  async (kind) => {
    const first = player();
    if (kind === 'live') first.videoDetails.isLiveContent = true;
    if (kind === 'upcoming')
      Object.assign(first.playabilityStatus, { status: 'LIVE_STREAM_OFFLINE', liveStreamability: {} });
    if (kind === 'private') first.videoDetails.isPrivate = true;
    if (kind === 'unlisted') first.microformat.playerMicroformatRenderer.isUnlisted = true;
    if (kind === 'members')
      Object.assign(first.playabilityStatus, {
        status: 'UNPLAYABLE',
        reason: 'Join to watch this members-only video.',
      });
    upstream(page(), first);
    expect(await (await api()).json()).toMatchObject({ id: older });
  },
);

it.each([
  'channel owner',
  'watch owner',
  'watch id',
  'sort',
  'Shorts tab',
  'live tab',
  'layout',
  'bot check',
  'missing privacy',
])('fails closed on %s', async (mode) => {
  const tab = mode === 'Shorts tab' ? 'shorts' : mode === 'live tab' ? 'streams' : 'videos';
  const owner = mode === 'channel owner' ? 'another channel' : env.YOUTUBE_CHANNEL_ID;
  const first = player();
  if (mode === 'watch owner') first.videoDetails.channelId = 'another channel';
  if (mode === 'watch id') first.videoDetails.videoId = older;
  if (mode === 'bot check')
    Object.assign(first.playabilityStatus, { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm.' });
  if (mode === 'missing privacy') Reflect.deleteProperty(first.videoDetails, 'isPrivate');
  const grid = page(undefined, owner, mode === 'sort' ? 'Popular' : 'Latest', tab);
  if (mode === 'layout')
    grid.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents[0] =
      {} as ReturnType<typeof item>;
  upstream(grid, first);
  expect((await api()).status).toBe(502);
  expect((await redirect()).headers.get('Location')).toBeNull();
  expect((await redirect()).status).toBe(503);
});

it('requires a configured channel and only permits reads on the public redirect', async () => {
  const provider = upstream(page());
  env.YOUTUBE_CHANNEL_ID = 'https://outside.example';
  expect((await redirect()).status).toBe(409);
  expect((await redirect('POST')).status).toBe(405);
  expect(provider).not.toHaveBeenCalled();
});

type Entry = { id: string; format: string; date: string };
const upload = (id = latest, format = 'watch', date = published): Entry => ({ id, format, date });
function xml(rows: Entry[]): Response {
  const channel = env.YOUTUBE_CHANNEL_ID!;
  return new Response(
    '<feed><yt:channelId>' +
      channel.slice(2) +
      '</yt:channelId>' +
      rows
        .map(
          (row) =>
            '<entry><yt:channelId>' +
            channel +
            '</yt:channelId><yt:videoId>' +
            row.id +
            '</yt:videoId><title>Example ' +
            row.id +
            '</title><published>' +
            row.date +
            '</published><link rel="alternate" href="https://www.youtube.com/' +
            (row.format === 'watch' ? 'watch?v=' : row.format + '/') +
            row.id +
            '"/></entry>',
        )
        .join('') +
      '</feed>',
  );
}
function edge(rows: Entry[], state = { listing: false, player: 'blocked' }) {
  return vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input);
      expect(url.host).toBe('www.youtube.com');
      expect(new Headers(init.headers).has('Authorization')).toBe(false);
      if (url.pathname === '/feeds/videos.xml') return xml(rows);
      if (url.pathname.endsWith('/videos'))
        return state.listing ? html('ytInitialData', page()) : new Response('Unavailable', { status: 403 });
      if (url.pathname === '/watch') {
        if (state.player === 'ok')
          return html('ytInitialPlayerResponse', player(url.searchParams.get('v') || latest));
        if (state.player === 'members')
          return html('ytInitialPlayerResponse', {
            playabilityStatus: { status: 'UNPLAYABLE', reason: 'Members-only content.' },
          });
        return html('ytInitialPlayerResponse', {
          playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot.' },
        });
      }
      throw Error('Unexpected upstream');
    }),
  );
}
const verify = (body?: object, auth = true) =>
  worker.fetch(
    new Request('https://console.example/admin/api/youtube_verification', {
      method: body ? 'POST' : 'GET',
      headers: auth
        ? { Authorization: 'Basic ' + btoa('owner:test'), 'Content-Type': 'application/json' }
        : {},
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    ctx,
  );
async function attestation() {
  const context = await (await verify()).json<Record<string, unknown>>();
  return { ...context, id: latest, published };
}

it('uses the official feed format and public watch player when the channel page is unavailable', async () => {
  edge([upload('bcdefghijkl', 'shorts', '2021-01-01T00:00:00Z'), upload()], { listing: false, player: 'ok' });
  expect(await (await api()).json()).toMatchObject({
    id: latest,
    verification: 'public_feed_and_player',
    edge_stage: 'channel HTTP 403',
  });
});

it('lets a trusted operator refresh once and follows the verified ID across new Shorts and edge challenges', async () => {
  const rows = [upload()];
  edge(rows);
  const submission = await attestation();
  expect((await verify(submission, false)).status).toBe(401);
  expect((await verify(submission)).status).toBe(200);
  rows.unshift(upload('bcdefghijkl', 'shorts', '2022-01-01T00:00:00Z'));
  expect(await (await api()).json()).toMatchObject({
    id: latest,
    verification: 'owner_verified_feed',
    edge_stage: 'signed-out player challenge',
  });
  expect((await redirect()).headers.get('Location')).toBe('https://www.youtube.com/watch?v=' + latest);
});

it.each(['new regular', 'unknown format', 'removed', 'expired', 'members'])(
  'retires the owner receipt with %s evidence',
  async (mode) => {
    const rows = [upload()];
    const state = { listing: false, player: 'blocked' };
    edge(rows, state);
    expect((await verify(await attestation())).status).toBe(200);
    if (mode === 'new regular') rows.unshift(upload(older, 'watch', '2022-01-01T00:00:00Z'));
    if (mode === 'unknown format') rows.unshift(upload(older, 'future-format', '2022-01-01T00:00:00Z'));
    if (mode === 'removed') rows.splice(0, 1, upload(older));
    if (mode === 'members') state.player = 'members';
    if (mode === 'expired') {
      vi.useFakeTimers();
      vi.setSystemTime(Date.now() + 8 * 86400000);
    }
    expect((await api()).status).toBe(502);
    expect((await redirect()).headers.get('Location')).toBeNull();
  expect((await redirect()).status).toBe(503);
  },
);

it.each(['another owner', 'other video', 'stale', 'future', 'wrong date', 'feed race'])(
  'rejects %s at refresh',
  async (mode) => {
    const rows = [upload()];
    edge(rows);
    const data = await attestation();
    if (mode === 'another owner') Object.assign(data, { channel_id: 'UC' + 'A'.repeat(22) });
    if (mode === 'other video') data.id = older;
    if (mode === 'wrong date') data.published = '2019-01-01T00:00:00Z';
    if (mode === 'stale') Object.assign(data, { checked_at: Date.now() - 121_000 });
    if (mode === 'future') Object.assign(data, { checked_at: Date.now() + 121_000 });
    if (mode === 'feed race') rows.unshift(upload(older, 'watch', '2022-01-01T00:00:00Z'));
    expect((await verify(data)).status).toBe(409);
    expect((await api()).status).toBe(502);
  },
);

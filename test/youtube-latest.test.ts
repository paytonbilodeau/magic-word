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

it('falls back to the configured channel when YouTube redirects a signed-out reader', async () => {
  const provider = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 302, headers: { Location: 'https://outside.example' } }));
  vi.stubGlobal('fetch', provider);
  expect((await api()).status).toBe(502);
  expect((await redirect()).headers.get('Location')).toBe(source(env.YOUTUBE_CHANNEL_ID!));
  expect(provider).toHaveBeenCalledTimes(1);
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
  expect((await redirect()).headers.get('Location')).toBe(source(env.YOUTUBE_CHANNEL_ID!));
});

it('requires a configured channel and only permits reads on the public redirect', async () => {
  const provider = upstream(page());
  env.YOUTUBE_CHANNEL_ID = 'https://outside.example';
  expect((await redirect()).status).toBe(409);
  expect((await redirect('POST')).status).toBe(405);
  expect(provider).not.toHaveBeenCalled();
});

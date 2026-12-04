import type { Env } from './setter';

const validChannel = /^UC[A-Za-z0-9_-]{22}$/;
const validVideo = /^[A-Za-z0-9_-]{11}$/;
const videosPage = (channel: string) => 'https://www.youtube.com/channel/' + channel + '/videos';
const watchPage = (id: string) => 'https://www.youtube.com/watch?v=' + id;

type Lockup = {
  contentType?: string;
  contentId?: string;
  metadata?: { lockupMetadataViewModel?: { title?: { content?: string } } };
  rendererContext?: {
    commandContext?: {
      onTap?: {
        innertubeCommand?: {
          watchEndpoint?: { videoId?: string };
          commandMetadata?: { webCommandMetadata?: { url?: string } };
        };
      };
    };
  };
};
type Item = {
  richItemRenderer?: { content?: { lockupViewModel?: Lockup } };
};
type Grid = {
  header?: { chipBarViewModel?: { chips?: { chipViewModel?: { selected?: boolean; text?: string } }[] } };
  contents?: Item[];
};
type Tab = {
  selected?: boolean;
  endpoint?: { commandMetadata?: { webCommandMetadata?: { url?: string } } };
  content?: { richGridRenderer?: Grid };
};
type ChannelPage = {
  metadata?: { channelMetadataRenderer?: { externalId?: string } };
  contents?: { twoColumnBrowseResultsRenderer?: { tabs?: { tabRenderer?: Tab }[] } };
};
type Player = {
  playabilityStatus?: { status?: string; reason?: string; liveStreamability?: unknown };
  videoDetails?: { videoId?: string; channelId?: string; isPrivate?: boolean; isLiveContent?: boolean };
  microformat?: {
    playerMicroformatRenderer?: {
      isUnlisted?: boolean;
      publishDate?: string;
      liveBroadcastDetails?: unknown;
    };
  };
};
type Video = {
  channel_id: string;
  id: string;
  title: string;
  url: string;
  source_url: string;
  published: string;
};

const cannotVerify = () =>
  Error('YouTube did not identify the newest public regular video on the configured channel.');

async function publicPage<T>(
  url: string,
  variable: 'ytInitialData' | 'ytInitialPlayerResponse',
  signal: AbortSignal,
): Promise<T> {
  const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'hl=en', {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MagicWord/1.0)', 'Accept-Language': 'en-US,en;q=0.9' },
    redirect: 'manual',
    signal,
  });
  if (!res.ok) throw cannotVerify();
  const html = await res.text();
  const match = new RegExp('\\bvar\\s+' + variable + '\\s*=\\s*').exec(html);
  if (!match) throw cannotVerify();
  const start = match.index + match[0].length;
  const end = html.indexOf('</script>', start);
  if (end < 0) throw cannotVerify();
  return JSON.parse(html.slice(start, end).trim().replace(/;$/, '')) as T;
}

async function newest(channel: string): Promise<Video> {
  const signal = AbortSignal.timeout(10_000);
  const source = videosPage(channel);
  const data = await publicPage<ChannelPage>(source, 'ytInitialData', signal);
  const tab = data.contents?.twoColumnBrowseResultsRenderer?.tabs?.find(
    (entry) => entry.tabRenderer?.selected === true,
  )?.tabRenderer;
  const grid = tab?.content?.richGridRenderer;
  const isLatest = grid?.header?.chipBarViewModel?.chips?.some(
    (entry) => entry.chipViewModel?.selected && entry.chipViewModel.text === 'Latest',
  );
  if (
    data.metadata?.channelMetadataRenderer?.externalId !== channel ||
    !tab?.endpoint?.commandMetadata?.webCommandMetadata?.url?.endsWith('/videos') ||
    !Array.isArray(grid?.contents) ||
    (!isLatest && grid.contents.length !== 1)
  )
    throw cannotVerify();

  // Skip only entries the player positively identifies as ineligible. A new layout or
  // an access challenge cannot justify substituting an older upload.
  for (const row of grid.contents.slice(0, 3)) {
    const card = row.richItemRenderer?.content?.lockupViewModel;
    const id = card?.contentId ?? '';
    const title = card?.metadata?.lockupMetadataViewModel?.title?.content;
    const target = card?.rendererContext?.commandContext?.onTap?.innertubeCommand;
    if (
      card?.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' ||
      !validVideo.test(id) ||
      !title ||
      target?.watchEndpoint?.videoId !== id ||
      target.commandMetadata?.webCommandMetadata?.url !== '/watch?v=' + id
    )
      throw cannotVerify();
    const url = watchPage(id);
    const player = await publicPage<Player>(url, 'ytInitialPlayerResponse', signal);
    const details = player.videoDetails;
    const metadata = player.microformat?.playerMicroformatRenderer;
    if (details && (details.videoId !== id || details.channelId !== channel)) throw cannotVerify();
    const status = player.playabilityStatus;
    if (
      details?.isLiveContent ||
      metadata?.liveBroadcastDetails ||
      status?.liveStreamability ||
      details?.isPrivate ||
      metadata?.isUnlisted
    )
      continue;
    // Anonymously restricted videos often omit videoDetails entirely.
    if (status?.status !== 'OK' && /private video|members.only|channel.s members/i.test(status?.reason ?? ''))
      continue;
    if (
      status?.status !== 'OK' ||
      details?.isLiveContent !== false ||
      details.isPrivate !== false ||
      metadata?.isUnlisted !== false ||
      !metadata.publishDate ||
      !Number.isFinite(Date.parse(metadata.publishDate)) ||
      Date.parse(metadata.publishDate) > Date.now()
    )
      throw cannotVerify();
    return { channel_id: channel, id, title, url, source_url: source, published: metadata.publishDate };
  }
  throw cannotVerify();
}

// Each isolate reuses only a public lookup result, never a request, credential or in-flight response.
let cached: { channel: string; expires: number; video: Video | null } | undefined;

export async function youtubeLatest(
  env: Pick<Env, 'YOUTUBE_CHANNEL_ID'>,
  redirect = false,
): Promise<Response> {
  const channel = env.YOUTUBE_CHANNEL_ID || '';
  if (!validChannel.test(channel))
    return Response.json(
      { error: 'Set YOUTUBE_CHANNEL_ID to the owner’s public channel ID.' },
      { status: 409 },
    );
  if (cached?.channel !== channel || cached.expires <= Date.now()) {
    const video = await newest(channel).catch(() => null);
    cached = { channel, video, expires: Date.now() + (video ? 120_000 : 15_000) };
  }
  if (redirect) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: cached.video?.url ?? videosPage(channel),
        'Cache-Control': 'public, max-age=' + Math.max(0, Math.floor((cached.expires - Date.now()) / 1000)),
      },
    });
  }
  if (!cached.video)
    return Response.json({ error: cannotVerify().message, source_url: videosPage(channel) }, { status: 502 });
  return Response.json(cached.video);
}

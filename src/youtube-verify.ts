export const validChannel = /^UC[A-Za-z0-9_-]{22}$/;
export const validVideo = /^[A-Za-z0-9_-]{11}$/;
export const videosPage = (channel: string) => 'https://www.youtube.com/channel/' + channel + '/videos';
export const watchPage = (id: string) => 'https://www.youtube.com/watch?v=' + id;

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
export type Video = {
  channel_id: string;
  id: string;
  title: string;
  url: string;
  source_url: string;
  published: string;
};

export class YouTubeVerificationError extends Error {
  stage: string;
  candidate?: string;
  canUseReceipt: boolean;
  constructor(stage: string, canUseReceipt = false, candidate?: string) {
    super('YouTube verification failed at ' + stage + '.');
    this.stage = stage;
    this.canUseReceipt = canUseReceipt;
    this.candidate = candidate;
  }
}

async function publicPage<T>(
  url: string,
  variable: 'ytInitialData' | 'ytInitialPlayerResponse',
  signal: AbortSignal,
  candidate?: string,
): Promise<T> {
  const stage = candidate ? 'watch' : 'channel';
  const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'hl=en', {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MagicWord/1.0)', 'Accept-Language': 'en-US,en;q=0.9' },
    redirect: 'manual',
    signal,
  }).catch(() => {
    throw new YouTubeVerificationError(stage + ' request', true, candidate);
  });
  if (!res.ok)
    throw new YouTubeVerificationError(
      stage + ' HTTP ' + res.status,
      res.status !== 404 && res.status !== 410,
      candidate,
    );
  const html = await res.text().catch(() => {
    throw new YouTubeVerificationError(stage + ' response', true, candidate);
  });
  const match = new RegExp('\\bvar\\s+' + variable + '\\s*=\\s*').exec(html);
  if (!match) throw new YouTubeVerificationError(stage + ' page data', true, candidate);
  const start = match.index + match[0].length;
  const end = html.indexOf('</script>', start);
  if (end < 0) throw new YouTubeVerificationError(stage + ' page layout');
  return JSON.parse(html.slice(start, end).trim().replace(/;$/, '')) as T;
}

export async function newest(channel: string): Promise<Video> {
  if (!validChannel.test(channel)) throw new YouTubeVerificationError('configured channel');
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
  const reportedOwner = data.metadata?.channelMetadataRenderer?.externalId;
  if (!reportedOwner) throw new YouTubeVerificationError('missing channel metadata', true);
  if (reportedOwner !== channel) throw new YouTubeVerificationError('channel identity');
  if (
    !tab?.endpoint?.commandMetadata?.webCommandMetadata?.url?.endsWith('/videos') ||
    !Array.isArray(grid?.contents) ||
    (!isLatest && grid.contents.length !== 1)
  )
    throw new YouTubeVerificationError('Videos tab or latest sort', true);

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
      throw new YouTubeVerificationError('video card', true);
    const video = await verifyWatch(channel, id, title, signal);
    if (video) return video;
  }
  throw new YouTubeVerificationError('eligible video');
}

// The public RSS feed can also identify non-Short uploads, without the channel page.
export async function verifyWatch(
  channel: string,
  id: string,
  title: string,
  signal: AbortSignal,
): Promise<Video | null> {
  if (!validChannel.test(channel) || !validVideo.test(id))
    throw new YouTubeVerificationError('watch identity');
  const url = watchPage(id);
  const player = await publicPage<Player>(url, 'ytInitialPlayerResponse', signal, id);
  const details = player.videoDetails;
  const metadata = player.microformat?.playerMicroformatRenderer;
  if (details && (details.videoId !== id || details.channelId !== channel))
    throw new YouTubeVerificationError('watch identity');
  const status = player.playabilityStatus;
  if (
    details?.isLiveContent ||
    metadata?.liveBroadcastDetails ||
    status?.liveStreamability ||
    details?.isPrivate ||
    metadata?.isUnlisted
  )
    return null;
  // Anonymously restricted videos often omit videoDetails entirely.
  if (status?.status !== 'OK' && /private video|members.only|channel.s members/i.test(status?.reason ?? ''))
    return null;
  if (status?.status === 'LOGIN_REQUIRED' && /bot|automated/i.test(status.reason ?? ''))
    throw new YouTubeVerificationError('signed-out player challenge', true, id);
  if (
    status?.status !== 'OK' ||
    details?.isLiveContent !== false ||
    details.isPrivate !== false ||
    metadata?.isUnlisted !== false ||
    !metadata.publishDate ||
    !Number.isFinite(Date.parse(metadata.publishDate)) ||
    Date.parse(metadata.publishDate) > Date.now()
  )
    throw new YouTubeVerificationError('public playback');
  return {
    channel_id: channel,
    id,
    title,
    url,
    source_url: videosPage(channel),
    published: metadata.publishDate,
  };
}

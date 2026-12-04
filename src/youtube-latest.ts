import { getSetting } from './db';
import type { Env } from './setter';
import { channelFeed } from './youtube';
import {
  newest,
  verifyWatch,
  validChannel,
  validVideo,
  videosPage,
  watchPage,
  YouTubeVerificationError,
  type Video,
} from './youtube-verify';

type Host = Pick<Env, 'YOUTUBE_CHANNEL_ID' | 'DB'>;
type Upload = Awaited<ReturnType<typeof channelFeed>>[number];
type Receipt = { channel: string; id: string; published: string; checked: number; ahead: string[] };
const receiptKey = 'youtube_latest_verified';
const receiptTtl = 7 * 24 * 60 * 60 * 1000;
const missing = () =>
  Response.json({ error: 'Set YOUTUBE_CHANNEL_ID to the owner’s public channel ID.' }, { status: 409 });

// YouTube's Atom feed supplies alternate links to /shorts/ID and /watch?v=ID.
// Treat unknown formats as possible regular uploads until an owner can recheck.
async function uploads(channel: string): Promise<Upload[]> {
  const all = await channelFeed(channel);
  if (
    !all.length ||
    all.some(
      (row) =>
        !validVideo.test(row.id) || row.channel !== channel || !Number.isFinite(Date.parse(row.published)),
    )
  )
    throw Error('The owner upload feed is unavailable.');
  return all
    .filter((row) => row.format !== 'short')
    .sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
}
const frontier = (rows: Upload[]) => rows.map((row) => row.id + ':' + Date.parse(row.published)).join(',');
const changed = () =>
  Response.json(
    {
      error: 'The upload feed changed or does not corroborate this video. Run the local verification again.',
    },
    { status: 409 },
  );

export async function youtubeVerification(env: Host, req: Request): Promise<Response> {
  const channel = env.YOUTUBE_CHANNEL_ID || '';
  if (!validChannel.test(channel)) return missing();
  if (req.method !== 'GET' && req.method !== 'POST')
    return new Response('GET or POST required', { status: 405 });
  const rows = await uploads(channel).catch(() => null);
  if (!rows)
    return Response.json({ error: 'YouTube’s public channel feed is unavailable.' }, { status: 502 });
  if (req.method === 'GET')
    return Response.json(
      { channel_id: channel, frontier: frontier(rows), checked_at: Date.now() },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  const data = await req
    .json<
      Partial<{ channel_id: string; id: string; published: string; checked_at: number; frontier: string }>
    >()
    .catch(() => null);
  const stamp = data?.checked_at;
  if (
    data?.channel_id !== channel ||
    !data.id ||
    !validVideo.test(data.id) ||
    typeof stamp !== 'number' ||
    !Number.isSafeInteger(stamp) ||
    stamp > Date.now() ||
    stamp < Date.now() - 120_000
  )
    return changed();
  const index = rows.findIndex(
    (row) =>
      row.id === data.id &&
      row.format === 'watch' &&
      Date.parse(row.published) <= Date.now() &&
      Date.parse(row.published) === Date.parse(data.published || ''),
  );
  if (index < 0 || data.frontier !== frontier(rows)) return changed();
  const receipt: Receipt = {
    channel,
    id: data.id,
    published: rows[index].published,
    checked: stamp,
    ahead: rows.slice(0, index).map((row) => row.id),
  };
  // Multiple operators can refresh at once. A slower result cannot replace a newer verification.
  const write = await env.DB.prepare(
    `INSERT INTO settings(key,value) VALUES(?1,?2)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
    WHERE json_extract(settings.value,'$.checked') <= json_extract(excluded.value,'$.checked')`,
  )
    .bind(receiptKey, JSON.stringify(receipt))
    .run();
  if (!write.meta.changes) return changed();
  cached = undefined;
  return Response.json({
    id: receipt.id,
    url: watchPage(receipt.id),
    checked_at: receipt.checked,
    expires_at: receipt.checked + receiptTtl,
  });
}

async function fromReceipt(
  env: Host,
  channel: string,
  failure: unknown,
  feed?: Upload[],
): Promise<{ video: Video; expires: number } | null> {
  if (!(failure instanceof YouTubeVerificationError) || !failure.canUseReceipt) return null;
  const saved = await getSetting(env.DB, receiptKey);
  if (!saved) return null;
  const receipt: Receipt = JSON.parse(saved);
  const expires = receipt.checked + receiptTtl;
  if (
    receipt.channel !== channel ||
    !validVideo.test(receipt.id) ||
    !Number.isSafeInteger(receipt.checked) ||
    receipt.checked > Date.now() ||
    expires <= Date.now() ||
    !Array.isArray(receipt.ahead) ||
    (failure.candidate && failure.candidate !== receipt.id)
  )
    return null;
  const rows = feed ?? (await uploads(channel));
  const index = rows.findIndex(
    (row) => row.id === receipt.id && row.format === 'watch' && row.published === receipt.published,
  );
  if (index < 0 || rows.slice(0, index).some((row) => !receipt.ahead.includes(row.id))) return null;
  const row = rows[index];
  return {
    video: {
      channel_id: channel,
      id: row.id,
      title: row.title,
      published: row.published,
      source_url: videosPage(channel),
      url: watchPage(row.id),
    },
    expires,
  };
}

type Cached = { channel: string; video: Video | null; expires: number; stage?: string; via?: string };
let cached: Cached | undefined;
async function resolve(env: Host, channel: string): Promise<Cached> {
  try {
    return { channel, video: await newest(channel), expires: Date.now() + 120_000 };
  } catch (error) {
    let failure = error;
    let rows: Upload[] | undefined;
    if (error instanceof YouTubeVerificationError && error.canUseReceipt && !error.candidate) {
      // A different channel-page layout can still leave the official Atom and watch endpoints available.
      rows = await uploads(channel).catch(() => []);
      const signal = AbortSignal.timeout(6000);
      try {
        for (const row of rows.slice(0, 3)) {
          if (row.format !== 'watch') throw new YouTubeVerificationError('unknown Atom upload format');
          const video = await verifyWatch(channel, row.id, row.title, signal);
          if (video) {
            if (Date.parse(video.published) !== Date.parse(row.published))
              throw new YouTubeVerificationError('Atom publication date');
            return {
              channel,
              video,
              expires: Date.now() + 120_000,
              via: 'public_feed_and_player',
              stage: error.stage,
            };
          }
        }
        if (rows.length) failure = new YouTubeVerificationError('eligible feed video');
      } catch (watchError) {
        failure = watchError;
      }
    }
    const stage = failure instanceof YouTubeVerificationError ? failure.stage : 'YouTube response format';
    const saved = await fromReceipt(env, channel, failure, rows).catch(() => null);
    return saved
      ? {
          channel,
          video: saved.video,
          expires: Math.min(saved.expires, Date.now() + 120_000),
          stage,
          via: 'owner_verified_feed',
        }
      : { channel, video: null, expires: Date.now() + 15_000, stage };
  }
}

export async function youtubeLatest(env: Host, redirect = false): Promise<Response> {
  const channel = env.YOUTUBE_CHANNEL_ID || '';
  if (!validChannel.test(channel)) return missing();
  if (cached?.channel !== channel || cached.expires <= Date.now()) cached = await resolve(env, channel);
  if (redirect && !cached.video)
    return new Response('The latest video is temporarily unavailable. Please try again shortly.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Retry-After': '15', 'Content-Type': 'text/plain; charset=utf-8' },
    });
  if (redirect && cached.video)
    return new Response(null, {
      status: 302,
      headers: {
        Location: cached.video.url,
        'Cache-Control': 'public, max-age=' + Math.max(0, Math.floor((cached.expires - Date.now()) / 1000)),
      },
    });
  if (!cached.video)
    return Response.json(
      {
        error: 'YouTube did not identify the newest public regular video on the configured channel.',
        source_url: videosPage(channel),
        stage: cached.stage,
      },
      { status: 502 },
    );
  return Response.json(
    cached.via ? { ...cached.video, verification: cached.via, edge_stage: cached.stage } : cached.video,
  );
}

// Runs on the owner's machine. Only a channel ID travels to YouTube. The host
// credential stays in the existing origin-bound console connection.
import { newest } from '../src/youtube-verify.ts';

export async function refreshYoutube(call) {
  const path = '/admin/api/youtube_verification';
  const before = await call(path);
  const current = await newest(before.channel_id);
  return call(path, {
    method: 'POST',
    json: {
      channel_id: current.channel_id,
      id: current.id,
      published: current.published,
      checked_at: before.checked_at,
      frontier: before.frontier,
    },
  });
}

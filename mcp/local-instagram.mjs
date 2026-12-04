import { profileFile } from './hosted-profile.mjs';

// This adapter belongs only on the operator's machine. The hosted Cloudflare entry point imports neither it nor the CLI.
export function localInstagram(transport, selected, env) {
  const path = env.MAGICWORD_HOSTED_PROFILE || profileFile;
  const account = selected?.composio?.accounts?.instagram;
  const handle = selected?.composio?.instagramHandle;
  const configured = Boolean(account && handle);
  return {
    transport, configured,
    async run(action, args, { signal } = {}) {
      const { runInstagramCampaign } = await import('../scripts/instagram-runner.mjs');
      if (action === 'simulate') return runInstagramCampaign(action, args, {signal});
      const { InstagramTransport } = await import('../scripts/instagram-transport.mjs');
      const adapter = new InstagramTransport(path, {signal});
      if (!configured || adapter.origin !== selected.url || adapter.account !== account || adapter.owner !== handle.toLowerCase())
        throw Error('The selected Instagram profile changed. Reopen this MCP connection before running the campaign.');
      if (action === 'dm_preview' || action === 'dm_watch') {
        const { runInstagramInbound } = await import('../scripts/instagram-inbound.mjs');
        return runInstagramInbound(action, args, {signal, transport: adapter, runnerDir: env.MAGICWORD_RUNNER_DIR});
      }
      return runInstagramCampaign(action, args, {signal, transport: adapter, runnerDir: env.MAGICWORD_RUNNER_DIR});
    },
  };
}

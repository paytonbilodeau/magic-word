import { z } from 'zod';

const selection = {
  reel: z.string().regex(/^\d{1,30}$/).describe('Numeric Instagram media ID of the selected reel.'),
  flow: z.number().int().positive().describe('Magic Word flow ID.'),
};
const confirm = z.literal(true).describe('The operator explicitly authorized this operation for this campaign.');

// Stdio and the opt-in owner-operated gateway can supply a runner. The Cloudflare bundle has no local process access.
export function registerInstagramCampaigns(tool, local, readOnly) {
  const ready = Boolean(local?.configured);
  tool('instagram_campaign_capabilities', 'Discover which Instagram campaign operations this MCP connection supports and how to connect the local runner.', {}, () => ({
    transport: local?.transport || 'http',
    runner_execution: local ? 'owner_machine' : 'unavailable',
    local_profile_selected: ready,
    read_only: readOnly,
    simulation_available: Boolean(local),
    inbound_dm_operations: !ready ? [] : readOnly ? ['preview'] : ['preview', 'watch'],
    operations: !local ? [] : !ready ? ['simulate'] : readOnly ? ['simulate', 'preview', 'status'] : ['simulate', 'preview', 'status', 'start', 'watch', 'stop'],
    setup: !local
      ? 'Use local stdio MCP (npm run setup:ai), npm run instagram, or an owner-operated HTTPS MCP gateway with MAGICWORD_INSTAGRAM_RUNNER=1 on the machine with the Instagram connection. This endpoint has no local runner. Use status to check native webhooks.'
      : ready
        ? 'Preview the specific reel and flow, then use its pin when starting a time-limited campaign. Run watch while the campaign should process replies.'
        : 'Run npm run connect:host -- --composio for your own deployed Magic Word and Instagram account, then reopen the local MCP client.',
  }));
  if (!local) return;
  const run = action => (args, extra) => local.run(action, args, { signal: extra?.signal });
  tool('instagram_campaign_simulate', 'Exercise the Instagram comment-and-reply sequence with a local fixture. Contacts, credentials and live deliveries are excluded.', {}, run('simulate'));
  if (!ready) return;
  tool('instagram_campaign_preview', 'Verify the selected reel and saved automation, inspect its keyword, aliases, match mode and messages, and get the exact pin needed for start. Sends nothing.', selection, run('preview'));
  tool('instagram_campaign_status', 'Read the local runner’s campaign state and delivery counts.', {
    reel: selection.reel.optional(), flow: selection.flow.optional(),
  }, (args, extra) => {
    if (Boolean(args.reel) !== Boolean(args.flow)) throw Error('Supply both reel and flow, or omit both.');
    return local.run('status', args, { signal: extra?.signal });
  });
  tool('instagram_campaign_start', 'Activate one approved reel and automation for a bounded time window. A watch processes eligible events while it runs.', {
    ...selection,
    start: z.union([z.literal('now'), z.iso.datetime({ offset: true })]),
    end: z.iso.datetime({ offset: true }),
    pin: z.string().regex(/^[a-f0-9]{64}$/),
    overlap_off: z.literal(true).describe('Operator verified overlapping Meta Business Suite and third-party rules are off.'),
    confirm,
  }, run('start'), 'live');
  tool('instagram_campaign_watch', 'Process a bounded batch of events for the authorized local campaign. Matching comments and replies can send DMs.', {
    ...selection,
    seconds: z.number().int().min(1).max(300).optional(),
    max_reads: z.number().int().min(1).max(120).optional(),
    max_sends: z.number().int().min(1).max(20).optional(),
    confirm,
  }, run('watch'), 'live');
  tool('instagram_campaign_stop', 'Stop processing the selected local Instagram campaign.', { ...selection, confirm }, run('stop'), 'live');
}

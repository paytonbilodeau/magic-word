import { z } from 'zod';

export function registerInstagramInbound(tool, local) {
  if (!local?.configured) return;
  const flows = z.array(z.number().int().positive()).min(1).max(20);
  const run = (action) => (args, extra) => local.run(action, args, { signal: extra?.signal });
  tool(
    'instagram_dm_buttons_preview',
    'Preview disabled Instagram DM keyword graphs, website buttons and the pin for the selected offers. Does not send messages.',
    { flows },
    run('dm_preview'),
  );
  tool(
    'instagram_dm_buttons_watch',
    'While this foreground call runs, reply to fresh matching inbound DMs with the approved website-button attachment.',
    {
      flows,
      pin: z.string().regex(/^[a-f0-9]{64}$/),
      confirm: z.literal(true),
      overlap_off: z
        .literal(true)
        .describe(
          'Verified that overlapping Business Suite, native and third-party auto replies are switched off.',
        ),
      recipient: z
        .object({ id: z.string().regex(/^\d{1,30}$/), username: z.string().regex(/^[A-Za-z0-9._]{1,30}$/) })
        .optional()
        .describe(
          'Optional test scope. Only this verified Instagram-scoped ID and username can receive an answer.',
        ),
      since: z.iso
        .datetime({ offset: true })
        .optional()
        .describe(
          'Optional explicitly approved start for a named tester within the current 24-hour messaging window. Defaults to watch start.',
        ),
      seconds: z.number().int().min(1).max(300).optional(),
      max_reads: z.number().int().min(1).max(120).optional(),
      max_sends: z.number().int().min(1).max(20).optional(),
    },
    run('dm_watch'),
    'live',
  );
}

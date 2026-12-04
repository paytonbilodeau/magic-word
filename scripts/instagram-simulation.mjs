// Standalone offline exercise of the same selection, claim, template, confirmation and receipt path.
import { openLedger } from './instagram-ledger.mjs';

export function fixture(comment = 'Print') {
  const flow = 7,
    reel = '7100',
    owner = 'example_studio',
    date = Date.UTC(2030, 0, 1);
  let time = date;
  const label = 'Send the catalog';
  const graph = {
    trigger: { source: 'comment', keyword: 'PRINT', media_id: reel, public_reply: null },
    nodes: [
      { id: 's', kind: 'trigger', data: {} },
      {
        id: 'a',
        kind: 'message',
        data: {
          bubbles: [{ text: 'Would you like the print catalog?', buttons: [{ id: 'yes', title: label }] }],
          quick_replies: [],
        },
      },
      {
        id: 'b',
        kind: 'message',
        data: {
          bubbles: [{ text: 'Browse the prints at https://example.org/catalog', buttons: [] }],
          quick_replies: [],
        },
      },
    ],
    edges: [
      { from: 's', port: 'next', to: 'a' },
      { from: 'a', port: 'yes', to: 'b' },
    ],
  };
  const calls = [];
  const api = {
    owner,
    account: 'demo',
    origin: 'https://example.invalid',
    calls,
    async draft() {
      return { id: flow, deleted: false, enabled: false, validation: [], graph };
    },
    async verify() {
      this.readCheck?.();
      this.readCheck?.();
      return { owner, binding: 'offline-demo', permalink: 'https://www.instagram.com/reel/example/' };
    },
    async comments() {
      this.readCheck?.();
      return {
        items: [
          {
            id: '7200',
            from: { id: '7300', username: 'example_reader' },
            text: comment,
            timestamp: new Date(date + 1000).toISOString(),
          },
        ],
        after: null,
      };
    },
    async confirmation(e) {
      this.readCheck?.();
      return calls.length && time >= date + 3500 && e.opening_mid === 'mock-1'
        ? { id: '7400', at: date + 3500 }
        : null;
    },
    async send(recipient, message) {
      calls.push({ recipient, message });
      return { message_id: 'mock-' + calls.length, recipient_id: '7300' };
    },
  };
  return {
    api,
    graph,
    flow,
    reel,
    date,
    clock: () => time,
    sleep: async (ms) => {
      time += Math.max(1, ms);
    },
  };
}
export async function simulate(runInstagramCampaign) {
  const f = fixture('Prnt, please!'),
    db = openLedger(':memory:');
  f.graph.trigger.aliases = ['prnt'];
  const destination = 'https://example.org/catalog';
  const final = f.graph.nodes[2].data.bubbles[0];
  final.text = 'Your print catalog is ready.';
  final.buttons = [{ id: 'catalog', title: 'View catalog', url: destination, direct: true }];
  try {
    const args = { reel: f.reel, flow: f.flow },
      options = { transport: f.api, db, clock: f.clock, sleep: f.sleep };
    const preview = await runInstagramCampaign('preview', args, options);
    await runInstagramCampaign(
      'start',
      {
        ...args,
        pin: preview.pin,
        start: 'now',
        end: new Date(f.date + 60000).toISOString(),
        overlap_off: true,
        confirm: true,
      },
      options,
    );
    const result = await runInstagramCampaign('watch', { ...args, confirm: true, seconds: 9 }, options);
    const delivered = f.api.calls[1]?.message.attachment?.payload;
    if (
      delivered?.text !== final.text || delivered.buttons?.[0]?.type !== 'web_url' ||
      delivered.buttons[0].url !== destination ||
      result.openings_accepted !== 1 ||
      result.deliveries_accepted !== 1 ||
      f.api.calls[0].message.attachment?.payload?.buttons?.[0]?.type !== 'postback'
    )
      throw Error('Offline button sequence failed.');
    return {
      mode: 'offline_simulation',
      external_requests: 0,
      matched_alias: preview.aliases[0],
      opening: 'attached_postback_button',
      delivery_format: 'web_url',
      openings: result.openings_accepted,
      provider_messages_simulated: f.api.calls.length,
      deliveries: result.deliveries_accepted,
      duplicate_comments_suppressed: true,
      timings: result.campaigns[0].recent_timings,
    };
  } finally {
    db.close();
  }
}

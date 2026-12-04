import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SignJWT, generateKeyPair, createLocalJWKSet, exportJWK } from 'jose';
import { gateway } from './http.mjs';
import { endpoint } from './endpoint.mjs';
import { createServer, connection } from './server.mjs';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
const script = fileURLToPath(new URL('./stdio.mjs', import.meta.url));
async function client(data, readOnly = false) {
  const c = new Client({ name: 'acceptance', version: '1' });
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [script],
      env: { MAGICWORD_DATA_DIR: data, MAGICWORD_READ_ONLY: readOnly ? '1' : '0' },
      stderr: 'pipe',
    }),
  );
  return c;
}
async function ok(c, name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  assert.ok(!r.isError, name + ': ' + r.content[0].text);
  return JSON.parse(r.content[0].text);
}
async function fails(c, name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  assert.equal(r.isError, true, name + ' must reject');
}
test('real stdio client operates the default offline store and reopens its data', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'magicword-mcp-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  let c = await client(temp);
  t.after(async () => {
    await c.close();
  });
  const names = (await c.listTools()).tools.map((t) => t.name);
  assert.ok(names.length >= 48);
  assert.equal(c.getServerVersion().version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
  assert.equal((await ok(c, 'status')).mode, 'demo');
  const campaign = await ok(c, 'instagram_campaign_capabilities');
  assert.deepEqual(campaign.operations, ['simulate']);
  const simulation = await ok(c, 'instagram_campaign_simulate');
  assert.equal(simulation.external_requests, 0);
  assert.equal(simulation.deliveries, 1);
  assert.equal(simulation.provider_messages_simulated, 2);
  assert.equal(simulation.matched_alias, 'prnt');
  assert.equal(simulation.delivery_format, 'web_url');
  assert.ok(names.includes('instagram_campaign_simulate'));
  assert.ok(!names.includes('instagram_campaign_watch'));

  for (const section of [
    'dashboard',
    'automations',
    'contacts',
    'inbox',
    'ai',
    'settings',
    'profile',
    'help',
  ])
    assert.ok((await ok(c, 'console_view', { section })).text.length > 0);
  const people = await ok(c, 'contacts');
  const lead = people[0].subscriber_id;
  for (const [name, args] of Object.entries({
    templates: {},
    comments: {},
    thread: { lead },
    tags: {},
    metrics: {},
    preferences: {},
    health: {},
    privacy_requests: {},
    fields: { lead },
    channel_rules: {},
    channel_inbox: {},
    channel_connections: {},
    tiktok_comment_rules: { view: 'receipts' },
    list_flows: {},
  }))
    await ok(c, name, args);
  const { id } = await ok(c, 'create_flow', { template: 'comment' });
  assert.ok(id > 6);
  await ok(c, 'rename_flow', { id, name: 'Acceptance flow' });
  const { graph } = await ok(c, 'get_flow', { id });
  graph.trigger.keyword = 'MAGICTEST, sample phrase';
  graph.trigger.aliases = ['Magictset', 'MAGICTSET', 'Trial Package', 'Sample Guide'];
  graph.trigger.media_id = null;
  await ok(c, 'save_draft', { id, graph });
  await fails(c, 'publish_flow', { id });
  await ok(c, 'publish_flow', { id, confirm: true });
  assert.equal((await ok(c, 'match_comment', { text: 'magictest please' })).matched.id, id);
  assert.deepEqual((await ok(c, 'get_flow', { id })).graph.trigger.aliases, ['Magictset', 'Trial Package', 'Sample Guide']);
  assert.equal((await ok(c, 'match_comment', { text: 'Send TRIAL-package!' })).matched.id, id);
  assert.equal((await ok(c, 'match_comment', { text: 'Send SAMPLE-guide!' })).matched, null);
  assert.equal((await ok(c, 'match_comment', { text: 'magictsets' })).matched, null);
  assert.equal((await ok(c, 'match_comment', { text: 'unmatched example' })).matched, null);
  await fails(c, 'preview_dm_keyword', { id, text: 'guide' });
  const dm = await ok(c, 'create_flow', { template: 'dm' });
  const { graph: dmGraph } = await ok(c, 'get_flow', { id: dm.id });
  dmGraph.trigger.keyword = 'WORKBOOK';
  dmGraph.trigger.aliases = ['study guide'];
  await ok(c, 'save_draft', { id: dm.id, graph: dmGraph });
  for (const [text, matched] of [['STUDY guide!', true], ['workbookcase', false]]) {
    assert.deepEqual(await ok(c, 'preview_dm_keyword', { id: dm.id, text }), { id: dm.id, matched, delivered: false });
  }
  assert.equal((await ok(c, 'get_flow', { id: dm.id })).enabled, false);
  await ok(c, 'flow_audience', { id, set: 'clicked' });
  await ok(c, 'tag_flow_audience', { id, set: 'all', tag: 'demo' });
  await ok(c, 'test_flow', { id });
  await ok(c, 'toggle_flow', { id, confirm: true });
  await ok(c, 'duplicate_flow', { id });
  await ok(c, 'manage_folder', { act: 'create', name: 'Examples', confirm: true });
  await ok(c, 'move_flow', { id, folder: 'Examples' });
  await ok(c, 'bulk_flows', { act: 'move', ids: [id], folder: '/', confirm: true });
  await ok(c, 'discard_flow', { id, confirm: true });
  await ok(c, 'delete_flow', { id, confirm: true });
  await ok(c, 'restore_flow', { id });
  await ok(c, 'delete_flow', { id, confirm: true });
  await ok(c, 'purge_flow', { id, confirm: true });
  await fails(c, 'get_flow', { id });
  await ok(c, 'tag_contact', { lead, action: 'tag', tag: 'sample' });
  assert.ok((await ok(c, 'contacts', { tag: 'sample' })).some((x) => x.subscriber_id === lead));
  await ok(c, 'save_contact_field', { lead, name: 'source', value: 'demo' });
  await ok(c, 'pause_contact', { lead, action: 'pause', confirm: true });
  await ok(c, 'pause_contact', { lead, action: 'resume', confirm: true });
  await ok(c, 'save_link_settings', { link: 'https://example.com', tracking: false });
  await ok(c, 'save_ai_settings', {
    min_seconds: 1,
    max_seconds: 3,
    pause_on_manual_reply: true,
    auto_resume_hours: 0,
  });
  await ok(c, 'save_learned_answers', { text: 'Example' });
  await ok(c, 'exclude_handle', { handle: 'demo', action: 'add' });
  for (const [name, args] of Object.entries({
    media: { kind: 'posts' },
    reply: { lead, text: 'example', request_id: crypto.randomUUID(), confirm: true },
    react: { lead, mid: 'absent', emoji: 'x', confirm: true },
    toggle_autopilot: { confirm: true },
    toggle_contact_ai: { lead, confirm: true },
    set_instagram_profile: { section: 'menu', lines: 'Example', confirm: true },
    reply_on_channel: {
      channel: 'telegram',
      contact: '11',
      text: 'hi',
      request_id: crypto.randomUUID(),
      confirm: true,
    },
  }))
    await fails(c, name, args);
  await ok(c, 'save_channel_rule', {
    channel: 'telegram',
    keyword: 'guide',
    reply: 'link',
    enabled: false,
    confirm: true,
  });
  await ok(c, 'save_page_comment_rule', {
    post_id: '55_123',
    keyword: 'guide',
    reply: 'Here it is',
    enabled: false,
    confirm: true,
  });
  assert.equal((await ok(c, 'page_comment_rules'))[0].post_id, '55_123');
  await c.close();
  c = await client(temp, true);
  assert.equal((await ok(c, 'fields', { lead }))[0].value, 'demo');
  assert.ok(!(await c.listTools()).tools.some((x) => x.name === 'publish_flow' || x.name === 'save_tiktok_comment_rule'));
});
test('HTTP MCP authenticates, negotiates, lists and calls through the official client', async (t) => {
  assert.throws(() => gateway({}, async () => {}));
  assert.throws(() => connection({ MAGICWORD_URL: 'http://public.example' }));
  const token = 'test-fixture-'.repeat(4);
  const service = gateway({ MAGICWORD_MCP_TOKEN: token }, async () => ({ mode: 'fixture' }));
  await new Promise((r) => service.listen(0, '127.0.0.1', r));
  t.after(() => service.close());
  const url = new URL('http://127.0.0.1:' + service.address().port + '/mcp');
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  assert.equal(
    (
      await fetch(url, {
        method: 'POST',
        headers: { Origin: 'https://unrelated.invalid', Authorization: 'Bearer ' + token },
      })
    ).status,
    403,
  );
  const c = new Client({ name: 'remote', version: '1' });
  await c.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  );
  t.after(() => c.close());
  assert.ok((await c.listTools()).tools.some((x) => x.name === 'publish_flow'));
  assert.equal((await ok(c, 'status')).mode, 'fixture');
  const campaign = await ok(c, 'instagram_campaign_capabilities');
  assert.equal(campaign.transport, 'http');
  assert.equal(campaign.simulation_available, false);
  assert.deepEqual(campaign.operations, []);
  assert.ok(!(await c.listTools()).tools.some(x => x.name === 'instagram_campaign_start'));

});
test('OAuth discovery, owner binding, write scopes and resource audience', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'magicword-gateway-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = writeInstagramProfile(dir);
  const cfg = {
    MAGICWORD_INSTAGRAM_RUNNER: '1',
    MAGICWORD_HOSTED_PROFILE: profile,
    MAGICWORD_RUNNER_DIR: join(dir,'state'),
    MAGICWORD_URL: 'https://owner.example.org',
    MAGICWORD_MCP_PUBLIC_URL: 'https://mcp.example.org/mcp',
    MAGICWORD_OAUTH_ISSUER: 'https://identity.example.org/',
    MAGICWORD_OAUTH_JWKS: 'https://identity.example.org/keys',
    MAGICWORD_OAUTH_SUBJECT: 'owner',
  };
  assert.throws(() => gateway({...cfg,MAGICWORD_URL:'https://wrong.example.org'}), /must match/);
  const pair = await generateKeyPair('ES256');
  const key = { ...(await exportJWK(pair.publicKey)), kid: 'proof', alg: 'ES256' };
  const sign = (over = {}, signer = pair.privateKey) =>
    new SignJWT({
      scope: 'magic-word.read',
      sub: 'owner',
      iss: cfg.MAGICWORD_OAUTH_ISSUER,
      aud: cfg.MAGICWORD_MCP_PUBLIC_URL,
      exp: Math.floor(Date.now() / 1000) + 300,
      ...over,
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'proof' })
      .sign(signer);
  const app = gateway(
    cfg,
    async () => ({}),
    (url) => {
      assert.equal(url.href, cfg.MAGICWORD_OAUTH_JWKS);
      return createLocalJWKSet({ keys: [key] });
    },
  );
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.address().port;
  assert.equal(
    (await (await fetch(base + '/.well-known/oauth-protected-resource/mcp')).json()).resource,
    cfg.MAGICWORD_MCP_PUBLIC_URL,
  );
  assert.equal(
    (await fetch(base + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer wrong' } })).status,
    401,
  );
  const other = await generateKeyPair('ES256');
  for (const invalid of [
    await sign({ sub: 'stranger' }),
    await sign({ aud: 'https://wrong.example/' }),
    await sign({ iss: 'https://wrong.example/' }),
    await sign({ exp: 1 }),
    await sign({ scope: 'other' }),
    await sign({}, other.privateKey),
  ]) {
    assert.equal(
      (await fetch(base + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + invalid } }))
        .status,
      401,
    );
  }
  for (const access of ['read', 'write']) {
    const token = await sign({
      scope: access === 'write' ? 'magic-word.read magic-word.write' : 'magic-word.read',
    });
    const c = new Client({ name: 'remote', version: '1' });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    assert.equal(
      (await c.listTools()).tools.some((x) => x.name === 'reply'),
      access === 'write',
    );
    const capability = await ok(c, 'instagram_campaign_capabilities');
    assert.equal(capability.transport, 'http');
    assert.equal(capability.runner_execution, 'owner_machine');
    assert.equal(capability.local_profile_selected, true);
    assert.deepEqual(capability.operations.includes('watch'), access === 'write');
    assert.equal((await c.listTools()).tools.some(x => x.name === 'instagram_campaign_watch'), access==='write');
    const state = await ok(c, 'instagram_campaign_status');
    assert.deepEqual(state.campaigns, []);
    const rehearsal = await ok(c, 'instagram_campaign_simulate');
    assert.equal(rehearsal.external_requests, 0);
    assert.equal(rehearsal.deliveries, 1);
    assert.equal(rehearsal.provider_messages_simulated, 2);
    assert.equal(rehearsal.matched_alias, 'prnt');
    assert.equal(rehearsal.delivery_format, 'web_url');
    if (access === 'write') {
      const changed = JSON.parse(readFileSync(profile, 'utf8'));
      changed.composio.accounts.instagram = 'another-account';
      writeFileSync(profile, JSON.stringify(changed));
      await fails(c, 'instagram_campaign_status');
    }
    await c.close();
  }
});

test('remote endpoint rejects foreign origins, large bodies, unsupported methods and malformed JSON', async t => {
  const token='test-only-fixture-'.repeat(3);
  const app=gateway({ MAGICWORD_MCP_TOKEN:token, MAGICWORD_MCP_PUBLIC_URL:'https://magic.example/mcp' }, async()=>({}));
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(()=>app.close());
  const url='http://127.0.0.1:'+app.address().port+'/mcp';
  const headers={Authorization:'Bearer '+token};
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin:'https://other.example'}})).status,403);
  assert.equal((await fetch(url,{headers})).status,405);
  assert.equal((await fetch(url,{method:'POST',headers,body:'{'})).status,400);
  assert.equal((await fetch(url,{method:'POST',headers,body:' '.repeat(1024*1024+1)})).status,413);
});


function writeInstagramProfile(dir) {
  const envFile = join(dir, 'fixture.env');
  const profile = join(dir, 'fixture.json');
  writeFileSync(envFile, 'ADMIN_PASSWORD=fixture\nMAGICWORD_MCP_TOKEN=fixture-token\n', { mode: 0o600 });
  writeFileSync(profile, JSON.stringify({
    url: 'https://owner.example.org', envFile,
    composio: { command:'/missing-fixture-composio', accounts:{ instagram:'fixture-account' }, instagramHandle:'fixture' },
  }), { mode: 0o600 });
  return profile;
}

test('stdio exposes campaigns only for a matching selected host, regardless of other open accounts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'magicword-profile-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const profile = writeInstagramProfile(dir);
  for (const [env,expected] of [
    [{MAGICWORD_HOSTED_PROFILE:profile}, true],
    [{MAGICWORD_HOSTED_PROFILE:profile,MAGICWORD_URL:'https://elsewhere.example.org',MAGICWORD_ADMIN_PASSWORD:'dummy'}, false],
    [{MAGICWORD_HOSTED_PROFILE:profile,MAGICWORD_DATA_DIR:dir}, false],
  ]) {
    const c = new Client({ name:'scope-test', version:'1' });
    try {
      await c.connect(new StdioClientTransport({ command:process.execPath,args:[script],env,stderr:'pipe' }));
      const capabilities = await ok(c,'instagram_campaign_capabilities');
      assert.equal(capabilities.local_profile_selected,expected);
      const tools = (await c.listTools()).tools.map(x => x.name);
      assert.equal(tools.includes('instagram_campaign_start'),expected);
      assert.equal(tools.includes('instagram_dm_buttons_preview'),expected);
      assert.equal(tools.includes('instagram_dm_buttons_watch'),expected);
    } finally { await c.close(); }
  }
});

test('scoped Instagram operations use the selected stdio runner and omit live tools in read-only mode', async t => {
  for (const readOnly of [false, true]) {
    const calls = [];
    const runner = {
      configured: true,
      async run(action, args, {signal}) {
        assert.ok(signal instanceof AbortSignal);
        calls.push([action, args]);
        return { action };
      },
    };
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    const server = createServer(() => { throw Error('Unexpected console call'); }, readOnly, runner);
    const c = new Client({ name: 'local campaign fixture', version: '1' });
    await server.connect(serverEnd);
    await c.connect(clientEnd);
    t.after(() => c.close());
    const { operations } = await ok(c, 'instagram_campaign_capabilities');
    const listed = (await c.listTools()).tools.map(x => x.name);
    for (const op of operations) assert.ok(listed.includes('instagram_campaign_' + op));
    const selection = { reel: '123456', flow: 4 };
    const start = { ...selection, pin: 'a'.repeat(64), overlap_off: true, confirm: true, start: 'now', end: '2030-01-01T10:00:00Z' };
    const watch = { ...selection, seconds: 10, max_reads: 10, max_sends: 1, confirm: true };
    for (const [op,args] of [['simulate',{}],['preview',selection],['status',{}],['status',selection]]) {
      assert.equal((await ok(c, 'instagram_campaign_'+op,args)).action,op);
      assert.deepEqual(calls.at(-1),[op,args]);
    }
    const dmPreview = {flows:[3,4]};
    const dmWatch = {...dmPreview, pin:'b'.repeat(64), confirm:true, overlap_off:true, seconds:2, max_sends:1};
    assert.equal((await ok(c,'instagram_dm_buttons_preview',dmPreview)).action,'dm_preview');
    assert.deepEqual(calls.at(-1),['dm_preview',dmPreview]);
    assert.equal(listed.includes('instagram_dm_buttons_watch'),!readOnly);
    if (!readOnly) {
      await fails(c,'instagram_dm_buttons_watch',{...dmWatch,overlap_off:false});
      assert.equal((await ok(c,'instagram_dm_buttons_watch',dmWatch)).action,'dm_watch');
      assert.deepEqual(calls.at(-1),['dm_watch',dmWatch]);
    }
    const count = calls.length;
    await fails(c, 'instagram_campaign_status', {flow:4});
    if (readOnly) {
      for (const op of ['watch','start','stop']) assert.ok(!listed.includes('instagram_campaign_'+op));
    } else {
      for (const bad of [{...start, confirm:false},{...start, overlap_off:false},{...start, pin:'abc'}])
        await fails(c,'instagram_campaign_start',bad);
      for (const bad of [{...watch, seconds:301},{...watch, max_reads:121},{...watch, max_sends:0},{confirm:true}])
        await fails(c,'instagram_campaign_watch',bad);
      assert.equal(calls.length,count);
      for (const [op,args] of [['start',start],['watch',watch],['stop',{...selection,confirm:true}]]) {
        assert.equal((await ok(c,'instagram_campaign_'+op,args)).action,op);
        assert.deepEqual(calls.at(-1),[op,args]);
      }
    }
  }
});


test('disconnecting an authenticated HTTP watch cancels its delegated local work', async () => {
  const token = 'synthetic-testing-token-'.repeat(2);
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  let cancelled = false;
  const local = {
    configured:true, transport:'http',
    run: async (action, args, {signal}) => {
      assert.equal(action,'watch');
      ready.resolve();
      await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}));
      cancelled = true;
      return {cancelled:true};
    },
  };
  const handle = endpoint({MAGICWORD_MCP_TOKEN:token}, () => {}, undefined, local);
  const req = new Request('http://127.0.0.1/mcp', {
    method: 'POST', signal: controller.signal,
    headers:{Authorization:'Bearer '+token,Accept:'application/json, text/event-stream','Content-Type':'application/json'},
    body: JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{
      name:'instagram_campaign_watch',arguments:{reel:'12345',flow:1,confirm:true},
    }}),
  });
  const response=handle(req);
  await Promise.race([ready.promise, response.then(() => {throw Error('Watch did not begin');})]);
  controller.abort();
  await response;
  assert.equal(cancelled,true);
});

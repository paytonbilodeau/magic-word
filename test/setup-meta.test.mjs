import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appWebhook } from "../scripts/meta-webhook.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dirs = [];
afterEach(() => {
  vi.unstubAllGlobals();
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

const options = {
  appId: "1234567890", secret: "fixture-secret", callback: "https://fixture.example/meta",
  verifyToken: "fixture-verify", fields: ["comments", "messages", "messaging_postbacks"],
};
const active = { object: "instagram", callback_url: options.callback, active: true, fields: [{ name: "comments" }, { name: "messages" }] };
function mockGraph(...replies) {
  const requests = [];
  vi.stubGlobal("fetch", async (url, args) => {
    requests.push({ url, ...args });
    if (!replies.length) throw new Error("unexpected call");
    return Response.json(replies.shift());
  });
  return requests;
}

describe("app webhook setup", () => {
  it("preserves an existing valid callback with the two required fields", async () => {
    const calls = mockGraph({ data: [active] });
    expect(await appWebhook({ ...options, configure: true })).toBe("ready");
    expect(calls.map((r) => r.method)).toEqual(["GET"]);
  });
  it("adds missing fields, preserves custom fields and verifies Meta's answer", async () => {
    const calls = mockGraph({ data: [{ ...active, fields: ["messages", "custom_field"] }] }, { success: true }, { data: [active] });
    expect(await appWebhook({ ...options, configure: true })).toBe("ready");
    expect(calls.map((r) => r.method)).toEqual(["GET", "POST", "GET"]);
    expect(calls[1].body.get("fields").split(",").sort()).toEqual(["comments", "custom_field", "messages", "messaging_postbacks"]);
    expect(calls[1].body.get("callback_url")).toBe(options.callback);
    expect(calls[1].body.get("verify_token")).toBe(options.verifyToken);
    expect(calls.every((r) => !r.url.includes(options.secret) && !r.url.includes(options.verifyToken))).toBe(true);
  });
  it.each([
    [{ data: [{ ...active, callback_url: "https://other.example/meta" }] }, "other"],
    [{ data: [], paging: { next: "next-page" } }, "unreadable"],
    [{ error: { message: "access denied" } }, "unreadable"],
  ])("leaves other callbacks and inconclusive reads alone", async (response, state) => {
    const calls = mockGraph(response);
    expect(await appWebhook({ ...options, configure: true })).toBe(state);
    expect(calls.map((r) => r.method)).toEqual(["GET"]);
  });
  it("offers dashboard setup when Meta declines API configuration", async () => {
    const calls = mockGraph({ data: [] }, { error: { message: options.secret } });
    expect(await appWebhook({ ...options, configure: true })).toBe("manual");
    expect(calls.map((r) => r.method)).toEqual(["GET", "POST"]);
  });
  it("does not accept a provider write without matching readback", async () => {
    mockGraph({ data: [] }, { success: true }, { data: [] });
    expect(await appWebhook({ ...options, configure: true })).toBe("missing");
  });
});

function installation(config) {
  const dir = mkdtempSync(join(tmpdir(), "mw-meta-test-"));
  dirs.push(dir);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "src"));
  for (const file of ["setup.mjs", "meta-webhook.mjs"]) cpSync(join(root, "scripts", file), join(dir, "scripts", file));
  cpSync(join(root, "templates"), join(dir, "templates"), { recursive: true });
  writeFileSync(join(dir, "magic-word.config.json"), JSON.stringify({
    instagram_handle: "example", business_name: "Example", url: "https://fixture.example", ...config,
  }));
  writeFileSync(join(dir, ".env"), "ADMIN_PASSWORD=private-fixture\nMETA_VERIFY_TOKEN=fixture-verify\n");
  return dir;
}
const command = (dir, mode) => execFileSync(process.execPath, ["scripts/setup.mjs", mode], { cwd: dir, encoding: "utf8" });

describe("installer login mode", () => {
  it.each([
    [{}, "", "Unified login"],
    [{ instagram_app_id: "123456789", login: "unified" }, "", "Unified login"],
    [{ instagram_app_id: "123456789" }, "", "API setup with Instagram login"],
    [{ instagram_app_id: "123456789", login: "unified", login_config_id: "987654321" }, "987654321", "Unified login"],
  ])("renders the appropriate Worker and private instructions without printing credentials", (config, expected, guide) => {
    const dir = installation(config);
    command(dir, "prepare");
    const built = readFileSync(join(dir, "wrangler.jsonc"), "utf8");
    expect(built).toContain(`"META_LOGIN_CONFIG_ID": "${expected}"`);
    if (config.login === "unified" && !config.login_config_id) expect(built).toContain('"META_IG_APP_ID": "REPLACE_INSTAGRAM_APP_ID"');
    const output = command(dir, "instructions");
    expect(output).not.toMatch(/private-fixture|fixture-verify/);
    const sheet = join(dir, "MY-SETUP.md");
    expect(readFileSync(sheet, "utf8")).toContain(guide);
    if (process.platform !== "win32") expect(statSync(sheet).mode & 0o777).toBe(0o600);
  });
});

it("checks the selected Unified account and app without logging the D1 token", () => {
  const dir = installation({
    instagram_app_id: options.appId, login: "unified", login_config_id: "987654321",
    database_id: "fixture-db", contact_email: "fixture@example.invalid", link: "https://fixture.example/link",
  });
  mkdirSync(join(dir, "migrations"));
  mkdirSync(join(dir, "node_modules", "wrangler", "bin"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "wrangler", "bin", "wrangler.js"), `
    const args = process.argv.slice(2);
    if (args[0] === 'whoami') console.log('signed in');
    else if (args[0] === 'secret') console.log(JSON.stringify(['MAGICWORD_MCP_TOKEN','INBOUND_SECRET','ADMIN_PASSWORD','META_VERIFY_TOKEN','META_APP_SECRET']));
    else if (args[0] === 'd1') {
      const rows = args.at(-1).includes('FROM settings') ? Object.entries({
        ig_token:'private-d1-test-token', ig_account_id:'12345', page_id:'4567', webhook_at:String(Date.now()),
      }).map(([key,value]) => ({key,value})) : [];
      console.log(JSON.stringify([{results:rows}]));
    } else process.exit(1);
  `);
  writeFileSync(join(dir, ".env"), "META_VERIFY_TOKEN=fixture-verify\nMETA_APP_SECRET=fixture-app-secret\n");
  writeFileSync(join(dir, "network.mjs"), `
    globalThis.fetch = async (raw, args = {}) => {
      const url = new URL(raw);
      if (url.hostname === 'fixture.example') {
        if (url.pathname === '/meta' && url.searchParams.get('hub.verify_token') === 'fixture-verify')
          return new Response(url.searchParams.get('hub.challenge'));
        if (url.pathname === '/privacy') return new Response('fixture');
      }
      if (url.hostname === 'graph.facebook.com') {
        if (url.pathname === '/v26.0/1234567890/subscriptions' && args.headers.Authorization === 'Bearer 1234567890|fixture-app-secret')
          return Response.json({data:[{object:'instagram',active:true,callback_url:'https://fixture.example/meta',fields:['comments','messages']}]});
        if (args.headers.Authorization === 'Bearer private-d1-test-token') {
          if (url.pathname === '/v26.0/12345') return Response.json({username:'example'});
          if (url.pathname === '/v26.0/12345/subscribed_apps') return Response.json({data:[
            {id:'999999999',subscribed_fields:[]}, {id:'1234567890',subscribed_fields:['comments','messages']},
          ]});
        }
      }
      throw new Error('Unexpected fixture request');
    };
  `);
  const output = execFileSync(process.execPath, ["--import", "./network.mjs", "scripts/setup.mjs", "check"], { cwd: dir, encoding: "utf8" });
  expect(output).toContain("Instagram connected as @example");
  expect(output).toContain("Linked Facebook Page shared");
  expect(output).toContain("Subscribed to your DMs and comments");
  expect(output).toContain("Everything checks out.");
  const log = readFileSync(join(dir, ".wrangler", "setup.log"), "utf8");
  expect(output + log).not.toMatch(/private-d1-test-token|fixture-verify|fixture-app-secret/);
});

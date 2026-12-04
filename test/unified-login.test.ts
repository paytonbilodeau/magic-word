import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { getSetting, setSetting } from "../src/db";
import { hmacHex } from "../src/meta";
import type { Env } from "../src/setter";
import { makeD1 } from "./d1shim";

const accountId = "17841400000000001";
const pageId = "163200000000001";
const ctx = { waitUntil() {} } as unknown as ExecutionContext;
const admin = { Authorization: "Basic " + btoa("owner:test") };
let accounts: object[], pages: object[], subscribed: boolean;
let env: Env, calls: { url: URL; auth: string | null; body?: RequestInit["body"] }[];

beforeEach(() => {
  env = { DB: makeD1(), META_LOGIN_CONFIG_ID: "42", META_IG_APP_ID: "100", META_APP_SECRET: "test-app", ADMIN_PASSWORD: "test" } as Env;
  accounts = [{ id: "17841400000000002", username: "other" }, { id: accountId, username: "yourhandle" }];
  pages = [{ id: pageId, instagram_business_account: { id: accountId }, access_token: "page-for-test" }];
  subscribed = true;
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    // workerd only supports manual/follow. Credentials must stay on the original host.
    expect(init?.redirect).toBe("manual");
    const url = new URL(input);
    const auth = new Headers(init?.headers).get("Authorization");
    calls.push({ url, auth, body: init?.body });
    if (url.hostname !== "graph.facebook.com") throw Error("Unexpected Graph host");
    if (url.pathname.endsWith("/oauth/access_token")) return Response.json({ access_token: "system-for-test" });
    if (url.pathname.endsWith("/assigned_instagram_accounts")) return Response.json({ data: accounts });
    if (url.pathname.endsWith("/assigned_pages")) return Response.json({ data: pages });
    if (url.pathname.endsWith("/subscribed_apps")) return Response.json({ success: subscribed });
    if (url.pathname.endsWith("/messages")) return Response.json({ message_id: "m1", recipient_id: "500" });
    if (url.pathname.endsWith("/media")) return Response.json({ data: [{ id: "900" }] });
    throw Error("Unexpected Graph path " + url.pathname);
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function login() {
  const start = await worker.fetch(new Request("https://example.test/auth/login"), env, ctx);
  const fb = new URL(start.headers.get("Location")!);
  expect(fb.origin + fb.pathname).toBe("https://www.facebook.com/dialog/oauth");
  expect(fb.searchParams.get("config_id")).toBe("42");
  expect(fb.searchParams.has("scope")).toBe(false);
  const state = fb.searchParams.get("state")!;
  return worker.fetch(new Request("https://example.test/auth/callback?code=test&state=" + encodeURIComponent(state),
    { headers: { Cookie: start.headers.get("Set-Cookie")!.split(";")[0] } }), env, ctx);
}

describe("Meta Unified Login", () => {
  it("connects the configured account, reads its media, and delivers one private reply for a repeated signed comment", async () => {
    expect((await login()).status).toBe(303);
    expect(await getSetting(env.DB, "ig_account_id")).toBe(accountId);
    expect(await getSetting(env.DB, "page_id")).toBe(pageId);
    const sub = calls.find(c => c.url.pathname.endsWith("/subscribed_apps"))!;
    expect(sub.url.pathname).toBe("/v26.0/" + accountId + "/subscribed_apps");
    expect(sub.auth).toBe("Bearer system-for-test");
    expect((sub.body as URLSearchParams).get("subscribed_fields")?.split(",")).toEqual(expect.arrayContaining(["messages", "comments"]));
    const read = await worker.fetch(new Request("https://example.test/admin/api/instagram_live_media", { headers: admin }), env, ctx);
    expect(await read.json()).toMatchObject({ media: [{ id: "900" }] });
    expect(calls.at(-1)?.url.pathname).toBe("/v26.0/" + accountId + "/media");
    expect(calls.at(-1)?.auth).toBe("Bearer system-for-test");

    const trigger = await env.DB.prepare("INSERT INTO triggers (source,keyword,dm,media_id,enabled,created_at) VALUES ('comment','GUIDE','Here it is','900',1,1) RETURNING id").first<{ id: number }>();
    const add = (sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(trigger!.id, ...params);
    await env.DB.batch([
      add("INSERT INTO flow_nodes (trigger_id,id,kind,data,x,y) VALUES (?,'trigger','trigger','{}',0,0)"),
      add("INSERT INTO flow_nodes (trigger_id,id,kind,data,x,y) VALUES (?,'m1','message',?,1,0)", JSON.stringify({ bubbles: [{ text: "Here it is", buttons: [] }], quick_replies: [] })),
      add("INSERT INTO flow_edges (trigger_id,from_id,port,to_id) VALUES (?,'trigger','next','m1')"),
    ]);
    const event = async (owner: string, comment: string) => {
      const raw = JSON.stringify({ object: "instagram", entry: [{ id: owner, changes: [{ field: "comments", value: { comment_id: comment, text: "GUIDE", from: { id: "500" }, media: { id: "900" } } }] }] });
      const signature = "sha256=" + await hmacHex(env.META_APP_SECRET, raw);
      return worker.fetch(new Request("https://example.test/meta", { method: "POST", headers: { "X-Hub-Signature-256": signature }, body: raw }), env, ctx);
    };
    expect((await event("17841400000000002", "unrelated")).status).toBe(200);
    expect((await event(accountId, "123")).status).toBe(200);
    expect((await event(accountId, "123")).status).toBe(200);
    const messages = calls.filter(c => c.url.pathname.endsWith("/messages"));
    expect(messages).toHaveLength(1);
    expect(messages[0].url.pathname).toBe("/v26.0/me/messages");
    expect(messages[0].auth).toBe("Bearer page-for-test");
    expect(JSON.parse(String(messages[0].body)).recipient).toEqual({ comment_id: "123" });
  });

  it("leaves the connection unchanged after a wrong account, missing Page, or refused subscription", async () => {
    expect((await login()).status).toBe(303);
    await setSetting(env.DB, "ig_token", "old-working-token");
    for (const refuse of ["account", "page", "subscription"]) {
      accounts = [{ id: refuse === "account" ? "2222" : accountId, username: "yourhandle" }];
      pages = [{ id: pageId, instagram_business_account: { id: refuse === "page" ? "2222" : accountId }, access_token: "new-page" }];
      subscribed = refuse !== "subscription";
      const result = await login();
      expect(result.status).toBe(403);
      expect(result.headers.get("Set-Cookie")).not.toContain("dms_session=");
      expect(await getSetting(env.DB, "ig_token")).toBe("old-working-token");
      expect(await getSetting(env.DB, "page_token")).toBe("page-for-test");
    }
  });
});

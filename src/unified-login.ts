// Meta's Facebook Login for Business configuration can grant several accounts. Each Magic Word
// installation selects one Instagram account and its linked Page before enabling delivery.
import { AsyncLocalStorage } from "node:async_hooks";

export const FB_GRAPH = "https://graph.facebook.com/v26.0";
export const IG_GRAPH = "https://graph.instagram.com/v26.0";
const SUBSCRIPTIONS = "messages,messaging_postbacks,messaging_seen,comments,live_comments";

type Connection = { accountId: string; token: string; pageToken: string };
type Scope = { db: D1Database; configured: boolean; route?: Promise<Connection | null> };
const scope = new AsyncLocalStorage<Scope>();
export const withInstagram = <T>(env: { DB: D1Database; META_LOGIN_CONFIG_ID?: string }, work: () => T): T =>
  scope.run({ db: env.DB, configured: Boolean(env.META_LOGIN_CONFIG_ID) }, work);

async function storedConnection(db: D1Database): Promise<Connection | null> {
  const { results } = await db.prepare(
    "SELECT key,value FROM settings WHERE key IN ('ig_login_mode','ig_account_id','ig_token','page_token')",
  ).all<{ key: string; value: string }>();
  const settings = new Map(results.map(({ key, value }) => [key, value]));
  if (settings.get("ig_login_mode") !== "unified") return null;
  const accountId = settings.get("ig_account_id");
  const token = settings.get("ig_token");
  const pageToken = settings.get("page_token");
  if (!accountId || !token || !pageToken) throw Error("Reconnect Instagram and share its linked Facebook Page.");
  return { accountId, token, pageToken };
}

// Page and Unified Login message IDs encode the same data with different prefixes (FewChat, MIT).
function messageId(id: string, from: string, to: string): string {
  try {
    const decoded = atob(id.replace(/Z([AD])/g, (_, c: string) => c === "A" ? "Z" : "=").replace(/-/g, "+").replace(/_/g, "/"));
    if (decoded.startsWith(from)) return btoa(to + decoded.slice(from.length)).replace(/Z/g, "ZA").replace(/=/g, "ZD");
  } catch { /* Opaque IDs stay as returned by Meta. */ }
  return id;
}
export const webhookMessageId = (id: string) => messageId(id, "ig_dm_item:", "new_ig_dm_item:");
const pageMessageId = (id: string) => messageId(id, "new_ig_dm_item:", "ig_dm_item:");

// The context belongs to one request, queue, or cron invocation. Overlapping invocations cannot
// share routes or credentials. Classic accounts make no extra database reads.
export async function instagramRequest(path: string, init?: RequestInit) {
  const relative = path.replace(/^https:\/\/graph\.(?:instagram|facebook)\.com\/v[\d.]+(?=\/)/, "");
  if (!relative.startsWith("/") || relative.startsWith("//")) throw Error("Invalid Instagram Graph path");
  const headers = new Headers(init?.headers);
  const url = new URL(IG_GRAPH + relative);
  const token = headers.get("Authorization")?.replace(/^Bearer /, "") || url.searchParams.get("access_token");
  if (headers.has("Authorization") && url.searchParams.has("access_token")) url.searchParams.delete("access_token");
  const context = scope.getStore();
  if (!context?.configured && !token?.startsWith("EA")) return { url: url.href, init, viaPage: false };
  if (!context) throw Error("Instagram account context is unavailable.");
  const connection = await (context.route ??= storedConnection(context.db));
  if (!connection && !token?.startsWith("EA")) return { url: url.href, init, viaPage: false };
  if (!connection || token !== connection.token) throw Error("Instagram credentials changed. Reconnect the account.");
  url.hostname = "graph.facebook.com";
  const viaPage = url.pathname === "/v26.0/me/messages";
  if (!viaPage) {
    url.pathname = url.pathname.replace(/^\/v26\.0\/me(?=\/|$)/, "/v26.0/" + connection.accountId);
    return { url: url.href, init, viaPage };
  }
  headers.set("Authorization", "Bearer " + connection.pageToken);
  let body = init?.body;
  if (typeof body === "string") {
    const sent = JSON.parse(body);
    if (sent.reply_to?.mid) sent.reply_to.mid = pageMessageId(sent.reply_to.mid);
    if (sent.payload?.message_id) sent.payload.message_id = pageMessageId(sent.payload.message_id);
    body = JSON.stringify(sent);
  }
  return { url: url.href, init: { ...init, headers, body }, viaPage };
}

type Assignment = { id: string; username?: string; instagram_business_account?: { id: string }; access_token?: string };

async function findAssigned(token: string, edge: string, fields: string, match: (row: Assignment) => boolean) {
  const query = new URLSearchParams({ fields, limit: "100" });
  const seen = new Set<string>();
  for (;;) {
    const res = await fetch(FB_GRAPH + "/me/" + edge + "?" + query, { headers: { Authorization: "Bearer " + token }, redirect: "manual" });
    if (!res.ok) throw Error("Meta could not list the assigned assets. Check the login configuration permissions.");
    const result = await res.json() as { data?: Assignment[]; paging?: { next?: string; cursors?: { after?: string } } };
    const found = result.data?.find(match);
    if (found) return found;
    const after = result.paging?.cursors?.after;
    if (!result.paging?.next || !after || seen.has(after)) return null;
    seen.add(after);
    query.set("after", after);
  }
}

export async function connectUnified(db: D1Database, appId: string, secret: string, redirectUri: string, code: string, handle: string) {
  const exchange = await fetch(FB_GRAPH + "/oauth/access_token", {
    method: "POST",
    body: new URLSearchParams({ client_id: appId, client_secret: secret, redirect_uri: redirectUri, code }),
    redirect: "manual",
  });
  if (!exchange.ok) throw Error("Meta refused the authorization code. Check the app credentials and redirect URL.");
  const { access_token: token } = await exchange.json() as { access_token?: string };
  if (!token) throw Error("Meta did not return a Facebook access token.");
  const owner = await db.prepare("SELECT value FROM settings WHERE key='ig_account_id'").first<{ value: string }>();
  const account = await findAssigned(token, "assigned_instagram_accounts", "id,username", row =>
    /^\d+$/.test(row.id) && (owner ? row.id === owner.value : row.username?.toLowerCase() === handle.toLowerCase()),
  );
  if (!account) throw Error("Select @" + handle + " in Meta and check the business_management permission.");
  const page = await findAssigned(token, "assigned_pages", "id,access_token,instagram_business_account", row =>
    /^\d+$/.test(row.id) && row.instagram_business_account?.id === account.id && Boolean(row.access_token),
  );
  if (!page?.access_token) throw Error("Share the Facebook Page linked to @" + handle + " in the Meta login.");
  const subscribed = await fetch(FB_GRAPH + "/" + account.id + "/subscribed_apps", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: new URLSearchParams({ subscribed_fields: SUBSCRIPTIONS }),
    redirect: "manual",
  });
  if (!subscribed.ok || (await subscribed.json() as { success?: boolean }).success !== true)
    throw Error("Meta did not confirm the Instagram webhook subscription. Check the app permissions and try again.");
  // A refused subscription or incomplete consent leaves the previous working connection intact.
  await saveInstagramConnection(db, token, account.id, account.id, { id: page.id, token: page.access_token });
}

export async function saveInstagramConnection(db: D1Database, token: string, accountId: string, userId: string, page?: { id: string; token: string }) {
  const settings = {
    ig_account_id: accountId,
    ig_user_id: userId,
    ig_token: token,
    ig_token_at: String(Date.now()),
    ...(page ? { ig_login_mode: "unified", page_id: page.id, page_token: page.token } : {}),
  };
  const writes = Object.entries(settings).map(([key, value]) =>
    db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key, value),
  );
  if (!page) writes.push(db.prepare("DELETE FROM settings WHERE key IN ('ig_login_mode','page_id','page_token')"));
  await db.batch(writes);
}

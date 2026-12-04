// Meta may require dashboard setup for Instagram. Only write after a readable
// subscription list confirms the app has no callback belonging to another host.
export async function appWebhook({ appId, secret, callback, verifyToken, fields, configure = false }) {
  const endpoint = `https://graph.facebook.com/v26.0/${appId}/subscriptions`;
  const headers = { Authorization: `Bearer ${appId}|${secret}` };
  const request = async (body) => {
    try {
      const response = await fetch(endpoint, {
        method: body ? "POST" : "GET", headers, body, redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return await response.json();
    } catch {
      // Surface only the operation that failed. Provider errors can include submitted credentials.
    }
    return null;
  };
  const lookup = async () => {
    const result = await request();
    if (!Array.isArray(result?.data)) return { state: "unreadable" };
    const hook = result.data.find((row) => row.object === "instagram");
    if (!hook) return { state: result.paging?.next ? "unreadable" : "missing" };
    if (!hook.callback_url) return { state: "unreadable" };
    if (hook.callback_url !== callback) return { state: "other" };
    const registered = (hook.fields ?? []).map((field) => typeof field === "string" ? field : field.name).filter(Boolean);
    return { state: hook.active && ["comments", "messages"].every((field) => registered.includes(field)) ? "ready" : "missing", registered };
  };
  const before = await lookup();
  if (!configure || before.state !== "missing") return before.state;
  const body = new URLSearchParams({
    object: "instagram", callback_url: callback, verify_token: verifyToken,
    fields: [...new Set([...(before.registered ?? []), ...fields])].join(","),
  });
  if (!(await request(body))?.success) return "manual";
  return (await lookup()).state;
}

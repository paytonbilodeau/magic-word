# Control Magic Word with MCP

## Codex, Claude Code and other local clients

For automatic setup, run `npm ci` and `npm run setup:ai`. This tests a fictional comment and registers Magic Word with installed Claude Code and Codex clients. To register a particular client, run `npm run setup:ai -- --client NAME`. Supported names include `codex`, `claude`, `cursor`, `gemini`, `antigravity` and `grok-build`.

For manual setup, install project dependencies first. Replace the example script path with the absolute path to your checkout.

```sh
codex mcp add magic-word -- node /absolute/path/to/magic-word/mcp/stdio.mjs
claude mcp add -s user -- magic-word node /absolute/path/to/magic-word/mcp/stdio.mjs
```

Start a new client session. Call `status`. A default installation opens the fictional sample inbox locally. Drafts persist between sessions. The same data appears in the local browser preview. No preview process is required for stdio.

For clients with a JSON stdio configuration, including compatible Cursor and Gemini clients, the server entry has this shape. Each client controls where its configuration lives. A desktop app may need an absolute Node executable if its PATH differs from the terminal.

```json
{
  "mcpServers": {
    "magic-word": {
      "command": "node",
      "args": ["/absolute/path/to/magic-word/mcp/stdio.mjs"]
    }
  }
}
```

To operate a real account, set `MAGICWORD_URL` and `MAGICWORD_PASSWORD_FILE` in the MCP process environment. Use a private JSON file containing the console's `ADMIN_PASSWORD`, with mode 0600 on Unix. A process-level `MAGICWORD_ADMIN_PASSWORD` also works. Keep credentials out of committed client configurations. `MAGICWORD_READ_ONLY=1` excludes all write tools from the catalog.

## Connect this checkout to your Cloudflare deployment

After Cloudflare setup prints your live URL, run `npm run connect:host`. The command authenticates to the public `/mcp`, lists its tools and calls `status` before switching this checkout’s local MCP clients to the production console. Open a new client session. The fixture example still runs in an isolated store. Removing `.magic-word/hosted.json` selects the sample inbox again.

Cloudflare serves the console and MCP on the same origin. A client supporting custom headers can connect to `https://<worker>/mcp` with `Authorization: Bearer <MAGICWORD_MCP_TOKEN>`. The installer generates the token in the private `.env` and stores it as a Worker secret. For an existing deployment, rerun setup to generate and install the token. Configure the OAuth issuer, owner and signing keys described below for OAuth-only clients.

## Remote clients and ChatGPT

For Node or Docker, run the gateway beside the backend or on another host with access to it. It listens on loopback port 8792. Expose only the TLS reverse proxy. Configure:

| Setting | Value |
|---|---|
| `MAGICWORD_URL`, `MAGICWORD_PASSWORD_FILE` | Console origin and backend owner credential |
| `MAGICWORD_MCP_PUBLIC_URL` | Full public endpoint, e.g. `https://mcp.example.org/mcp` |
| `MAGICWORD_OAUTH_ISSUER`, `MAGICWORD_OAUTH_JWKS` | Your existing OAuth/OIDC authorization server's HTTPS issuer and signing-key endpoint |
| `MAGICWORD_OAUTH_SUBJECT` | Exact owner subject ID at that issuer |
| `MAGICWORD_MCP_PORT` | Optional loopback port, default 8792 |

Configure the issuer to mint expiring RS256 or ES256 access tokens targeted at the **full public MCP URL**, with the owner as subject. Grant `magic-word.read` for reads and both `magic-word.read magic-word.write` for writes. Configure the client registration and its redirect URI at the issuer, with PKCE support. The gateway publishes protected-resource metadata at `/.well-known/oauth-protected-resource/mcp`. Route that path and `/mcp` to the gateway. Start it with `node --env-file=/absolute/path/to/private.env mcp/http.mjs`.

In a ChatGPT workspace that supports custom MCP apps, enter the public HTTPS MCP URL and select OAuth. Complete consent at your issuer. Other remote MCP clients can use the same server if they support Streamable HTTP and a compatible authentication method. The Grok API supports remote MCP. An Antigravity IDE installation with a custom MCP server editor can use the local entry above. Instructions for these clients follow below. [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) · [ChatGPT app authentication](https://developers.openai.com/apps-sdk/build/auth/)

For a client that can supply a static Authorization header, the alternate gateway mode accepts a separately generated `MAGICWORD_MCP_TOKEN` of at least 32 characters. Keep it separate from the backend password. OAuth mode disables static-token fallback. No public endpoint is opened by installation.

## What agents can do

- Inspect templates and edit the full Instagram graph. Create, rename, duplicate, publish, toggle, trash, restore or purge a flow. Manage folders and bulk moves. Simulate a comment match without sending.
- Read comments, threads, tags, fields, metrics, reached audiences, connection health, preferences and pending deletion requests. Page through large results.
- Reply, react, tag, pause, resume, manage contact fields, set account/individual AI behavior, edit learned answers and update Instagram conversation starters or the menu.
- Set a private keyword reply for a particular Facebook Page post, and inspect provider receipts in the Facebook comments inbox.
- Configure and inspect keyword rules for Telegram, Messenger and WhatsApp. Review their text inboxes and send eligible manual replies using a stable request ID.

Use `tools/list` for the current names, argument schemas and effect annotations. A tool that can publish, send or erase content requires explicit intent. Credentials, provider account consent, infrastructure provisioning and access review stay with the operator. The SDK acceptance suite covers stdio and authenticated HTTP. Live ChatGPT consent and named third-party client UIs require their own installation tests.


## Client-specific setup

| Client | What to give it | First check |
|---|---|---|
| Claude Code and Codex | Give the agent the repository URL and ask for setup. The installer registers local stdio. | Open a fresh session and ask for Magic Word status. |
| Cursor | Run `npm run setup:ai -- --client cursor`. The installer adds only the Magic Word entry to the user MCP config. | Enable the server in MCP settings and call `status`. [Cursor MCP](https://cursor.com/docs/mcp) |
| Gemini CLI | Run `npm run setup:ai -- --client gemini`. The installer adds the same local server to Gemini user settings. | Open Gemini CLI, inspect the server with `/mcp` and ask for status. [Gemini MCP](https://geminicli.com/docs/tools/mcp-server/) |
| Google Antigravity | Run `npm run setup:ai -- --client antigravity`. The app, IDE and CLI share the global MCP config. | Run `agy mcp list` or refresh the app’s tool list. Request Magic Word status. [Antigravity MCP](https://antigravity.google/docs/mcp) |
| Grok Build on your computer | Run `npm run setup:ai -- --client grok-build`. Grok Build reads the same local MCP configuration as Cursor. | Run `grok mcp list-tools magic-word` or open the editor’s MCP settings. [Grok Build MCP](https://docs.grok.com/build/agents-window/mcp) |
| ChatGPT | Configure a custom MCP app with the public HTTPS URL and owner OAuth described above. Availability depends on workspace settings. | Complete OAuth and call `status`. |
| Grok via the xAI API | Add a remote MCP object to the Responses API request's `tools`. Set `type` to `mcp`, `server_url` to your public `/mcp` endpoint and `server_label` to `magic_word`. Supply a private `headers.Authorization` bearer value at runtime. | Start with `allowed_tools: ["status"]` and inspect the result. The model API and remote host may incur costs. [xAI remote MCP](https://docs.x.ai/developers/tools/remote-mcp) |

The acceptance suite uses the official MCP client over both transports. Each hosted assistant still needs its own account, authorization flow and connection test.

An assistant with terminal access can also operate an installed Cloudflare deployment directly from the checkout. Run `node scripts/fc.mjs list` to find a flow and `node scripts/fc.mjs show ID` to read its draft, keyword, destination and counts. The hosted installer stores the owner credentials locally. Keep them there. These commands operate the Magic Word account; automations saved in Meta Business Suite are managed in its browser interface.

## Shell access to MCP tools

An agent with a terminal can use every tool its local MCP connection exposes. Run the following from the checkout. The CLI prints the result to standard output and returns a nonzero exit code on errors. Its tool list follows the selected account and read-only settings.

```sh
npm run --silent agent -- list
npm run --silent agent -- describe instagram_campaign_preview
npm run --silent agent -- call status
npm run --silent agent -- call channel_connections
npm run --silent agent -- call get_flow '{"id":1}'
```

Use `call TOOL -` to read a JSON object from standard input. A text-only chat needs a connected MCP client or an authorized terminal to take actions.

## Instagram comment, button and link

1. Run `npm run instagram -- simulate`, or call `instagram_campaign_simulate` through local MCP. The fixture checks that a matching comment gets an attached button and the matching response gets one link. It makes zero external requests.
2. Call `instagram_campaign_capabilities` to see what this connection can do. For an always-on campaign with signed Meta webhooks, use the hosted flow editor or its MCP tools. Connect the trigger to a message with a reply button, then connect that button directly to the message with your HTTPS link. With no delay node between them, Magic Word processes the response as it arrives.
3. For the local connector, deploy your console and run `npm run connect:host -- --composio` using the owner’s authorized Instagram connection. Keep the hosted flow disabled. Create a comment-triggered draft with a primary keyword, optional `trigger.aliases`, one opening reply button, and one final message. The final message can have one website button or include one HTTPS link in its text. Include the button label in the opener so people on Instagram Web can type it. Use `instagram_live_media` to find the intended reel’s numeric media ID and `list_flows` to find the draft.
4. Preview the reel and flow. Check the displayed owner, permalink, keyword, aliases, match mode, opening, label and final destination. Save the returned `pin`, which identifies this version of the draft. Obtain the owner’s approval for the reel, offer and active window and check for an overlapping rule in Meta Business Suite or another service.
5. Start that selection, then keep the foreground listener running on the machine with the Instagram connection. It sends the opening as a private reply to the comment and the link only after the recipient’s matching response. The listener normally checks an idle reel about every 30 seconds. It checks for new taps more often just after an opening, then less often as it ages to preserve the request budget. A stopped machine cannot poll. Use the signed webhook route for sustained high-volume traffic.

For example, set `trigger.keyword` to `CATALOG` and `trigger.aliases` to `["catalogue", "catlog", "print list"]`. The local runner keeps a lone keyword case-insensitive and exact across the whole comment. With aliases or comma-separated keywords, a complete word or phrase can appear in a longer comment. “Print list, please” matches and “cataloging” does not. List the typos you want to accept. The preview pin includes the alias list, so editing it requires a new preview and approval. A comment that qualifies for two active offers on the reel is skipped.

For a direct website button, put the destination in the final message's `buttons` array. For example, use `{"id":"catalog","title":"View catalog","url":"https://example.org/catalog","direct":true}` and set the bubble text to `Your catalog is ready.` The hosted editor calls this option **Open website directly**. Instagram receives the destination in its native website button. Click counts are unavailable for direct links. The runner preview returns the final node ID, button ID, title, and destination. A website-button refusal is recorded without resending the link as plain text.

The shell commands below use variables for the reel ID, flow ID, preview pin and an end time with a timezone. The last two commands authorize real deliveries.

```sh
npm run instagram -- preview --reel "$REEL" --flow "$FLOW"
npm run instagram -- start --reel "$REEL" --flow "$FLOW" --pin "$PIN" --start now --end "$END" --overlap-off --confirm
npm run instagram -- follow --reel "$REEL" --flow "$FLOW" --confirm
```

An MCP client uses `instagram_campaign_preview`, `instagram_campaign_start` and repeated `instagram_campaign_watch` calls during the approved window. `instagram_campaign_status` reports accepted sends and timings. `instagram_campaign_stop` ends the selection. The CLI provides the same `status` and `stop` commands. Delivery time depends on provider latency, traffic and rate limits. A provider acceptance timestamp measures a different event from the message appearing on a phone.

### Remote MCP access to the connector

For a client that only speaks HTTPS MCP, run the [Node gateway](#remote-clients-and-chatgpt) **on the machine with the authorized connection**. Set `MAGICWORD_INSTAGRAM_RUNNER=1` for the gateway, configure the HTTPS proxy and owner authentication, then start `npm run mcp:http`. It uses the private hosted profile selected by `connect:host`. Set `MAGICWORD_HOSTED_PROFILE` if you keep it in another location. Use the same private `MAGICWORD_RUNNER_DIR` for the CLI, stdio and the gateway if you override its default. The owner’s provider credentials stay on that machine.

From the remote client, call `instagram_campaign_capabilities`, preview the reel and verify its permalink. A read-only credential permits inspection. A write-authorized connection can start, watch and stop a campaign. Cloudflare’s built-in HTTPS MCP controls its native webhook flows and reports when the optional listener needs an owner-operated gateway.

### Inbound Instagram DMs with website buttons

A viewer can send a keyword in Instagram Direct and receive one message with up to three labeled website buttons. Meta's Instagram API accepts a button template with a `web_url` for each destination. Put the URL in the button and keep the message body free of links. [Meta's Instagram templates](https://www.postman.com/meta/instagram/folder/rl2amj3/templates)

For continuous delivery, use the hosted Instagram integration once your app has the required messaging access and signed webhook subscription. The owner-operated connector can also serve incoming DM keywords during a bounded foreground session. To use it:

1. Connect your hosted profile and authorized Instagram account with `npm run connect:host -- --composio`. Create a disabled DM-triggered draft for each offer. Connect its explicit keyword and optional aliases directly to one message bubble. Give each website button a title of at most 20 characters, an HTTPS destination and `direct: true`. The body can contain up to 640 characters. The host’s exact `/youtube/latest` destination is resolved to the verified channel’s current YouTube watch URL before delivery.
2. Preview all the offers that share this inbox together. Check the owner, keywords, text and actual destinations. Save the returned pin.
3. For just the keywords you intend to switch, open Meta Business Suite → Inbox → Automations. Turn off the overlapping rule, reload and confirm its setting. Check any other messaging service connected to this Instagram account. Leave these Magic Word drafts disabled while using the local connector. A change to the selected offer requires another preview.
4. For a live test, pass a consenting viewer’s Instagram-scoped ID and username in `recipient`. By default the viewer should send the keyword after the watch starts. A named tester can also use `since` with the approved ISO timestamp of a recent interaction inside the 24-hour messaging window. Have the viewer check that the button opens the intended destination on Instagram. The provider receipt confirms acceptance.
5. For an approved account-wide session, omit `recipient` and `since`. Only new inbound activity from the start of this call is eligible. The call stops at its deadline, a traffic limit, cancellation or uncertain delivery. There is no background listener between calls.

```sh
npm run --silent agent -- call instagram_dm_buttons_preview '{"flows":[3,4]}'
npm run --silent agent -- call instagram_dm_buttons_watch '{"flows":[3,4],"pin":"REPLACE_WITH_PREVIEW_PIN","recipient":{"id":"123456789","username":"your_tester"},"overlap_off":true,"confirm":true,"seconds":60,"max_reads":30,"max_sends":1}'
```

A watch checks the newest message in each updated one-to-one conversation. It skips conflicting offers, conversations assigned to another app, and participants waiting for a comment-flow response. A later message can supersede an incoming keyword. The owner’s private ledger prevents another attempt for the same incoming message, including after a restart or an uncertain send. Each watch is limited to five minutes, 120 provider reads and 20 sends, with a shared hourly request budget. The read-only MCP profile exposes preview. A selected local profile with write access also exposes watch. [Meta's Conversation reference](https://developers.facebook.com/docs/graph-api/reference/conversation)

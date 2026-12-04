# SETUP.md: from this folder to a live Magic Word

For an Instagram keyword and a first private reply, check Business Suite first. For Magic Word’s flow editor, MCP tools and delivery records, follow the Cloudflare setup below. To connect an AI client, start with [the agent setup instructions](AGENTS.md).

## Instagram keyword replies in Meta Business Suite

1. Open [Meta Business Suite](https://business.facebook.com/) and use its asset picker to select the combined **Facebook Page and linked Instagram profile**. Confirm the intended Instagram handle.
2. Go to **Inbox → Automations → Comment to message**. Availability depends on the selected assets and account. If it is absent after checking the Page connection, continue with the hosted setup below.
3. Choose **Instagram**, clear **Messenger**, and turn off the optional public reply for a private-only campaign. Enter the keyword and first private message, including the exact destination link. Check other active rules for the same keyword and audience in Business Suite, Magic Word and any connected messaging tool.
4. Use a unique test keyword for initial setup. Saving an edit can turn an existing disabled rule **on** while its editor still shows **off**. After every save, reload the Automations **list** and check its switch. If it turned on unexpectedly, turn it off in the list immediately and reload to verify. Reopen the rule and check the saved channel, keyword, message and link. Make edits to common campaign keywords only while someone can verify the list immediately.
5. With approval, enable the test rule and have a consenting second Instagram account comment the unique keyword on an eligible post. Confirm that one private reply arrives with the intended link. Turn the test rule off and verify the list switch. Enable the actual campaign only after the owner approves its keyword, message and audience.

Business Suite runs and manages this rule directly. It needs no Meta developer enrollment, API key or Cloudflare Worker. Native deliveries bypass the Magic Word webhook and do not appear in its metrics. Keep only one overlapping rule active.

For an attached reply button that sends a second DM, follow the [Instagram button setup](docs/MCP.md#instagram-comment-button-and-link). The local connector can use a hosted console while the owner’s own Meta developer app is pending.

## Host Magic Word on Cloudflare

**If you're a person:** you don't need this page. Run `npm run setup` and follow it. The README has the short version.

**If you're Claude (or another coding agent):** the user said "set this up". This page is your runbook. Assume they have never used a terminal: explain each step in plain words and use the browser for the dashboard settings. The owner can complete any sign-in, private secret entry or consent prompt. One thing at a time. Tick steps off in chat as they land.

## Rules

- **`npm run setup` does the work.** Don't run wrangler commands by hand, don't edit `wrangler.jsonc` or `src/brand.ts` (they are built from `templates/` and `magic-word.config.json`), and don't re-implement its steps. If it stops, it says why and what to do; fix that and run it again. It always continues where it left off.
- **Secrets never go in chat.** The user pastes them into `.env` themselves. Never `cat .env`, never read `MY-SETUP.md` aloud (it holds their console password): tell the user to open it.
- **Never use `--replace`** unless the user says the existing Worker is an old Magic Word of theirs.
- For noninteractive use, pass the answers as flags (below). Run by an agent, it never asks: it pauses, prints what it needs, and exits.

## 0. Before you start

Check, and help with whatever is missing:

- `node -v` is 22 or newer. If not: nodejs.org, the LTS installer, then reopen the terminal.
- They have an **Instagram professional account** (Business or Creator). In the Instagram app: Settings → Account type and tools → Switch to professional account. Free.
- They have a **Facebook account** they can log in to (for Meta's developer site).
- A **Cloudflare account** is created during setup if they don't have one. Free to start.

## 1. Three answers

Ask, one at a time:

1. Their Instagram username.
2. Their name or business name. It's shown on the privacy page Meta requires.
3. A contact email. Also shown on that page, so one they're fine with being public.

Optional: their website, and one link their DMs should be able to send (a site, shop or community). Without one, setup uses their Instagram profile, and they can change it later in the console's Settings.

## 2. Run setup

```bash
npm run setup -- --handle=<username> --business="<name>" --email=<email>
```

Add `--website=<site>` and `--link=<https link>` if they gave them.

A browser tab opens for Cloudflare: tell them to sign in (or create a free account) and click **Allow**. Then setup creates the database and queue, builds the tables, makes their passwords, puts Magic Word live, and writes `MY-SETUP.md`. It pauses at "Waiting on the Meta app".

If it pauses earlier:

- **More than one Cloudflare account**: it lists them. Ask which, run again with `--account=<id>`.
- **No workers.dev address yet** (brand-new Cloudflare accounts): they pick a subdomain once at dash.cloudflare.com → Workers & Pages. Then run setup again.
- **A Worker with this name already exists**: ask whether it's an old Magic Word of theirs. If not, run again with `--name=magic-word-2`.
- **Plan limits**: read the specific limit in Cloudflare before considering an upgrade. Continue on the free allocation when it supports the workload.

## 3. Configure the Meta app

Use the owner's signed-in browser when available. Open [Meta's app dashboard](https://developers.facebook.com/apps/), confirm the owner and look for an existing app for this installation. Check the login option that Meta shows in the Instagram use case.

### Unified Login

1. Create or open the app for **Manage messaging & content on Instagram**. Select the business portfolio that owns the Instagram professional account. In Business settings, check that the account is linked to a Facebook Page in that portfolio.
2. Customize the Instagram use case. Under **API setup with Unified login**, create a configuration from the template and save its numeric Configuration ID. Register the exact HTTPS redirect URI `<url>/auth/callback`.
3. Enable `business_management` and `pages_show_list` in Permissions and features. In Facebook Login for Business → Configurations, select Pages and include both permissions plus `instagram_basic`, `instagram_manage_messages` and `instagram_manage_comments`.
4. Under App settings → Basic, use the Worker hostname as the domain, `<url>/privacy` for privacy, `<url>/terms` for terms, and `<url>/data-deletion` for data deletion. Use `<url>/deauthorize` when a deauthorization callback is available. Record the App ID. Enter the matching App secret privately in `.env` under `META_APP_SECRET`.
5. Add the Instagram account under App roles as an Instagram tester. Accept the invite in Instagram under Apps and websites → Tester invites. On the Instagram phone app, enable message access for connected tools. Complete the publishing or review steps shown for this app and its access level.
6. Run the following command, replacing both placeholders with numeric IDs.

```sh
npm run setup -- --login=unified --app-id=APP_ID --config-id=CONFIGURATION_ID
```

Setup checks the app's Instagram webhook and registers the callback if Meta permits it. If Meta requires dashboard setup, open **Configure webhooks**, select Instagram, enter `<url>/meta` and privately copy `META_VERIFY_TOKEN` from `.env`. Verify the callback and subscribe to `comments` and `messages`. The private setup sheet also lists the fields used by the other inbox features. Use a dedicated Meta app if its existing callback belongs to a different service.

### Classic Instagram Login

For an existing Meta app offering **API setup with Instagram login**, use its **Instagram app ID** and matching Instagram app secret. Set the webhook and fields in Meta, register `<url>/auth/callback`, configure the privacy and deletion URLs, and accept the Instagram tester invite. An existing installation with a saved Instagram app ID keeps this mode. For a fresh setup with an older app, run:

```sh
npm run setup -- --login=instagram --app-id=INSTAGRAM_APP_ID
```

Both modes use the private `MY-SETUP.md` for installation-specific URLs. After provisioning, `node scripts/setup.mjs instructions` refreshes that sheet locally. Keep credentials out of chat, source control and screenshots.

## 4. Connect Instagram

Open `<url>/login` on a computer and choose **Log in with Instagram**. For Unified Login, select the intended business portfolio, linked Page and Instagram account. For classic login, grant the permissions for the intended Instagram account. If already signed in as the console owner, choose **Connect Instagram**.

Run `npm run check` and verify the Instagram handle, account subscription and webhook delivery. Unified Login also checks the linked Page. A responding Worker or authenticated AI client proves hosting or client access only. Use the delivery test below before announcing a keyword.

## 5. Prove it

From a **second** Instagram account (a friend's or a spare; a message to yourself doesn't count):

1. **A DM.** Send the account a DM. It should be in the console's Inbox within seconds, and `npm run check` now shows Instagram's last delivery. Nothing arriving means step 9 (not Live) or step 5 (webhook) in almost every case.
2. **A comment automation.** In the console: Automation → New Automation → the template **Comment keyword → DM link** → pick a post, a test keyword and their link → **Publish**. Comment the keyword from the second account: the DM arrives within seconds.

Done = both worked. Show them where things are: the console address, `MY-SETUP.md`, `npm run check`, `npm run update`.

## 6. Offer the extras, one question each

- **Phone alerts** (recommended): install the free ntfy app, subscribe to a long random topic, put it in `.env` as `ALERT_TOPIC=`, run `npm run setup`.
- **Workers Paid** ($5 a month): once people message them daily. See docs/HOW-IT-WORKS.md, "What it costs to run".
- **AI replies (beta)**: docs/AI.md. When they say "help me write the AI script": interview them one short question at a time (what they sell, the price, what's inside, real member results, who buys), and ask them to paste 10 to 20 messages they really typed to people in their DMs. Build the voice from those messages, not from adjectives. Fill every `<<FILL: ...>>` in `src/prompt.ts` and `src/knowledge.ts`, keep the framework, objections and actions as written, then `npm run setup`. They add `ANTHROPIC_API_KEY=` to `.env` themselves.
- **Also running Manychat on this account?** Test one keyword on a controlled account first. Deactivate the equivalent rule in the old tool before activating the new one. Check Meta conversation routing and inspect the actual receipt.
- **Past conversations**: `scripts/backfill.mjs` imports DM history (CLAUDE.md, Lab Notes). 90 days is plenty.

## Use the hosted account from your AI

Once setup reports a public Worker URL, run `npm run connect:host`. The command verifies an authenticated MCP call before selecting the deployment in your local AI clients. The remote endpoint is `<url>/mcp`. Keep the console password and MCP bearer in the private installer files. See [MCP setup](docs/MCP.md) and [channel connections](docs/CHANNELS.md).

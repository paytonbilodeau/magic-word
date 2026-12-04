# Magic Word releases

## 0.7.0

- Instagram offer messages can deliver a labeled website button with the owner’s direct HTTPS destination. Existing text and tracked links are still supported.
- The owner-operated Instagram connection can deliver website buttons for incoming DM keywords during an approved watch. Signed webhook deployments can handle native Instagram flows without a foreground process.

## 0.6.1

- The owner can verify a recent YouTube upload locally when the host cannot check public playback. The latest-video link directs viewers only to a verified watch page.

## 0.6.0

- Creators can group abbreviations, phrases and selected misspellings with an offer keyword. The agent setup tests aliases in a fictional inbox.
- A configured YouTube channel can provide an evergreen destination for its newest public video from the Videos tab.

## 0.5.0

- Eligible TikTok accounts can send one text DM when TikTok flags a high-intent comment on a selected owned video and the comment matches the creator’s keyword. The rule starts disabled. Activation requires TikTok Business Messaging approval, advanced account access and an enabled Comment-to-Message setting.
- AI clients and the CLI can save video-specific rules and inspect provider receipts. Magic Word verifies the signed event against the owned video and records each attempt before sending. Q&A buttons remain available for inbound DMs. [Setup and eligibility](docs/CHANNELS.md#tiktok-high-intent-comments-on-an-owned-video)

## 0.4.0

- A comment on a selected Instagram reel can open an attached reply button and deliver a link after the recipient responds. The optional local Instagram connector includes a foreground listener, a credential-free simulation and delivery timings.
- Shell clients can discover, inspect and call MCP tools. Local MCP clients and an owner-operated HTTPS gateway can control the same Instagram campaign.
- TikTok Business Messaging supports a Q&A card and one follow-up on eligible inbound keyword DMs. Each offer has its own button and destination.

## 0.3.0

- Cloudflare serves authenticated MCP and the browser console at one HTTPS origin. The installer creates an independent owner token and keeps the credential file owner-only.
- `npm run connect:host` verifies the online server before switching this checkout’s AI clients to production.
- Instagram owners can read live posts, comments and inbox activity. A local Composio connection can provide those reads while native Meta setup is pending. Both setup and reads verify the configured Instagram handle.
- YouTube supports public upload feeds and public comment reads with a restricted YouTube Data API key.
- Instagram's native webhook still requires Meta approval where applicable. TikTok Business Messaging requires its own access.

## 0.2.0

Released the local sample, production hosting instructions, authenticated MCP, Instagram flow automation and additional channel adapters. See the [release notes](https://github.com/paytonbilodeau/magic-word/releases/tag/v0.2.0).

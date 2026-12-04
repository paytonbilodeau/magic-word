# Additional channels

Instagram uses the graph editor and inbox described in the main README. The following adapters share a separate text inbox, keyword rules and outbound receipts. They accept incoming private text. Matching uses whole words or phrases, with comma-separated alternatives. Each incoming provider event is claimed once. A lost response leaves a visible unknown state. Check the provider conversation before issuing another send.

Configure secrets in the Node host's private service environment, or in Worker secrets. After changing bindings, restart or deploy your host. No automated step opens or purchases a provider account.

| Channel | Credentials and setup | Webhook |
|---|---|---|
| Telegram | Create a Bot API bot and store `TG_BOT_TOKEN`. Choose a random `TG_WEBHOOK_SECRET` and give that same value to Telegram as `secret_token` when calling `setWebhook`. Subscribe to messages. | `/hooks/telegram` |
| Facebook Messenger | Set `FB_PAGE_ID`, `FB_PAGE_TOKEN`, `CHANNEL_META_SECRET` (Meta app secret), and `CHANNEL_VERIFY_TOKEN` (your chosen verify token). Subscribe the intended Page to message events and obtain the required Page messaging access. | `/hooks/messenger` |
| WhatsApp Cloud API | Set `WA_PHONE_ID`, `WA_TOKEN`, `CHANNEL_META_SECRET` and `CHANNEL_VERIFY_TOKEN`. Subscribe the business account to messages and configure an eligible phone number. Messenger and WhatsApp share an app secret in this release. | `/hooks/whatsapp` |

Use `channel_connections` to check that credentials are configured. This check addresses configuration only. Use `save_channel_rule` to create a disabled rule. When ready, enable it and send a test inbound message from a separate account you control. Inspect `channel_inbox` for the incoming event and provider acceptance. For a manual reply, `reply_on_channel` requires a request UUID. Reusing the same UUID and text returns the existing receipt.

These adapters require an inbound message in the last 24 hours for outgoing manual replies. Group and bot Telegram messages, other Messenger Pages, and other WhatsApp number IDs are ignored. Media, multistep Instagram graphs, WhatsApp outbound templates, broadcasts and shared-team assignment do not run on these adapters. Provider acceptance and delivery to a phone are distinct events.

## Facebook Page comments

Subscribe the Page to feed changes and Messenger messages. Use a Page token with `pages_messaging` and the required Page subscription and read access. Standard Access is limited to app roles. Select a regular published Page post and provide its full `PAGEID_POSTID` identifier. Use `page_comment_rules` to inspect the rules and `save_page_comment_rule` to add one. A disabled rule is a draft.

A matching comment can receive one private text message, addressed to the comment ID. Magic Word suppresses additional sends to the same author on that post, suppresses webhook retries, and records expired comments. A lost provider response stays unconfirmed. Check `channel_inbox` with `channel: facebook_comments` for results. A comment by itself does not open an ordinary Messenger conversation. A private incoming message opens its 24-hour window. Page-owned posts with a known author and a matching rule are supported. Provider rules govern actual eligibility. [Meta private replies](https://developers.facebook.com/docs/messenger-platform/discovery/private-replies/) · [Page webhooks](https://developers.facebook.com/docs/graph-api/webhooks/reference/page/)

[Telegram Bot API](https://core.telegram.org/bots/api) · [Messenger Page messages](https://developers.facebook.com/docs/graph-api/reference/page/messages) · [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview)

## Instagram and YouTube reads

The native Instagram connection can read recent posts, their comments, and inbox activity directly from Meta. The tools are `instagram_live_media`, `instagram_live_comments` and `instagram_live_inbox`. The comments tool verifies that the post belongs to the connected account. Use `thread` for message history ingested by your webhook.

For YouTube, set `YOUTUBE_CHANNEL_ID` to your public channel's full UC identifier in the host environment. On Cloudflare add it to the private `.env` and rerun setup. `youtube_videos` returns recent public uploads from the official channel feed with no API key. `youtube_comments` reads public comment threads when you supply a YouTube Data API v3 key in `YOUTUBE_DATA_API_KEY`. Restrict the key to the YouTube Data API. Google's API supports public replies, but this integration currently reads threads. YouTube private messaging is outside its capabilities. [YouTube comment threads](https://developers.google.com/youtube/v3/docs/commentThreads/list) · [Google API quotas](https://developers.google.com/youtube/data/determine_quota_cost)

If you already use the Composio CLI on your computer, run `npm run connect:host -- --composio` after deploying. The command binds this checkout to the selected active Instagram and YouTube accounts. Set `COMPOSIO_BIN` to the installed executable's absolute path if the desktop client's PATH differs. When several accounts are active, specify `MAGICWORD_INSTAGRAM_CONNECTION` and/or `MAGICWORD_YOUTUBE_CONNECTION` by alias or connection ID. Magic Word verifies the selected Instagram handle against the deployment configuration. The local MCP client prefers the hosted credentials and falls back to its selected Composio account when a host credential is missing. It can read Instagram posts, inbox activity, post comments and YouTube comments through those connections. Google's project quota still applies. Remote clients use the credentials installed on the host. Composio access on the computer does not activate the hosted Instagram webhook.

### Link to the latest regular YouTube video

Set `YOUTUBE_CHANNEL_ID` on the host. Call the read-only MCP tool `youtube_latest_video` or run:

```sh
npm run --silent agent -- call youtube_latest_video
```

The result includes the title, publication time, watch URL and source channel page. Magic Word checks the public **Videos → Latest** tab and the signed-out watch page. It excludes Shorts, live streams, upcoming premieres and restricted videos. Each lookup checks up to three entries within ten seconds. If verification fails, the tool reports an error. The mixed upload feed remains available through `youtube_videos`. [YouTube’s channel tabs](https://support.google.com/youtube/thread/139221507?hl=en)

Hosts that cannot verify the channel page also check the official upload feed’s format and signed-out playback. If YouTube challenges the host, run this from a computer where the public video plays. The local MCP tool and CLI use the selected host’s existing owner credential.

```sh
npm run --silent agent -- call youtube_refresh_latest '{"confirm":true}'
```

The tool verifies the newest regular video from your computer and saves its ID on your host. The host checks the owner, publication time and current feed before accepting it. The receipt lasts seven days. New Shorts can arrive during that time. A new possible regular upload, removal from the feed, or an explicit playback restriction retires the link to that video. Refresh after publishing a regular video, or before the receipt expires. An old video that has left YouTube’s recent upload feed requires direct host verification.

For an evergreen link in a DM, use `https://YOUR-MAGIC-WORD-HOST/youtube/latest`. A successful redirect always opens the verified YouTube watch page. If no current video can be verified, the endpoint reports a temporary error. Use a separate keyword for the channel itself. Successful checks are cached for up to two minutes. Test this URL on your deployed host before adding it to a campaign.

## Keyword aliases

Instagram comment and DM graphs accept a primary `trigger.keyword` and an optional `trigger.aliases` array. In the editor, use **Keywords** for the primary or existing comma-separated list, and **Keyword aliases** for extra words, phrases or spellings. The same `aliases` field works beside `keyword` in `save_channel_rule` and `save_tiktok_comment_rule` through MCP or the CLI. Each rule accepts up to 20 aliases of 1–80 characters.

For example, a primary keyword `guide` with `["giude", "starter guide"]` matches “send GIUDE!” and “starter-guide.” It also matches “send the guide.” The words “guided” and “gude” do not match. Case and punctuation are normalized. Include any alternate spelling you want to accept. Omit the aliases field to preserve existing choices when editing a rule, or supply `[]` to clear them.

Keep aliases distinct for enabled offers in the same scope. If an alias matches more than one offer on the same eligible video or DM channel, Magic Word suppresses the automatic reply. A post-specific Instagram rule still takes priority over an account-wide rule. Adding aliases to a TikTok comment rule keeps its account, video and high-intent eligibility checks in force.

## TikTok Business Messaging

Any agent can inspect the connection and prepare a disabled offer through MCP, or use the same tools from a terminal. The tool schema gives the required fields.

```sh
npm run --silent agent -- call channel_connections
npm run --silent agent -- describe save_channel_rule
npm run --silent agent -- call channel_rules
```

If you only need native replies, open **Profile → Menu → Business suite → Message center** in the TikTok app. Eligible accounts can add **Suggested questions** with a tappable choice or **Keyword reply** for an incoming DM. TikTok reviews the copy before use. Those native settings live in TikTok. For Magic Word receipts and programmable offers, use the Business Messaging connection below. [TikTok mobile instructions](https://ads.tiktok.com/resources/help/article/how-to-set-up-auto-messages-for-business-accounts?lang=en)

An approved TikTok API for Business app can receive an ordinary text DM, match a keyword and send one text reply to that conversation. Use `channel_inbox` with `channel: tiktok` to read incoming texts and provider receipts. Use `tiktok_live_conversations` for conversation IDs and last-message times directly from the authorized business account. EU, Swiss and UK notifications omit the conversation and text, so the adapter cannot match those notifications. [TikTok webhook schema](https://business-api.tiktok.com/portal/docs/subscribe-to-business-messaging-webhook-events-via-webhooks-api/v1.3)

1. Complete TikTok's Business Messaging data security and privacy reviews. Have the owner authorize an eligible Advanced Access or Verified Business Account. Check its permissions and account eligibility before enabling a rule. [Get started](https://business-api.tiktok.com/portal/docs/business-messaging-api-get-started/v1.3)
2. Supply `TIKTOK_APP_ID`, `TIKTOK_APP_SECRET`, `TIKTOK_BUSINESS_ID` (the authorized account’s `open_id`) and the owner-authorized `TIKTOK_REFRESH_TOKEN` in the host's private environment. The Cloudflare installer accepts these names in its private `.env`. On Node or Docker, restart the host after updating its environment. Magic Word renews the one-day access token on demand and encrypts the latest token pair in its database. It checks the renewed account ID and the permission needed for the requested operation. A revoked or expired refresh grant requires owner authorization again. For a short test, an operator can supply a current `TIKTOK_ACCESS_TOKEN` alone. [TikTok authentication](https://business-api.tiktok.com/portal/docs/business-messaging-api-authentication/v1.3)
3. On a dedicated developer app, inspect the existing `DIRECT_MESSAGE` subscription and register the HTTPS callback `/hooks/tiktok`. A subscription applies to the entire app. Preserve any existing callback used by another service. If the account requires approval for DM requests, the owner may need to accept a request in TikTok before its events arrive. [TikTok webhook setup](https://business-api.tiktok.com/portal/docs/create-a-business-messaging-webhook-configuration/v1.3)
4. Save a disabled rule with a unique test keyword using `save_channel_rule`. To require a tap, set `tiktok_opening.question` (up to 40 characters), `tiktok_opening.button` (up to 20) and `reply` (the final offer or link). A matched DM receives a Q&A card. Tapping sends the button text on behalf of the user. The signed button ID unlocks that offer once in the same conversation. Each keyword can have a separate opening and link. With operator approval, enable it and have a consenting second account DM the keyword. For a button flow, verify the opening card and a single final message after the tap. Check the provider receipts in `channel_inbox` and the actual recipient inbox. Disable the test rule after verification. A provider receipt alone does not establish delivery. [Send a message](https://business-api.tiktok.com/portal/docs/send-a-message-to-a-conversation/v1.3)

Each reply requires a fresh, signed inbound event for the configured app and account, a matching enabled rule, and a message timestamp within 48 hours. Replayed message IDs cannot send twice. An ambiguous send stays unconfirmed. The adapter does not import historical message bodies. [TikTok signature verification](https://business-api.tiktok.com/portal/docs/webhook-verification/v1.3)

### TikTok high-intent comments on an owned video

An eligible account registered in the US, Vietnam, Indonesia or Thailand can send one text DM for a high-intent comment on a selected video. TikTok chooses which comments show purchase or information-seeking intent. A keyword alone cannot guarantee a DM. The account owner and commenter must be over 18. TikTok requires a top-level comment less than 48 hours old, no previous private reply to it, and no DMs with that person in the preceding 24 hours. TikTok does not disclose the commenter’s age or full cross-app inbox history to the webhook. [Business Messaging requirements and text example](https://business-api.tiktok.com/portal/docs/send-a-message-to-a-conversation/v1.3)

For an evergreen inbox campaign, ask the viewer to **DM the keyword**. To test the separate comment feature, start with a consenting adult who has not exchanged DMs with the account in the past 24 hours. Try the comment before testing a DM with that person. Check the comment’s visibility from the owner account and the message in the recipient’s inbox.

1. Complete the Business Messaging setup above. TikTok lists a Verified Business Account or an Advanced Access account with recent TikTok Messaging Ads history. The account must allow message requests from potential connections and other TikTok users. The owner’s grant must also permit profile reads and reading comments on their owned videos. Check the account’s Comment-to-Message setting in TikTok. Magic Word reads this setting during activation and before sending. [Enablement criteria](https://business-api.tiktok.com/portal/docs?id=1843697551083522) · [Account eligibility](https://business-api.tiktok.com/portal/docs/get-profile-data-of-a-tiktok-account/v1.3) · [Comment-to-Message setting](https://business-api.tiktok.com/portal/docs?id=1843697576682497)
2. Use `save_tiktok_comment_rule` with the connected `business_id`, selected numeric `video_id`, `keyword` and `reply`. The rule starts disabled. To activate, supply `enabled: true` and `confirm: true`. A person who leaves a qualifying comment after activation can receive the supplied text. Use separate keywords for offers on the same video. Multiple matches on that video suppress delivery. Reusing one word across many active videos requires extra TikTok reads because the notification omits the video ID.
3. The signed notification includes the comment ID and text. Magic Word reads that exact comment on the selected video, checks its author, text, visibility, age and top-level status, then claims the send before calling TikTok. A duplicate or uncertain send cannot dispatch again for that comment. `tiktok_comment_rules` with `view: "receipts"` shows provider acceptance, rejection or an uncertain outcome. Confirm actual delivery with a consenting test recipient. The first comment reply uses TikTok’s documented text example. Its Q&A card example is addressed to an existing conversation. [Business Messaging webhook schema](https://business-api.tiktok.com/portal/docs?id=1832190670631937) · [Read selected video comments](https://business-api.tiktok.com/gateway/docs/index?doc_id=1760232109619202)

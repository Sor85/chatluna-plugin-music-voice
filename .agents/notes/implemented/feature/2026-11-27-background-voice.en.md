# Agent Note: Plugin-side background voice delivery

Status: implemented

## Problem

On the ChatLuna V2 → OneBot → LLOneBot → QQ path, link mode had the model reply with `<audio src="remote">`. V2's outbound media step passes http(s) sources through untouched (host `packages/chat/core/src/plugins/media.ts`, `sendMedia`), so LLOneBot fetched and transcoded the file itself. With a slow source that took about 112 s. The OneBot adapter gave up on the receipt after 60 s and reply reported a partial failure, although the voice arrived later. The main reply was blocked on that send, and both the model and the user saw a false failure.

## Decision

Add a `voice` mode and make it the default:

- **Foreground:** the plugin searches and resolves the source. Once a single song is selected, it returns a pending notice (`VOICE_DELIVERY_HINT`) without calling `call.end()`, so the model still replies with text.
- **Background:**
  1. `MusicClient.download` fetches the audio once, with a 60 s timeout and a 20 MB cap.
  2. `platformVoice` transcodes it with the host's `transcodeVoice`: SILK on OneBot, the original audio elsewhere.
  3. `ctx.chat.send(route, h.audio('data:...'))` submits it. The host media step stores the data, recognises it as SILK and inlines it as `base64://` within `inlineLimit`, so LLOneBot no longer fetches the remote URL.
- **Outcomes:**
  - Failure before submission: one text link fallback.
  - After submission, empty messageIds (Koishi's `Session.send` swallows timeouts) or any non-offline error: recorded as unknown, may still arrive, never resent.
  - `ChatOfflineError`: recorded as not sent.
- **Telling the bot:** `ChatMessage.notice('music-voice', ...)` goes to the calling agent with `observe`, which records without waking it. When the host loads `background`, the work is adopted as a `notify: 'silent'` item that `background_read` and `background_stop` can reach. Without it, the work is bound to the plugin lifetime.

## Alternatives considered

- **Raise the OneBot `responseTimeout`:** does not speed anything up, and slower sends still report false failures.
- **Call `chatluna_storage` from the plugin:** the data URI is already stored and encoded by the host media step, so the extra service dependency adds nothing.
- **Let the host transcode:** transcoding in the plugin separates a transcode failure, which gets a fallback, from an unknown outcome after submission.
- **`notify: 'next'` or `'wake'`:** each adds another model turn. The user chose silent recording.
- **End the model loop:** the bot would stay quiet until the voice lands, so the loop is not ended.

## Consequences

- New runtime peers: `@chatluna/chat` (for `ChatOfflineError`), `@chatluna/message`, `@chatluna/transform`, plus the optional `background` service.
- False failures are removed only on the plugin path. Host reply and OneBot receipt semantics are unchanged.
- A transcoded clip above the host `inlineLimit` (5 MB by default) reaches the adapter via publicUrl or `file://`. Cross-container deployments need a public URL.
- OneBot field acceptance is still pending. It covers three cases: a single voice bubble arrives; a slow source falls back exactly once; a late success after a receipt timeout is not resent.

## Addendum: download throttling (2026-11-30)

OneBot sandbox acceptance (LLBot) reproduced the slow-source fallback. NetEase's CDN allows about 30KB/s per connection, so a 7.4MB song needs about 4 minutes on one connection and hit the 60 s timeout, which sent the link fallback. Some Meting sources also returned lossless files of about 40MB, above the 20MB cap.

Fix:
- Downloads now probe the size with a one-byte Range request, then fetch parallel ranges (at most 32, each at least 256KB). The timeout is now 90 s.
- Sources above the cap are skipped while resolving.
- The host's `ctx.http` queued the parallel ranges on one connection at runtime, so audio requests now use `stream-fetch.ts`, which gives each range its own node:http(s) socket.

After the fix, the same song downloaded in 13.1 s, transcoded in 2 s and arrived as one voice message.

The host snapshot from the same period made `isVoiceIn` async; the plugin now awaits it.

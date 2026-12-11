# Lyrics Overlay for YouTube

A Chrome extension that adds a lyrics button to the YouTube player. It finds the lyrics for the video and shows them over the right side of the picture on a translucent gradient, following playback line by line (word by word where the data exists).

The interface follows the browser's language: English, Traditional Chinese, Japanese and Korean are included, and every other language gets English.

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.
4. Reload any YouTube tab that was already open.

The settings page opens after installation. The extension's toolbar icon opens it again.

## Use

- The leftmost button on the right side of the control bar (three bars and a note) turns the lyrics on and off. A red bar under it means on.
- Click a line to jump to it.
- `−` / `+` shift the lyric timing by 0.25 s. Music videos often have a longer intro than the album track; use these when every line is early or late. Click the number to reset. The offset is remembered per video.
- The magnifier picks another version of the lyrics or searches for `Artist - Title`.
- Scroll the lyrics with the mouse wheel; auto-follow resumes after 4 seconds.
- Lyrics stay on across videos (playlists, autoplay) and reload for each one.
- Works in theater mode. The miniplayer is too small, so the overlay hides there.

## Where the lyrics come from

[LRCLIB](https://lrclib.net), a free lyrics database with timestamps that needs no API key. The extension works with LRCLIB alone.

1. Rules split the video title into artist and track (`Artist - Track (Official Video)`, `Artist【Track】`, `Artist「Track」MV`, and similar shapes).
2. LRCLIB is searched, and the results are scored by track name, artist and video length.
3. If nothing fits and an AI service is set up, the AI turns the title into `{ artist, title, alternates }` and the search runs again.

The AI only identifies the song. It is never asked for lyrics: models misquote them and cannot supply timestamps.

## AI settings (optional)

| Service | Request | Default model |
| --- | --- | --- |
| Claude | Messages API with `output_config.format` (JSON Schema) | `claude-haiku-5-5` |
| OpenAI | Chat Completions with `response_format: json_schema` (strict) | `gpt-5-mini` |
| Custom | Any OpenAI-compatible (`POST {URL}/chat/completions`) or Claude-compatible (`POST {URL}/messages`) endpoint | none |

- The model field lists the models your key can use, fetched from the service's `GET /models`.
- A custom endpoint takes a base URL (for example `https://openrouter.ai/api/v1` or `http://localhost:11434/v1`), an optional API key and a model name. It gets a plain request without vendor-only parameters, and the reply is parsed leniently, because compatible servers differ in what they accept.
- When you save a custom URL, Chrome asks for permission to reach that host. Endpoints that send CORS headers also work if you decline.
- **Test connection** makes one real call with a sample title.
- The prompt and the schema are in `lib/ai.js`.

API keys are stored in `chrome.storage.local`, readable only by the extension's service worker and settings page, and are sent only to the service you selected. Scripts inside the YouTube page cannot read them.

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | Extension manifest (Manifest V3) |
| `_locales/*/messages.json` | Interface text: `en`, `zh_TW`, `ja`, `ko` |
| `i18n.js` | Message lookup shared by the content script and the settings page |
| `content.js`, `content.css` | Player button, lyrics overlay, sync loop |
| `background.js` | Service worker: lookup flow, cache, all network calls |
| `lib/title.js` | Video-title parsing rules and search queries |
| `lib/lrclib.js` | LRCLIB client and result scoring |
| `lib/lyrics.js` | LRC and word-timing parsers |
| `lib/ai.js` | AI requests, prompt, JSON Schema, model list |
| `lib/settings.js` | Stored settings and their defaults |
| `options.html`, `options.js`, `options.css` | Settings page |
| `store-assets/` | Chrome Web Store listing: `store-listing.html` (copy-ready fields) and `render.mjs` (screenshots and promo tiles into `out/`). Not packaged |
| `PRIVACY.md` | Privacy policy linked from the store listing |

After changing code, press the reload button on the extension's card in `chrome://extensions`, then reload the YouTube tab.

To add a language, copy `_locales/en` to `_locales/<code>` and translate the `message` values.

## Release

Run the **Release** workflow on GitHub (Actions → Release → Run workflow) with a version such as `1.0.1`. It writes the version into `manifest.json`, commits and tags `v1.0.1`, and attaches `yt-lyrics-overlay-v1.0.1.zip` to a GitHub Release. That zip holds only the runtime files and is the package to upload to the Chrome Web Store.

## Known limits

- Only watch pages on `www.youtube.com`: no YouTube Music, Shorts or embedded players.
- A song LRCLIB does not have gets no lyrics. A song with plain-text lyrics only is shown as a scrolling sheet without sync.
- Some Chinese lyrics exist only in Simplified Chinese. The settings page can prefer Traditional versions; it does not convert between the two.
- If YouTube changes the control bar's structure, `ensureButton()` in `content.js` may need adjusting.

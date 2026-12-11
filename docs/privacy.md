# Privacy Policy — Lyrics Overlay for YouTube

Effective date: 2026-12-11

Lyrics Overlay for YouTube is a browser extension that shows the lyrics of the song playing in a YouTube video. The developer runs no server and receives no data from the extension. There are no accounts, no ads, no analytics and no tracking.

## What the extension handles

| Data | Where it goes | Why |
| --- | --- | --- |
| Title, channel name and length of the video you are watching | Read on the YouTube page when you open the lyrics panel | To work out which song is playing |
| Search terms made from that title and channel name, and the id of the lyrics you pick | Sent to [LRCLIB](https://lrclib.net), a public lyrics database | To find and download the lyrics |
| Title, channel name and length of the video | Sent to the AI service you configured, only if you turned the AI option on | To turn a hard-to-parse title into an artist and a song name |
| API key and endpoint URL you typed in the settings | Stored in the extension's local storage in your browser; sent only to the service the key belongs to | To call the AI service on your behalf |
| Settings, lyrics of the last 60 videos, and your timing offsets | Stored in the extension's local storage in your browser | To keep your preferences and avoid repeated lookups |

Nothing is looked up before you open the lyrics panel. The AI option is off by default.

## Third parties

Requests go directly from your browser to these services, which handle them under their own policies:

- LRCLIB — https://lrclib.net
- Anthropic (Claude API), if you chose it — https://www.anthropic.com/legal/privacy
- OpenAI, if you chose it — https://openai.com/policies/privacy-policy
- A custom endpoint, if you entered one. The extension asks the browser for access to that single host when you save its URL.

Like any web request, these requests reveal your IP address to the service that receives them.

## What the extension does not do

- It does not sell or transfer your data to anyone other than the services listed above, and only to provide the lyrics feature.
- It does not use data for advertising, profiling or credit decisions.
- It does not read your browsing history, and it runs only on `www.youtube.com`.
- API keys are kept in storage that web pages, including YouTube, cannot read.

## Removing your data

Use "Clear cache" in the settings to delete saved lyrics and offsets. Removing the extension deletes everything it stored, including API keys.

## Changes and contact

Changes to this policy are published on this page. Questions: https://github.com/Dopiz/yt-lyrics-overlay/issues

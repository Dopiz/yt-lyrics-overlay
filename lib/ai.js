// Optional AI step: turn a messy video title into clean { artist, title } guesses so the
// lyrics database can be searched. The model identifies the song; it is never asked to
// write lyrics (models misremember them and cannot supply timestamps).
//
// Two wire formats are spoken: OpenAI Chat Completions and Claude Messages. The vendors'
// own APIs also get a JSON Schema, so the reply always parses. A custom endpoint gets the
// plainest request its format allows, because compatible servers differ in what they accept.
// Requests must finish inside Chrome's 30 s limit for service-worker fetches.

import { appError } from './error.js';

const TIMEOUT_MS = 28000;
const CLAUDE_API_VERSION = '2026-10-21';

const NAME_PAIR = {
  type: 'object',
  properties: { artist: { type: 'string' }, title: { type: 'string' } },
  required: ['artist', 'title'],
  additionalProperties: false,
};

const SONG_SCHEMA = {
  type: 'object',
  properties: {
    is_song: { type: 'boolean' },
    ...NAME_PAIR.properties,
    alternates: { type: 'array', items: NAME_PAIR },
  },
  required: ['is_song', 'artist', 'title', 'alternates'],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `You identify which song a YouTube video is, so the result can be looked up in a lyrics database (LRCLIB, which is indexed by the track and artist names that streaming services such as Spotify and Apple Music use).

You receive the video title, the channel name and the video length. Work out the song's canonical track name and its primary artist.

Guidelines:
- Remove everything that is not part of the track name: "Official Video", "MV", "Lyric Video", "Audio", "4K", "HD", "Live", "Remastered", subtitle or translation notes, drama, film or anime names, hashtags, and featured-artist credits.
- "artist" is the primary performing artist of the recording in the video. The channel name is a hint, not the answer: label channels, "- Topic" channels, VEVO channels and lyric-video uploaders are usually not the artist.
- Titles are often "Artist - Track", but can also be "Track - Artist", "Artist「Track」", "Artist《Track》", "Artist【Track】" or "Artist [ Track ]". Use what you know about the artist and the song to decide which part is which.
- Write names in the script the artist officially releases under (for example 周杰倫 / 晴天, YOASOBI / アイドル, 아이유 / 좋은 날). Do not translate or romanize the main "artist" and "title" fields.
- "alternates" holds up to 3 other spellings the database might use: an official romanized or English name, the Simplified or Traditional Chinese variant, or, for a cover, the original artist with the same track name. Leave it empty when there is nothing useful to add.
- For a cover, "artist" is the covering performer and the first alternate is the original artist.
- Set "is_song" to false, with empty strings for "artist" and "title", when the video is not a single song (a podcast, a vlog, a full album, a multi-song mix, a tutorial) or when the title and channel do not tell you which song it is. Do not guess a well-known song.

Return only a JSON object of this shape, with no other text:
{"is_song": boolean, "artist": string, "title": string, "alternates": [{"artist": string, "title": string}]}`;

function userPrompt({ title, channel, duration }) {
  const length = duration ? `${Math.floor(duration / 60)}:${String(Math.round(duration % 60)).padStart(2, '0')}` : 'unknown';
  return `Video title: ${JSON.stringify(title)}\nChannel: ${JSON.stringify(channel)}\nLength: ${length}`;
}

function authHeaders({ format, key }) {
  if (format === 'openai') return key ? { authorization: `Bearer ${key}` } : {};
  return {
    ...(key && { 'x-api-key': key }),
    'anthropic-version': CLAUDE_API_VERSION,
    // Required for calls that carry a browser Origin header, as extension requests do.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
}

const HTTP_ERRORS = { 401: 'ai_auth', 403: 'ai_auth', 404: 'ai_model', 429: 'ai_rate' };

/** GET without a body, POST with one. Failures become coded errors the UI can translate. */
async function request(ai, path, body) {
  let res;
  try {
    res = await fetch(ai.baseUrl + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body && { 'content-type': 'application/json' }), ...authHeaders(ai) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw appError(err.name === 'TimeoutError' ? 'ai_timeout' : 'ai_network', new URL(ai.baseUrl).host);
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  const code = HTTP_ERRORS[res.status] ?? (res.status >= 500 ? 'ai_server' : 'ai_rejected');
  // The server's own message can echo parts of the key, so it travels as a note, not as detail.
  throw appError(code, String(res.status), String(data?.error?.message ?? '').slice(0, 200));
}

async function askOpenAI(ai, video) {
  const data = await request(ai, '/chat/completions', {
    model: ai.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt(video) },
    ],
    ...(ai.native && {
      response_format: { type: 'json_schema', json_schema: { name: 'song_identification', strict: true, schema: SONG_SCHEMA } },
      max_completion_tokens: 4000,
    }),
  });
  const { message, finish_reason } = data.choices[0];
  if (message.refusal) throw appError('ai_refusal');
  if (finish_reason === 'length') throw appError('ai_truncated');
  return message.content;
}

// `output_config.effort` exists on Claude Opus 4.5 and on every model from the 4.6 generation on.
const supportsEffort = (model) => /^claude-(?:opus-4-5|[a-z]+-(?:[5-9]|4-[6-9]))/.test(model);

async function askClaude(ai, video) {
  const data = await request(ai, '/messages', {
    model: ai.model,
    max_tokens: ai.native ? 16000 : 4096,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userPrompt(video) }],
    ...(ai.native && {
      output_config: {
        format: { type: 'json_schema', schema: SONG_SCHEMA },
        ...(supportsEffort(ai.model) && { effort: 'low' }),
      },
    }),
  });
  if (data.stop_reason === 'refusal') throw appError('ai_refusal');
  if (data.stop_reason === 'max_tokens') throw appError('ai_truncated');
  return data.content.find((block) => block.type === 'text').text;
}

const ASK = { openai: askOpenAI, anthropic: askClaude };

/** A reply in a shape this code does not know is one coded error, not a stray TypeError. */
const coded = (err) => (err.code ? err : appError('ai_bad_reply'));

/** Bounds what a model reply can put into a search query. */
const namePair = ({ artist, title }) => ({ artist: String(artist ?? '').trim().slice(0, 200), title: String(title ?? '').trim().slice(0, 200) });

/**
 * @param ai    { format: 'openai'|'anthropic', baseUrl, key, model, native }
 * @param video { title, channel, duration }
 * @returns ranked guesses [{ artist, title }, ...alternates], or null when the video is not a single song
 */
export async function identifySong(ai, video) {
  try {
    const text = await ASK[ai.format](ai, video);
    // A server that ignores the schema may wrap the object in prose or a code fence.
    const song = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const guesses = [song, ...(song.alternates ?? []).slice(0, 3)].map(namePair).filter((guess) => guess.title);
    return song.is_song !== false && guesses.length ? guesses : null;
  } catch (err) {
    throw coded(err);
  }
}

// /models also lists models that cannot hold a chat; hide the obvious ones.
const NOT_CHAT = /embed|whisper|tts|dall-e|image|audio|realtime|moderation|transcri|sora|babbage|davinci|rerank/i;

/** Model ids the endpoint offers to this key, sorted. Both API formats serve GET /models with { data: [{ id }] }. */
export async function listModels(ai) {
  try {
    const { data } = await request(ai, '/models?limit=1000');
    return data.map((model) => model.id).filter((id) => !NOT_CHAT.test(id)).sort();
  } catch (err) {
    throw coded(err);
  }
}

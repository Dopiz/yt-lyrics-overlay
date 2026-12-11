// Service worker: every network call (LRCLIB and the AI service) happens here, so API keys
// never enter the youtube.com page and the content script only sees finished lyrics.
// Replies carry data and error codes only; the UI layers own all user-facing text.

import { identifySong, listModels } from './lib/ai.js';
import { appError } from './lib/error.js';
import { createSearch, getLyricsById } from './lib/lrclib.js';
import { toLyrics } from './lib/lyrics.js';
import { activeAi, aiEndpoint, getSettings } from './lib/settings.js';
import { buildQueries, guessSong } from './lib/title.js';

// Keep stored API keys out of reach of content scripts (which share a process with the page).
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

// ---- cache: one stored result per video, oldest evicted first ---------------

const CACHE_LIMIT = 60;
const CACHE_INDEX = 'cacheIndex';
const cacheKey = (videoId) => `lyr:${videoId}`;

async function readCache(videoId) {
  const key = cacheKey(videoId);
  return (await chrome.storage.local.get(key))[key] ?? null;
}

// Cache updates are read-modify-write on the index, so they run one at a time.
let cacheQueue = Promise.resolve();
const queued = (task) => (cacheQueue = cacheQueue.then(task, task));

async function storeEntry(videoId, result) {
  const stored = await chrome.storage.local.get({ [CACHE_INDEX]: [] });
  const index = [...stored[CACHE_INDEX].filter((id) => id !== videoId), videoId];
  const evicted = index.splice(0, Math.max(0, index.length - CACHE_LIMIT));
  await chrome.storage.local.remove(evicted.map(cacheKey));
  await chrome.storage.local.set({ [cacheKey(videoId)]: result, [CACHE_INDEX]: index });
  return result;
}

const writeCache = (videoId, result) => queued(() => storeEntry(videoId, result));

const clearCache = () =>
  queued(async () => {
    const entries = Object.keys(await chrome.storage.local.get(null)).filter((key) => key.startsWith('lyr:'));
    await chrome.storage.local.remove([...entries, CACHE_INDEX]);
    return { status: 'ok', removed: entries.length };
  });

// A page script can make YouTube navigate, and every new video may cost one AI call: cap the spend.
const AI_CALLS_PER_MINUTE = 10;
let aiCallTimes = [];

function countAiCall() {
  const now = Date.now();
  aiCallTimes = aiCallTimes.filter((at) => now - at < 60_000);
  if (aiCallTimes.length >= AI_CALLS_PER_MINUTE) throw appError('ai_busy');
  aiCallTimes.push(now);
}

// ---- handlers --------------------------------------------------------------

/** First call for a video: display settings plus the cached result, if any. */
async function openVideo({ videoId }) {
  const { fontScale, widthPct, dim } = await getSettings();
  return { status: 'ok', display: { fontScale, widthPct, dim }, result: await readCache(videoId) };
}

async function findLyrics({ videoId, title, channel, duration }) {
  const settings = await getSettings();
  const ai = activeAi(settings);
  const video = { title: String(title).slice(0, 300), channel: String(channel).slice(0, 120), duration: Number(duration) || 0 };
  const search = createSearch({ duration: video.duration, preferTraditional: settings.preferTraditional });
  const miss = { status: 'not_found', guess: null, notSong: false, aiError: null, aiConfigured: !!ai };

  const lookup = (guesses) => {
    miss.guess = guesses[0];
    return search.find(buildQueries(guesses), guesses);
  };
  const byRule = () => lookup(guessSong(video.title, video.channel));
  const byAi = async () => {
    try {
      countAiCall();
      const guesses = await identifySong(ai, video);
      miss.notSong = !guesses;
      return guesses && lookup(guesses);
    } catch (err) {
      if (!err.code?.startsWith('ai_')) throw err;
      miss.aiError = { code: err.code, detail: err.detail }; // not fatal: the rule-based result still stands
      return null;
    }
  };

  const steps = !ai ? [byRule] : settings.aiMode === 'always' ? [byAi, byRule] : [byRule, byAi];
  let rec = null;
  for (const step of steps) if ((rec = await step())) break;

  const candidates = search.candidates();
  if (!rec) return { ...miss, candidates };
  return writeCache(videoId, { status: 'ok', lyrics: toLyrics(rec), candidates, offset: 0 });
}

/** Text typed into the overlay's search box is parsed like a video title. */
async function manualSearch({ query, duration }) {
  const { preferTraditional } = await getSettings();
  const search = createSearch({ duration: Number(duration) || 0, preferTraditional });
  const guesses = guessSong(String(query).slice(0, 200));
  await search.find(buildQueries(guesses), guesses);
  return { status: 'ok', candidates: search.candidates(12) };
}

async function pickLyrics({ videoId, id }) {
  const rec = await getLyricsById(Number(id));
  if (!rec) throw appError('lyrics_gone');
  const candidates = (await readCache(videoId))?.candidates ?? [];
  return writeCache(videoId, { status: 'ok', lyrics: toLyrics(rec), candidates, offset: 0 });
}

const setOffset = ({ videoId, offset }) =>
  queued(async () => {
    const cached = await readCache(videoId);
    if (cached) await storeEntry(videoId, { ...cached, offset: Math.max(-30, Math.min(30, Number(offset) || 0)) });
    return { status: 'ok' };
  });

const AI_TEST_VIDEO = { title: '周杰倫 Jay Chou【晴天 Sunny Day】Official MV', channel: '周杰倫 Jay Chou', duration: 269 };

async function testAi() {
  const ai = activeAi(await getSettings());
  if (!ai) throw appError('ai_not_configured');
  const started = Date.now();
  const guesses = await identifySong(ai, AI_TEST_VIDEO);
  return { status: 'ok', title: AI_TEST_VIDEO.title, guesses, model: ai.model, ms: Date.now() - started };
}

async function listAiModels() {
  const ai = aiEndpoint(await getSettings());
  if (!ai) throw appError('ai_not_configured');
  return { status: 'ok', models: await listModels(ai) };
}

async function openOptions() {
  await chrome.runtime.openOptionsPage();
  return { status: 'ok' };
}

// ---- message routing -------------------------------------------------------

const HANDLERS = {
  'lyrics:open': openVideo,
  'lyrics:find': findLyrics,
  'lyrics:search': manualSearch,
  'lyrics:pick': pickLyrics,
  'lyrics:offset': setOffset,
  'options:open': openOptions,
  'ai:test': testAi,
  'ai:models': listAiModels,
  'cache:clear': clearCache,
};
const OPTIONS_PAGE_ONLY = new Set(['ai:test', 'ai:models', 'cache:clear']);
const VIDEO_ID = /^[\w-]{6,20}$/;

const fromOptionsPage = (sender) => !!sender.url?.startsWith(chrome.runtime.getURL(''));

async function dispatch(msg, sender) {
  const type = typeof msg?.type === 'string' ? msg.type : '';
  const handler = Object.hasOwn(HANDLERS, type) ? HANDLERS[type] : null;
  const allowed = !OPTIONS_PAGE_ONLY.has(type) || fromOptionsPage(sender);
  const validVideo = !type.startsWith('lyrics:') || VIDEO_ID.test(msg.videoId);
  if (!handler || !allowed || !validVideo) throw appError('bad_request');
  return handler(msg);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  dispatch(msg, sender).then(sendResponse, (err) => {
    const reply = { status: 'error', code: err.code ?? 'unknown', detail: err.detail ?? err.message };
    // Free text from a remote server stays out of the youtube.com page.
    sendResponse(fromOptionsPage(sender) && err.note ? { ...reply, note: err.note } : reply);
  });
  return true;
});

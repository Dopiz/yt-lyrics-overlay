// LRCLIB (https://lrclib.net) client and result ranking. LRCLIB is a free, keyless
// lyrics database that returns line-timed (and sometimes word-timed) lyrics.

import { appError } from './error.js';
import { summarize } from './lyrics.js';

const API = 'https://lrclib.net/api';
const HEADERS = { 'Lrclib-Client': `LyricsOverlayForYouTube/${chrome.runtime.getManifest().version}` };
const TIMEOUT_MS = 12000;

async function getJson(path) {
  const res = await fetch(API + path, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
  if (res?.status === 404) return null;
  if (!res?.ok) throw appError('lrclib_unreachable', String(res?.status ?? ''));
  return res.json();
}

export const getLyricsById = (id) => getJson(`/get/${id}`);

async function searchLyrics({ q, track, artist }) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (track) params.set('track_name', track);
  if (artist) params.set('artist_name', artist);
  return (await getJson(`/search?${params}`)) ?? [];
}

// ---- ranking ---------------------------------------------------------------

function normalizeName(s) {
  return (s || '')
    .slice(0, 200) // names are user-submitted; keep the patterns below cheap
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[(\[（【][^)\]）】]*[)\]）】]/g, ' ') // drop "(Remastered)", "[Album, 2017]"
    .replace(/\s+-\s+.*$/, ' ') // drop " - Single Version"
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function bigrams(s) {
  const counts = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const pair = s.slice(i, i + 2);
    counts.set(pair, (counts.get(pair) || 0) + 1);
  }
  return counts;
}

/** 0..1: exact match 1, one name containing the other 0.75, otherwise bigram overlap. */
function similarity(a, b) {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 2) return 0;
  if (long.includes(short)) return 0.75;
  const other = bigrams(y);
  let shared = 0;
  for (const [pair, n] of bigrams(x)) shared += Math.min(n, other.get(pair) || 0);
  return (2 * shared) / (x.length + y.length - 2);
}

// Characters that only exist in Simplified Chinese; a handful of hits marks the text as Simplified.
const SIMPLIFIED_ONLY =
  /[们这来说时会对没过还后发经样里为国学问开关东车长门见现实质间应头无义从么与书话让请谁难电视觉认识远边进运连选钱错队阳际随页风飞饭马鱼鸟爱亲听欢乐泪梦岁记忆伤声]/g;

const isSimplifiedChinese = (text) => (text.slice(0, 1500).match(SIMPLIFIED_ONLY)?.length ?? 0) >= 4;

/**
 * @param rec  LRCLIB record that has lyrics
 * @param want { title, artist, artistWeak?, duration, preferTraditional }
 * @param artistMatchedByServer the row came from a track+artist query, so LRCLIB already
 *        matched the artist (it also matches across Traditional/Simplified spellings).
 */
function scoreRecord(rec, want, artistMatchedByServer) {
  let score = rec.syncedLyrics ? 3 : 0;
  if (rec.hasWordSync && rec.lyricsfile) score += 0.6;

  const title = similarity(rec.trackName || rec.name, want.title);
  score += title >= 0.99 ? 4 : title >= 0.7 ? 2.5 : title >= 0.45 ? 1 : -3;

  const offBy = want.duration && rec.duration ? Math.abs(rec.duration - want.duration) : null;
  if (offBy !== null) score += offBy <= 2 ? 4 : offBy <= 5 ? 3 : offBy <= 10 ? 1 : offBy <= 30 ? 0 : -2;

  if (want.artist) {
    const artist = similarity(rec.artistName, want.artist);
    if (artist >= 0.45) score += artist >= 0.99 ? 3 : artist >= 0.7 ? 2 : 1;
    // A different artist with the same track name is a different song unless the length agrees.
    else if (!want.artistWeak && !artistMatchedByServer) score -= offBy !== null && offBy <= 5 ? 1.5 : 4;
  }
  if (want.preferTraditional && isSimplifiedChinese(rec.plainLyrics || rec.syncedLyrics)) score -= 1.5;
  return score;
}

const ACCEPT_SCORE = 3;
const STRONG_SCORE = 9;

/**
 * One lookup session. It remembers every fetched query and every scored record, so a
 * second pass (rules, then AI) never repeats a request and the version picker can list
 * everything seen.
 * @param prefs { duration, preferTraditional }
 */
export function createSearch(prefs) {
  const fetched = new Map(); // query JSON -> rows
  const pool = new Map(); // record id -> { summary, score }

  return {
    /**
     * Runs the queries in order and returns the best record that fits any guess, or
     * null. Stops early once a strong, time-synced match turns up.
     * @param guesses [{ artist, title, artistWeak? }]
     */
    async find(queries, guesses) {
      const wants = guesses.map((guess) => ({ ...prefs, ...guess }));
      let best = null;
      for (const query of queries) {
        const key = JSON.stringify(query);
        if (!fetched.has(key)) fetched.set(key, await searchLyrics(query));
        const artistMatched = !!(query.track && query.artist);
        for (const rec of fetched.get(key)) {
          if (rec.instrumental || !(rec.syncedLyrics || rec.plainLyrics)) continue;
          const score = Math.max(...wants.map((want) => scoreRecord(rec, want, artistMatched)));
          if (score > (pool.get(rec.id)?.score ?? -Infinity)) pool.set(rec.id, { summary: summarize(rec), score });
          if (score > (best?.score ?? -Infinity)) best = { rec, score };
        }
        if (best?.score >= STRONG_SCORE && best.rec.syncedLyrics) break;
      }
      return best?.score >= ACCEPT_SCORE ? best.rec : null;
    },

    /** Summaries of the best-scoring records seen so far. */
    candidates: (limit = 8) =>
      [...pool.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((entry) => entry.summary),
  };
}

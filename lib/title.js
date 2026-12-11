// Rule-based guesses of { artist, title } from a YouTube video title.
// Handles the common shapes ("Artist - Track (Official Video)", "Artist「Track」MV",
// "Artist【Track】", "Artist [ Track ] Official Music Video") and stays conservative
// elsewhere: a wrong guess finds nothing, and the AI fallback (if configured) takes over.

// Noise vocabulary. "Tail" words are stripped when they end a title. "Bracket" words
// count only inside (…) or […], because "live", "cover" or "version" can be part of
// a track name when they stand bare.
const LATIN_TAIL = 'official|lyrics?|audio|visuali[sz]er|mv|m/v|pv|hd|hq|[48]k|\\d{3,4}p|remaster(?:ed)?|teaser|trailer|explicit';
const LATIN_BRACKET =
  'video|version|ver|live|performance|clean|sub(?:s|bed|titles?)?|cover|karaoke|instrumental|prod|directed|color\\s*coded|vietsub|pinyin|oficial|officiel';
const LATIN_TAIL_PHRASES =
  'official\\s+(?:music\\s+video|lyrics?\\s+video|video|audio|visuali[sz]er|mv|m/v)|music\\s+video|lyrics?\\s+video|video\\s+oficial|clip\\s+officiel|full\\s+ver(?:sion)?\\.?';
const CJK_TAIL = '歌詞版?|歌词版?|動態歌詞|动态歌词|中文字幕|官方|完整版|高畫質|高清|公式|フル';
const CJK_BRACKET =
  '字幕|中字|無損|无损|首播|現場版?|现场版?|純享版?|纯享版?|主題曲|主题曲|片尾曲|片頭曲|片头曲|插曲|オフィシャル|ミュージックビデオ|歌ってみた|가사|공식|뮤직비디오|뮤비';

const NOISE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${LATIN_TAIL}|${LATIN_BRACKET})(?![\\p{L}\\p{N}])|${CJK_TAIL}|${CJK_BRACKET}`,
  'giu',
);
const TRAILING_NOISE = new RegExp(`(?:^|[\\s\\-–—|/:·•,])(?:${LATIN_TAIL_PHRASES}|${LATIN_TAIL}|${CJK_TAIL})\\s*$`, 'iu');

const FEAT = /(?:^|[\s(\[])(?:feat\.?|ft\.?|featuring)\s+\S/i;
const FEAT_TAIL = /\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i;
const DASH = /\s+[-–—−‒―_]+\s+/;
const PIPE = /\s*\|\s*|\s+\/{1,2}\s+/;
const EDGE_JUNK = /^[\s\-–—−|/:·•,~"'“”‘’]+|[\s\-–—−|/:·•,~"'“”‘’]+$/g;

const hasNoise = (s) => s.search(NOISE) >= 0;
const isAllNoise = (s) => s.replace(NOISE, ' ').replace(/[^\p{L}]/gu, '').length === 0;
const tidy = (s) => s.replace(/\s+/g, ' ').replace(EDGE_JUNK, '').trim();
const splitOn = (s, separator) => s.split(separator).map(tidy).filter(Boolean);

function stripTrailingNoise(s) {
  let out = tidy(s);
  for (let i = 0; i < 8; i++) {
    const next = tidy(out.replace(TRAILING_NOISE, ''));
    if (next === out) break;
    out = next;
  }
  return out || tidy(s);
}

const cleanPart = (s) => stripTrailingNoise(tidy(s).replace(FEAT_TAIL, ''));

function cleanChannel(channel) {
  let c = channel.normalize('NFKC').replace(/\s+-\s+Topic$/i, '');
  if (c.endsWith('VEVO')) c = c.slice(0, -4).replace(/([a-z])([A-Z])/g, '$1 $2');
  return tidy(c.replace(/\s*(?:official(?:\s+youtube)?(?:\s+channel)?|channel|官方頻道|官方频道|公式チャンネル|チャンネル)\s*$/i, ''));
}

/**
 * Ranked guesses for the song in a video (also used for text typed into the overlay's
 * search box). `artistWeak` marks an artist that is only the channel name, so a
 * mismatch must not count against a result. A title split on a separator yields a
 * second guess with the parts swapped, because "Track - Artist" exists too.
 * @returns {{artist: string, title: string, artistWeak?: boolean}[]}
 */
export function guessSong(rawTitle, channel = '') {
  const channelArtist = cleanChannel(channel);
  let s = rawTitle.normalize('NFKC').replace(/#[^\s#]+/g, ' ');

  // (…) and […]: drop tags such as (Official Video), [4K], (feat. X), (2011).
  s = s.replace(/[(\[]([^()\[\]]*)[)\]]/g, (whole, inner) => {
    const t = inner.trim();
    return !t || /^\d{4}$/.test(t) || FEAT.test(` ${t}`) || hasNoise(t) ? ' ' : whole;
  });

  // 「…」『…』《…》【…】 usually wrap the track name; pure tags (【MV】) are dropped.
  let quoted = null;
  s = s.replace(/[「『《〈【]([^「『《〈【」』》〉】]*)[」』》〉】]/g, (whole, inner, index) => {
    const t = inner.trim();
    const leadingTag = whole[0] === '【' && !s.slice(0, index).trim() && s.slice(index + whole.length).trim();
    if (!t || isAllNoise(t) || leadingTag) return ' ';
    quoted ??= { inner: t, whole };
    return whole;
  });

  // "Artist [ Track ] Official Music Video" (no dash): the square bracket is the track.
  if (!quoted && !DASH.test(s)) {
    const m = s.match(/\[([^\[\]]+)\]/);
    if (m && m.index > 0 && m[1].trim()) quoted = { inner: m[1].trim(), whole: m[0] };
  }

  if (quoted) {
    const at = s.indexOf(quoted.whole);
    const before = cleanPart(s.slice(0, at));
    const after = cleanPart(s.slice(at + quoted.whole.length));
    const artist = before || (isAllNoise(after) ? '' : after);
    return [{ artist: artist || channelArtist, title: cleanPart(quoted.inner) || quoted.inner, artistWeak: !artist }];
  }

  const dashParts = splitOn(s, DASH);
  const parts = dashParts.length >= 2 ? dashParts : splitOn(s, PIPE);
  if (parts.length >= 2) {
    const artist = cleanPart(parts[0]);
    const title = cleanPart(parts[1].split(PIPE)[0]); // "Artist - Track | Official Video"
    if (artist && title) return [{ artist, title }, { artist: title, title: artist }];
  }

  return [{ artist: channelArtist, title: cleanPart(s) || tidy(rawTitle), artistWeak: true }];
}

const CJK_CHAR = /[぀-ヿ㐀-鿿가-힯豈-﫿]/;
const LATIN_CHAR = /[A-Za-zÀ-ɏ]/;

/** "周杰倫 Jay Chou" -> { cjk: "周杰倫", latin: "Jay Chou" }; null when the text is single-script. */
function splitScripts(text) {
  const cjk = [];
  const latin = [];
  for (const token of text.replace(/[()\[\]]/g, ' ').split(/\s+/).filter(Boolean)) {
    const isCjk = CJK_CHAR.test(token);
    const isLatin = LATIN_CHAR.test(token);
    if (isCjk && isLatin) return null;
    // Digits and symbols stay with the script they follow.
    (isCjk || (!isLatin && cjk.length && !latin.length) ? cjk : latin).push(token);
  }
  return cjk.length && latin.length ? { cjk: cjk.join(' '), latin: latin.join(' ') } : null;
}

const MAX_QUERIES = 6;

/**
 * LRCLIB search queries for ranked guesses, most specific first: the main guess, its
 * per-script variants, a free-text query, the other guesses, then the track alone.
 * @returns {{q?: string, track?: string, artist?: string}[]}
 */
export function buildQueries([main, ...others]) {
  const titleScripts = splitScripts(main.title);
  const artistScripts = splitScripts(main.artist);
  const list = [{ track: main.title, artist: main.artist }];
  if (titleScripts) {
    list.push({ track: titleScripts.cjk, artist: artistScripts?.cjk ?? main.artist });
    list.push({ track: titleScripts.latin, artist: artistScripts?.latin ?? main.artist });
  } else if (artistScripts) {
    list.push({ track: main.title, artist: artistScripts.cjk }, { track: main.title, artist: artistScripts.latin });
  }
  const track = titleScripts?.cjk ?? main.title;
  list.push({ q: `${main.artistWeak ? '' : (artistScripts?.cjk ?? main.artist)} ${track}` });
  list.push(...others.map((guess) => ({ track: guess.title, artist: guess.artist })), { track });

  const unique = new Map();
  for (const query of list) {
    const clean = Object.fromEntries(Object.entries(query).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    if (clean.q || clean.track) unique.set(JSON.stringify(clean).toLowerCase(), clean);
  }
  return [...unique.values()].slice(0, MAX_QUERIES);
}

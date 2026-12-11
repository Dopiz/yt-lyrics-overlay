// Turns an LRCLIB record into the shapes the overlay renders.

const GAP_SECONDS = 5;

/** The fields the version picker lists for a record. */
export function summarize(rec) {
  return {
    id: rec.id,
    track: rec.trackName || rec.name || '',
    artist: rec.artistName || '',
    album: rec.albumName && rec.albumName !== 'null' ? rec.albumName : '', // LRCLIB stores a missing album as "null"
    duration: Number(rec.duration) || 0,
    synced: !!rec.syncedLyrics,
    wordSync: !!(rec.hasWordSync && rec.lyricsfile),
  };
}

/** "[01:23.45] text" rows -> [{ t, text }], sorted. A row can carry several timestamps. */
function parseLRC(src) {
  const out = [];
  for (const row of src.split(/\r?\n/)) {
    const stamps = [];
    let rest = row;
    for (let m; (m = rest.match(/^\s*\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/)); rest = rest.slice(m[0].length)) {
      stamps.push(Number(m[1]) * 60 + Number(m[2]) + Number(`0.${m[3] ?? 0}`));
    }
    // Enhanced LRC carries inline <mm:ss.xx> word stamps; the line text is what remains.
    const text = rest.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();
    for (const t of stamps) out.push({ t, text });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** A YAML scalar as LRCLIB writes it (plain, 'single' or "double" quoted); null if malformed. */
function yamlScalar(s = '') {
  if (s === '~' || s === 'null') return '';
  if (s[0] === "'") return s.length > 1 && s.endsWith("'") ? s.slice(1, -1).replaceAll("''", "'") : null;
  if (s[0] !== '"') return s.trim();
  try {
    const value = JSON.parse(s);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * LRCLIB's `lyricsfile` is YAML with per-word start times. This reads only the regular
 * shape LRCLIB emits and returns null on anything unexpected, so the caller falls
 * back to the line-level LRC text.
 * @returns {{t: number, text: string, words?: {t: number, text: string}[]}[] | null}
 */
function parseLyricsFile(src) {
  const rows = src.split(/\r?\n/);
  const lines = [];
  for (let i = rows.indexOf('lines:') + 1; i > 0 && i < rows.length; i++) {
    const row = rows[i];
    if (!row.trim()) continue;
    if (/^\S/.test(row) && !row.startsWith('- ')) break; // next top-level key
    const line = lines.at(-1);
    let m;
    if ((m = row.match(/^( {2})?- text:(?: (.*))?$/))) {
      const entry = { t: NaN, text: yamlScalar(m[2]) };
      if (entry.text === null || (m[1] && !line)) return null;
      if (m[1]) line.words.push(entry);
      else lines.push({ ...entry, words: [] });
    } else if ((m = row.match(/^( {2}| {4})start_ms: (-?\d+)$/))) {
      const target = m[1].length === 2 ? line : line?.words.at(-1);
      if (!target) return null;
      target.t = Number(m[2]) / 1000;
    } else if (!/^ {2}(?:end_ms: |words:)|^ {4}end_ms: /.test(row)) {
      return null;
    }
  }
  if (!lines.length || lines.some((l) => !Number.isFinite(l.t))) return null;
  for (const line of lines) {
    if (line.words.length < 2 || line.words.some((w) => !Number.isFinite(w.t))) delete line.words;
    else line.text = line.words.map((w) => w.text).join('').trim() || line.text;
  }
  return lines.some((l) => l.words) ? lines.sort((a, b) => a.t - b.t) : null;
}

/** Blank timed lines mark instrumental breaks: keep the long ones as a gap row, drop the rest. */
function markGaps(lines) {
  const out = lines.filter((line, i) => line.text || lines[i + 1]?.t - line.t >= GAP_SECONDS);
  if (out[0]?.text && out[0].t >= GAP_SECONDS) out.unshift({ t: 0, text: '' });
  return out;
}

const CREDIT_LINE =
  /^(?:作?[詞词曲]|[編编]曲|[監监][製制]|[製制]作人?|演唱|原唱|lyrics?(?: by)?|lyricist|composer|composed by|written by|arranged by|produced by|producer)\s*[:：]/i;

/** Some records open with "Track - Artist" and 作詞/作曲 credit rows; they are not lyrics. */
function dropCredits(lines, track) {
  const name = track.normalize('NFKC').toLowerCase().trim();
  return lines.filter(({ text }, i) => {
    if (i > 7 || !text) return true;
    const folded = text.normalize('NFKC').toLowerCase();
    return !CREDIT_LINE.test(text) && !(i === 0 && name && /\s[-–—]\s/.test(folded) && folded.startsWith(name));
  });
}

/**
 * @returns {{id: number, track: string, artist: string, synced: boolean, lines: object[]}}
 * Synced lines are { t, text, words? }; a line with empty text is an instrumental gap.
 */
export function toLyrics(rec) {
  const { id, track, artist, wordSync } = summarize(rec);
  const timed = (wordSync && parseLyricsFile(rec.lyricsfile)) || (rec.syncedLyrics && parseLRC(rec.syncedLyrics)) || [];
  const lines = markGaps(dropCredits(timed, track));
  if (lines.length) return { id, track, artist, synced: true, lines };

  const plain = (rec.plainLyrics || '').split(/\r?\n/).map((text) => ({ text: text.trim() }));
  while (plain.length && !plain.at(-1).text) plain.pop();
  return { id, track, artist, synced: false, lines: dropCredits(plain, track) };
}

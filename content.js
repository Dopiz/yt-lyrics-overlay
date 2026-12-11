'use strict';
// Content script for youtube.com: adds a lyrics button to the player's control bar and
// renders the synced lyrics overlay inside the player. All lookups go through the
// service worker; this script never sees API keys. i18n.js provides t() and errorText().

const SVG_NS = 'http://www.w3.org/2000/svg';
const ENABLED_KEY = 'ytlo-enabled';
const OFFSET_STEP = 0.25;
const OFFSET_SAVE_DELAY_MS = 500;
const USER_SCROLL_HOLD_MS = 4000;
// chrome.i18n stops working once the extension is reloaded, so this notice is read up front.
const RELOAD_NOTICE = t('err_extension_updated');

const ICONS = {
  lyrics: ['M3 5.5h11v2H3zM3 10h11v2H3zM3 14.5h7v2H3z', 'M17.5 5v9.3a2.75 2.75 0 1 0 1.6 2.5V7.6H22V5z'],
  minus: ['M6 11h12v2H6z'],
  plus: ['M11 6h2v5h5v2h-5v5h-2v-5H6v-2h5z'],
  search: ['M10.5 4a6.5 6.5 0 0 1 5.2 10.4l4 4-1.4 1.4-4-4A6.5 6.5 0 1 1 10.5 4zm0 2a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z'],
  close: ['M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z'],
  back: ['M14.6 5.4 16 6.8 10.8 12l5.2 5.2-1.4 1.4L8 12z'],
};

// ---- DOM helpers (no innerHTML: YouTube enforces Trusted Types) -------------

function el(tag, props, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
}

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) svg.appendChild(document.createElementNS(SVG_NS, 'path')).setAttribute('d', d);
  return svg;
}

const iconButton = (name, label, onclick) =>
  el('button', { className: 'ytlo-icon-btn', type: 'button', ariaLabel: label, title: label, onclick }, icon(name));

const chip = (label, onclick) => el('button', { className: 'ytlo-chip', type: 'button', onclick }, label);

const fmtTime = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
const fmtOffset = (offset) => `${offset > 0 ? '+' : ''}${offset.toFixed(2)}s`;

/** Asks the service worker; always resolves to a reply object with a `status`. */
async function send(type, payload) {
  try {
    return (await chrome.runtime.sendMessage({ type, ...payload })) ?? { status: 'error', code: 'no_response' };
  } catch {
    // chrome.runtime.id disappears when the extension was reloaded under this page.
    return { status: 'error', code: chrome.runtime?.id ? 'no_response' : 'extension_updated' };
  }
}

// ---- player access ---------------------------------------------------------

const getPlayer = () => document.getElementById('movie_player');
const getVideo = () => getPlayer()?.querySelector('video') ?? null;
const isWatchPage = () => location.pathname === '/watch';
const currentVideoId = () => (isWatchPage() ? new URLSearchParams(location.search).get('v') : null);
const adShowing = () => !!getPlayer()?.classList.contains('ad-showing');

function videoDuration() {
  const video = getVideo();
  return video && Number.isFinite(video.duration) && !adShowing() ? video.duration : 0;
}

async function readMeta(videoId) {
  let title = '';
  let channel = '';
  try {
    // oEmbed is keyed by video id, so it cannot return the previous video's title
    // the way the DOM can right after an in-page navigation.
    const url = `/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000), credentials: 'omit' });
    if (res.ok) ({ title = '', author_name: channel = '' } = await res.json());
  } catch {
    /* fall back to the DOM */
  }
  title ||=
    document.querySelector('ytd-watch-metadata h1')?.textContent.trim() ||
    document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');
  channel ||= document.querySelector('ytd-watch-metadata ytd-channel-name a')?.textContent.trim() || '';
  return { title, channel, duration: videoDuration() };
}

// ---- state -----------------------------------------------------------------

const S = {
  enabled: sessionStorage.getItem(ENABLED_KEY) === '1',
  videoId: null,
  seq: 0, // bumps on every load, navigation and close; stale async results are dropped
  pending: false, // a load waiting for the player to appear or an ad to end
  result: null, // the service worker's last reply for this video; owns the timing offset
  items: [], // [{ node, words, line, sung }]
  times: [], // start time of each synced line
  active: -1,
  video: null,
  raf: 0,
  offsetTimer: 0,
  userScrollUntil: 0,
  ui: null,
  btn: null,
};

// ---- control-bar button ----------------------------------------------------

function ensureButton() {
  const controls = getPlayer()?.querySelector('.ytp-right-controls');
  if (!controls) return;
  if (!controls.contains(S.btn)) {
    S.btn?.remove();
    S.btn = el(
      'button',
      {
        className: 'ytp-button ytlo-btn',
        type: 'button',
        ariaLabel: t('lyrics'),
        title: t('lyrics'),
        ariaPressed: String(S.enabled),
        onclick: (e) => {
          e.stopPropagation();
          toggle();
        },
      },
      icon('lyrics'),
      el('span', { className: 'ytlo-btn-on' }),
    );
    // The 2025 player layout groups the right-hand buttons into two wrappers.
    (controls.querySelector('.ytp-right-controls-left') ?? controls).prepend(S.btn);
  }
  S.btn.style.display = isWatchPage() ? '' : 'none';
}

function toggle(on = !S.enabled) {
  S.enabled = on;
  sessionStorage.setItem(ENABLED_KEY, on ? '1' : '0');
  S.btn?.setAttribute('aria-pressed', String(on));
  if (!on) closeOverlay();
  else if (S.result?.status === 'ok' && openOverlay()) showResult(S.result);
  else load();
}

// ---- overlay ---------------------------------------------------------------

function buildOverlay() {
  const ui = {
    track: el('div', { className: 'ytlo-track' }),
    artist: el('div', { className: 'ytlo-artist' }),
    offsetLabel: el('button', { className: 'ytlo-offset', type: 'button', title: t('offsetReset'), onclick: () => setOffset(0) }),
    lines: el('div', { className: 'ytlo-lines' }),
    msgTitle: el('div', { className: 'ytlo-msg-title' }),
    msgDetail: el('div', { className: 'ytlo-msg-detail' }),
    msgActions: el('div', { className: 'ytlo-msg-actions' }),
    searchInput: el('input', {
      className: 'ytlo-input',
      type: 'text',
      placeholder: t('searchPlaceholder'),
      ariaLabel: t('searchLabel'),
      spellcheck: false,
      autocomplete: 'off',
    }),
    searchStatus: el('div', { className: 'ytlo-search-status' }),
    results: el('div', { className: 'ytlo-results' }),
  };
  ui.body = el('div', { className: 'ytlo-body' }, ui.lines);

  const submitSearch = (e) => {
    e.preventDefault();
    runSearch();
  };
  ui.root = el(
    'div',
    { className: 'ytlo-root' },
    el('div', { className: 'ytlo-shade' }),
    el(
      'div',
      { className: 'ytlo-head' },
      el(
        'div',
        { className: 'ytlo-tools' },
        el(
          'div',
          { className: 'ytlo-sync-tools' },
          iconButton('minus', t('offsetLater'), () => setOffset(S.result.offset - OFFSET_STEP)),
          ui.offsetLabel,
          iconButton('plus', t('offsetEarlier'), () => setOffset(S.result.offset + OFFSET_STEP)),
        ),
        iconButton('search', t('changeSong'), openSearch),
        iconButton('close', t('closeLyrics'), () => toggle(false)),
      ),
      el('div', { className: 'ytlo-meta' }, ui.track, ui.artist),
    ),
    ui.body,
    el('div', { className: 'ytlo-msg' }, ui.msgTitle, ui.msgDetail, ui.msgActions),
    el(
      'div',
      { className: 'ytlo-search' },
      el(
        'form',
        { className: 'ytlo-search-form', onsubmit: submitSearch },
        iconButton('back', t('back'), closeSearch),
        ui.searchInput,
        el('button', { className: 'ytlo-chip ytlo-chip-solid', type: 'submit' }, t('search')),
      ),
      ui.searchStatus,
      ui.results,
    ),
  );

  // Keep the player from reacting to interaction with the overlay
  // (click toggles play, double-click toggles fullscreen, keys are hotkeys).
  const stop = (e) => e.stopPropagation();
  for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'contextmenu']) {
    ui.root.addEventListener(type, stop);
  }
  for (const type of ['keydown', 'keyup', 'keypress']) ui.searchInput.addEventListener(type, stop);
  const holdAutoScroll = () => (S.userScrollUntil = performance.now() + USER_SCROLL_HOLD_MS);
  ui.body.addEventListener('wheel', (e) => (stop(e), holdAutoScroll()), { passive: true });
  ui.body.addEventListener('touchmove', holdAutoScroll, { passive: true });
  ui.results.addEventListener('wheel', stop, { passive: true });

  // Clicking a synced line seeks to it.
  ui.lines.addEventListener('click', (e) => {
    const item = S.items[e.target.closest('.ytlo-line')?.dataset.i];
    if (!item || !S.video || !S.times.length || adShowing()) return;
    S.video.currentTime = Math.max(0, item.line.t - S.result.offset + 0.01);
    S.userScrollUntil = 0;
  });
  return ui;
}

const playerSize = new ResizeObserver(([entry]) => {
  const { width, height } = entry.contentRect;
  const { root } = S.ui;
  root.style.setProperty('--ytlo-h', `${Math.round(height)}px`);
  root.classList.toggle('is-tiny', width < 460 || height < 240); // miniplayer
  if (S.active >= 0) scrollToActive('auto');
});

/** Mounts the overlay in the player and reveals it; false while the player is not in the page. */
function openOverlay() {
  const player = getPlayer();
  if (!player) return false;
  S.ui ??= buildOverlay();
  const { root } = S.ui;
  if (root.parentElement !== player) {
    player.append(root);
    playerSize.disconnect();
    playerSize.observe(player);
    void root.offsetWidth; // let the first fade-in start from the hidden state
  }
  root.classList.add('is-open');
  return true;
}

function closeOverlay() {
  S.seq++;
  S.pending = false;
  stopLoop();
  S.ui?.root.classList.remove('is-open');
}

/** 'loading' | 'message' | 'lyrics' | 'search'. The sync loop only runs while synced lyrics are on screen. */
function setView(view) {
  S.ui.root.dataset.view = view;
  if (view === 'lyrics' && S.times.length) startLoop();
  else stopLoop();
}

function showMessage(title, detail = '', actions = [], view = 'message') {
  S.ui.msgTitle.textContent = title;
  S.ui.msgDetail.textContent = detail;
  S.ui.msgActions.replaceChildren(...actions);
  setView(view);
}

const showLoading = (text = t('loading')) => showMessage(text, '', [], 'loading');

// ---- loading lyrics --------------------------------------------------------

async function load() {
  const videoId = currentVideoId();
  if (!videoId) return;
  S.pending = !openOverlay() || adShowing(); // tick() retries once the player is there and the ad is over
  if (S.pending) return S.ui && showLoading(t('loadingAfterAd'));
  const seq = ++S.seq;
  showLoading();

  let res = await send('lyrics:open', { videoId });
  if (seq !== S.seq) return;
  if (res.status === 'ok') {
    const { fontScale, widthPct, dim } = res.display;
    const { style } = S.ui.root;
    style.setProperty('--ytlo-scale', fontScale);
    style.setProperty('--ytlo-w', `${widthPct}%`);
    style.setProperty('--ytlo-dim', dim);
    // A cached video needs neither its title nor a search.
    res = res.result ?? (await send('lyrics:find', { videoId, ...(await readMeta(videoId)) }));
  }
  if (seq === S.seq && videoId === currentVideoId()) showResult(res);
}

/** Renders any reply of the service worker; safe to call again with the same reply. */
function showResult(res) {
  S.result = res;
  if (res.status === 'ok') return showLyrics(res);
  if (res.code === 'extension_updated') return showMessage(RELOAD_NOTICE);
  if (res.status === 'error') return showMessage(t('errorTitle'), errorText(res), [chip(t('retry'), load)]);

  const guess = res.guess?.title && [res.guess.artist, res.guess.title].filter(Boolean).join(' — ');
  const detail = res.notSong
    ? t('notSong')
    : [guess && t('identifiedAs', guess), res.aiError && t('aiFailed', errorText(res.aiError)), !res.aiConfigured && t('aiHint')]
        .filter(Boolean)
        .join('\n');
  const actions = [chip(t('manualSearch'), openSearch)];
  if (!res.aiConfigured || res.aiError) actions.push(chip(t('openSettings'), () => send('options:open')));
  showMessage(t('notFoundTitle'), detail, actions);
}

function showLyrics({ lyrics, offset }) {
  const { ui } = S;
  ui.track.textContent = lyrics.track;
  ui.artist.textContent = lyrics.artist;
  ui.offsetLabel.textContent = fmtOffset(offset);
  ui.root.dataset.synced = lyrics.synced ? '1' : '0';

  S.items = lyrics.lines.map((line, i) => {
    const node = el('div', { className: 'ytlo-line' });
    node.dataset.i = i;
    const words = (line.words ?? []).map((word) => el('span', { className: 'ytlo-w' }, word.text));
    if (words.length) node.append(...words);
    else if (line.text) node.textContent = line.text;
    else node.classList.add(lyrics.synced ? 'is-gap' : 'is-blank');
    if (lyrics.synced && !line.text) node.textContent = '♪';
    return { node, words, line, sung: 0 };
  });
  const note = lyrics.synced ? [] : [el('div', { className: 'ytlo-note' }, t('plainNote'))];
  ui.lines.replaceChildren(...note, ...S.items.map((item) => item.node));
  S.times = lyrics.synced ? lyrics.lines.map((line) => line.t) : [];
  S.active = -1;
  S.userScrollUntil = 0;
  S.video = getVideo();
  ui.body.scrollTop = 0;
  setView('lyrics');
}

// ---- sync loop -------------------------------------------------------------

function frame() {
  S.raf = requestAnimationFrame(frame);
  if (!S.video || adShowing()) return;
  const now = S.video.currentTime + S.result.offset;
  const index = indexAt(now);
  if (index !== S.active) setActive(index);
  if (index >= 0) updateWords(S.items[index], now);
}

const startLoop = () => (S.raf ||= requestAnimationFrame(frame));

function stopLoop() {
  cancelAnimationFrame(S.raf);
  S.raf = 0;
}

/** Index of the last line that starts at or before `time` (-1 before the first line). */
function indexAt(time) {
  let lo = 0;
  let hi = S.times.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (S.times[mid] <= time) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi;
}

function setActive(index) {
  const prev = S.active;
  S.active = index;
  // Each line near the active one carries its distance in data-d, which sets its opacity.
  const mark = (center, on) => {
    for (let i = center - 2; i <= center + 2; i++) {
      const node = S.items[i]?.node;
      if (!node) continue;
      if (on && i !== center) node.dataset.d = Math.abs(i - center);
      else delete node.dataset.d;
      node.classList.toggle('is-active', on && i === center);
    }
  };
  if (prev >= 0) {
    mark(prev, false);
    const old = S.items[prev];
    for (const word of old.words) word.classList.remove('is-sung');
    old.sung = 0;
  }
  if (index >= 0) mark(index, true);
  scrollToActive(prev < 0 || Math.abs(index - prev) > 6 ? 'auto' : 'smooth');
}

function updateWords(item, time) {
  const { words } = item.line;
  if (!item.words.length) return;
  let sung = 0;
  while (sung < words.length && words[sung].t <= time) sung++;
  if (sung === item.sung) return;
  item.words.forEach((word, i) => word.classList.toggle('is-sung', i < sung));
  item.sung = sung;
}

function scrollToActive(behavior) {
  if (performance.now() < S.userScrollUntil) return;
  const { body } = S.ui;
  const node = S.items[S.active]?.node;
  const top = node ? node.offsetTop + node.offsetHeight / 2 - body.clientHeight * 0.42 : 0;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  body.scrollTo({ top: Math.max(0, top), behavior: reduceMotion ? 'auto' : behavior });
}

function setOffset(value) {
  const offset = Math.round(Math.max(-30, Math.min(30, value)) * 100) / 100;
  const { videoId } = S;
  S.result.offset = offset;
  S.ui.offsetLabel.textContent = fmtOffset(offset);
  S.userScrollUntil = 0;
  clearTimeout(S.offsetTimer); // a burst of clicks is stored once
  S.offsetTimer = setTimeout(() => send('lyrics:offset', { videoId, offset }), OFFSET_SAVE_DELAY_MS);
}

// ---- version picker and manual search ---------------------------------------

function openSearch() {
  const { lyrics, guess, candidates = [] } = S.result ?? {};
  const { searchInput, searchStatus } = S.ui;
  searchInput.value = lyrics ? `${lyrics.artist} - ${lyrics.track}` : [guess?.artist, guess?.title].filter(Boolean).join(' - ');
  searchStatus.textContent = candidates.length ? t('otherVersions') : '';
  renderCandidates(candidates);
  setView('search');
  searchInput.focus({ preventScroll: true });
  searchInput.select();
}

const closeSearch = () => (S.result ? showResult(S.result) : load());

async function runSearch() {
  const { root, searchInput, searchStatus, results } = S.ui;
  const query = searchInput.value.trim();
  if (!query) return;
  const { seq } = S;
  searchStatus.textContent = t('searching');
  results.replaceChildren();
  const res = await send('lyrics:search', { videoId: S.videoId, query, duration: videoDuration() });
  if (seq !== S.seq || root.dataset.view !== 'search') return;
  if (res.status !== 'ok') return void (searchStatus.textContent = errorText(res));
  searchStatus.textContent = res.candidates.length ? t('foundCount', res.candidates.length) : t('noResults');
  renderCandidates(res.candidates);
}

function renderCandidates(candidates) {
  const currentId = S.result?.lyrics?.id;
  const row = ({ id, track, artist, album, duration, synced, wordSync }) => {
    const tag = t(wordSync ? 'tagWordSync' : synced ? 'tagSynced' : 'tagPlain');
    return el(
      'button',
      { className: `ytlo-result${id === currentId ? ' is-current' : ''}`, type: 'button', onclick: () => pick(id) },
      el('span', { className: 'ytlo-result-title' }, track),
      el('span', { className: 'ytlo-result-sub' }, [artist, album, duration && fmtTime(duration), tag].filter(Boolean).join(' · ')),
    );
  };
  S.ui.results.replaceChildren(...candidates.map(row));
}

async function pick(id) {
  const { videoId } = S;
  const seq = ++S.seq;
  showLoading();
  const res = await send('lyrics:pick', { videoId, id });
  if (seq === S.seq && videoId === currentVideoId()) showResult(res);
}

// ---- lifecycle -------------------------------------------------------------

function onVideoChange() {
  S.seq++;
  stopLoop();
  Object.assign(S, { result: null, pending: false, items: [], times: [], active: -1 });
  if (!S.enabled) return;
  if (S.videoId) load();
  else closeOverlay(); // left the watch page; lyrics come back with the next video
}

/** YouTube is a single-page app: poll for the things no event reliably announces. */
function tick() {
  ensureButton();
  const videoId = currentVideoId();
  if (videoId !== S.videoId) {
    S.videoId = videoId;
    onVideoChange();
  } else if (S.enabled && S.pending && getPlayer() && !adShowing()) {
    load();
  }
}

document.addEventListener('yt-navigate-finish', tick);
setInterval(tick, 1000);
tick();

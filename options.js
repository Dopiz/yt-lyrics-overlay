// Settings page. Every control is named after the setting it edits and saves on change.
// i18n.js (a classic script loaded first) provides t() and errorText().

import { getSettings, saveSettings } from './lib/settings.js';

const $ = (id) => document.getElementById(id);
const checkedValue = (name) => document.querySelector(`input[name="${name}"]:checked`).value;

// saveSettings is read-modify-write, so saves run one after another; requests wait for the last one.
let lastSave = Promise.resolve();
const save = (patch) => (lastSave = lastSave.then(() => saveSettings(patch)));

/** errorText() plus the remote server's own words, which only this page is given. */
const fullError = (res) => [errorText(res), res.note].filter(Boolean).join('\n');

async function ask(type) {
  await lastSave;
  return (await chrome.runtime.sendMessage({ type }).catch(() => null)) ?? { status: 'error', code: 'no_response' };
}

let toastTimer = 0;
function flash(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 1400);
}

function showProvider(provider) {
  for (const panel of document.querySelectorAll('.provider-panel')) {
    const shownFor = panel.dataset.provider;
    panel.hidden = shownFor === 'any' ? provider === 'none' : shownFor !== provider;
  }
}

// ---- model list --------------------------------------------------------------

/** Offers `ids` in a provider's model control, a <select> or the <datalist> of a free-text field. */
function offerModels(provider, ids = []) {
  const input = $(`${provider}Model`);
  const chosen = input.value;
  (input.list ?? input).replaceChildren(...[...new Set([chosen, ...ids])].filter(Boolean).map((id) => new Option(id)));
  input.value = chosen;
}

/** Asks the selected service which models the key can use. */
async function refreshModels() {
  const provider = checkedValue('provider');
  const status = document.querySelector(`[data-provider="${provider}"] .models-status`);
  if (!status) return;
  status.textContent = t('modelsLoading');
  const res = await ask('ai:models');
  if (provider !== checkedValue('provider')) return;
  if (res.status === 'ok') offerModels(provider, res.models);
  status.textContent =
    res.status === 'ok' ? t('modelsLoaded', res.models.length) : res.code === 'ai_not_configured' ? '' : t('modelsFailed', fullError(res));
}

// ---- controls ----------------------------------------------------------------

/** "https://host/v1/chat/completions/" -> "https://host/v1"; '' unless it is a plain http(s) URL. */
function baseUrl(text) {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!/^https?:$/.test(url?.protocol) || url.username || url.password) return ''; // credentials belong in the key field
  url.search = url.hash = '';
  return url.href.replace(/\/+$/, '').replace(/\/(?:chat\/completions|messages|models)$/, '');
}

const SLIDER_VARS = { fontScale: '--ytlo-scale', widthPct: '--ytlo-w', dim: '--ytlo-dim' };

function updatePreview() {
  for (const [name, cssVar] of Object.entries(SLIDER_VARS)) {
    const { value, nextElementSibling: output } = $(name);
    const isPercent = name === 'widthPct';
    output.textContent = `${isPercent ? value : Math.round(value * 100)}%`;
    $('preview').style.setProperty(cssVar, isPercent ? `${value}%` : value);
  }
}

function show(control, value) {
  if (control.type === 'radio') control.checked = control.value === value;
  else if (control.type === 'checkbox') control.checked = value;
  else if (control.type === 'select-one') control.replaceChildren(new Option(value, value, true, true));
  else control.value = value;
}

function read(control) {
  if (control.type === 'checkbox') return control.checked;
  if (control.type === 'range') return Number(control.value);
  return control.type === 'url' ? baseUrl(control.value) : control.value.trim();
}

const REFRESHES_MODELS = /^(?:provider|customFormat|customUrl|\w+Key)$/;

async function onChange({ target: control }) {
  const { name } = control;
  const value = read(control);
  if (control.type === 'url' && value) {
    control.value = value;
    // Lets the service worker reach an endpoint that sends no CORS headers; ones that do work without it.
    const { protocol, hostname } = new URL(value);
    await chrome.permissions.request({ origins: [`${protocol}//${hostname}/*`] }).catch(() => false);
  }
  await save({ [name]: value });
  flash(t('saved'));
  if (name === 'provider') showProvider(value);
  if (REFRESHES_MODELS.test(name)) refreshModels();
}

async function testConnection() {
  const button = $('test');
  const out = $('testResult');
  button.disabled = true;
  button.textContent = t('testing');
  const res = await ask('ai:test');
  button.disabled = false;
  button.textContent = t('test');
  const ok = res.status === 'ok';
  out.hidden = false;
  out.className = `test-result ${ok ? 'is-ok' : 'is-err'}`;
  out.textContent = ok
    ? [
        t('testOk', res.model, (res.ms / 1000).toFixed(1)),
        t('testInput', res.title),
        t('testOutput', res.guesses ? JSON.stringify(res.guesses, null, 2) : t('testNotSong')),
      ].join('\n')
    : t('testFailed', fullError(res));
}

async function clearCache() {
  const res = await ask('cache:clear');
  $('cacheStatus').textContent = res.status === 'ok' ? t('cacheCleared', res.removed) : errorText(res);
}

function toggleReveal({ target: button }) {
  const input = $(button.dataset.reveal);
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  button.textContent = t(reveal ? 'hide' : 'show');
}

async function init() {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.title = t('actionTitle');
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);

  const settings = await getSettings();
  for (const control of document.querySelectorAll('main [name]')) {
    show(control, settings[control.name]);
    control.addEventListener('change', onChange);
    if (control.type === 'range') control.addEventListener('input', updatePreview);
  }
  for (const button of document.querySelectorAll('[data-reveal]')) button.addEventListener('click', toggleReveal);
  $('test').addEventListener('click', testConnection);
  $('clearCache').addEventListener('click', clearCache);

  showProvider(settings.provider);
  updatePreview();
  refreshModels();
}

init();

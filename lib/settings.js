// Settings live in chrome.storage.local under one key. Only values the user changed
// are stored, so a new default reaches everyone who never touched that field.
// background.js restricts storage to trusted contexts, which keeps the API keys out
// of reach of the content script running inside youtube.com.

const KEY = 'settings';

export const DEFAULTS = Object.freeze({
  provider: 'none', // 'none' | 'anthropic' | 'openai' | 'custom'
  anthropicKey: '',
  anthropicModel: 'claude-haiku-5-5',
  openaiKey: '',
  openaiModel: 'gpt-5-mini',
  customFormat: 'openai', // the API a custom endpoint speaks: 'openai' | 'anthropic'
  customUrl: '',
  customKey: '',
  customModel: '',
  aiMode: 'fallback', // 'fallback': only when rule-based parsing finds nothing | 'always': AI first
  preferTraditional: true,
  fontScale: 1,
  widthPct: 38,
  dim: 1,
});

const readStored = async () => (await chrome.storage.local.get({ [KEY]: {} }))[KEY];

export const getSettings = async () => ({ ...DEFAULTS, ...(await readStored()) });

export const saveSettings = async (patch) => chrome.storage.local.set({ [KEY]: { ...(await readStored()), ...patch } });

// `native` endpoints are the vendors' own APIs, where vendor-only request features are safe to send.
const ENDPOINTS = {
  anthropic: (s) => ({ format: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', key: s.anthropicKey, model: s.anthropicModel, native: true }),
  openai: (s) => ({ format: 'openai', baseUrl: 'https://api.openai.com/v1', key: s.openaiKey, model: s.openaiModel, native: true }),
  custom: (s) => ({ format: s.customFormat, baseUrl: s.customUrl, key: s.customKey, model: s.customModel, native: false }),
};

/**
 * The selected AI service as { format, baseUrl, key, model, native }, or null when it
 * cannot be called yet. A custom endpoint may need no key (a local server).
 */
export function aiEndpoint(settings) {
  const ai = ENDPOINTS[settings.provider]?.(settings);
  return ai?.baseUrl && (ai.key || !ai.native) ? ai : null;
}

/** The endpoint once a model is chosen too, which is what identifying a song needs. */
export function activeAi(settings) {
  const ai = aiEndpoint(settings);
  return ai?.model ? ai : null;
}

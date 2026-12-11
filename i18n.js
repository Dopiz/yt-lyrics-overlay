// Shared by the content script and the options page, which both load it as a classic script.
// Text comes from _locales/<browser UI language>/messages.json, falling back to English.

/** The localized message for `key`; '' once the extension was reloaded and chrome.i18n is gone. */
function t(key, ...substitutions) {
  try {
    return chrome.i18n.getMessage(key, substitutions.map(String));
  } catch {
    return '';
  }
}

/** Text for an error reply { code, detail } from the service worker. */
const errorText = ({ code, detail = '' }) => t(`err_${code}`, detail) || t('err_unknown', detail || code);

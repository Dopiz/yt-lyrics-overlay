/**
 * An error identified by a stable code. The service worker never builds user-facing
 * text; the overlay and the options page translate `err_<code>` through chrome.i18n.
 * `detail` fills the message's placeholder and must be safe to show inside youtube.com.
 * `note` is free text from a remote server and is only ever shown on the settings page.
 */
export function appError(code, detail = '', note = '') {
  return Object.assign(new Error(detail ? `${code}: ${detail}` : code), { code, detail, note });
}

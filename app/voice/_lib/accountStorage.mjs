let suffix = "";

/** Keys webview storage to the signed-in account; empty outside the desktop app. */
export function setAccountScope(/** @type {string} */ id) {
  suffix = id ? `:${id}` : "";
}

export const accountStorage = {
  getItem: (/** @type {string} */ key) => localStorage.getItem(key + suffix),
  setItem: (/** @type {string} */ key, /** @type {string} */ value) => localStorage.setItem(key + suffix, value),
  removeItem: (/** @type {string} */ key) => localStorage.removeItem(key + suffix),
};

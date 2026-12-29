// Device-local preferences for ordinary practice, independent of daily objectives.
const key = (uid, mode) => `chessdrills.training.session.v1.${uid || "guest"}.${mode}`;

export function readSessionPreferences(uid, mode) {
  try { return JSON.parse(window.localStorage.getItem(key(uid, mode))) || {}; }
  catch (_) { return {}; }
}

export function saveSessionPreferences(uid, mode, preferences) {
  try { window.localStorage.setItem(key(uid, mode), JSON.stringify(preferences)); }
  catch (_) {}
}

// Presentation only: never calculate, issue or persist rewards here.
export const PROGRESSION_DISPLAY_UPDATED = "chessdrills:progression-display";
export const PROGRESSION_PREVIEW_FEEDBACK = "chessdrills:progression-preview-feedback";
const snapshots = new Map();

export function validProgression(status) {
  return Boolean(status && Number.isSafeInteger(status.level) && status.level >= 1 &&
    Number.isSafeInteger(status.xp) && status.xp >= 0 &&
    Number.isSafeInteger(status.levelXp) && status.levelXp >= 0 &&
    Number.isSafeInteger(status.levelTargetXp) && status.levelTargetXp > status.levelXp);
}

export function readProgressionDisplay(uid) {
  return uid ? snapshots.get(uid) || null : null;
}

export function clearProgressionDisplay(uid) {
  if (snapshots.delete(uid)) window.dispatchEvent(new CustomEvent(PROGRESSION_DISPLAY_UPDATED, { detail: { uid } }));
}

export function publishProgressionDisplay(uid, status, claim = false) {
  if (!uid) return;
  if (status?.enabled === false) { clearProgressionDisplay(uid); return; }
  if (status?.enabled !== true || !validProgression(status)) return;
  const previous = readProgressionDisplay(uid);
  if (previous && status.xp < previous.xp) return; // delayed refresh cannot roll back a recent award
  const view = { level: status.level, xp: status.xp, levelXp: status.levelXp, levelTargetXp: status.levelTargetXp };
  snapshots.set(uid, view);
  const awardedXp = claim && status.awarded === true && Number.isSafeInteger(status.awardedXp) &&
    status.awardedXp > 0 && (!previous || view.xp > previous.xp) ? status.awardedXp : 0;
  window.dispatchEvent(new CustomEvent(PROGRESSION_DISPLAY_UPDATED, {
    detail: { uid, view, awardedXp, dailyAwarded: Boolean(awardedXp && status.dailyAwarded), recommendationAwarded: Boolean(awardedXp && status.recommendationAwarded), levelUp: Boolean(awardedXp && previous && view.level > previous.level) }
  }));
}

const PREVIEW_KEY = "chessdrills.progressionPreview";
const SAMPLE = Object.freeze({ level: 8, xp: 1215, levelXp: 165, levelTargetXp: 250, preview: true });

export function previewProgression(uid) {
  // Local developer preview only. No calls to Firebase or modification of training history.
  if (process.env.NODE_ENV !== "development" || !uid ||
    !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) return null;
  try {
    const value = new URLSearchParams(window.location.search).get("progressionPreview");
    if (value === "1") sessionStorage.setItem(PREVIEW_KEY, uid);
    else if (value === "0") sessionStorage.removeItem(PREVIEW_KEY);
    return sessionStorage.getItem(PREVIEW_KEY) === uid ? SAMPLE : null;
  } catch (_) { return null; }
}

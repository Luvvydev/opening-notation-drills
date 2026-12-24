// One event per signed-in account, browser, UTC day and activity type.
// Keep the account identifier on the device; do not send it as an event parameter.
import { RECOMMENDATIONS_UPDATED, recordRecommendationActivity } from "../training/recommendations";

const ACTIVITY_EVENT = "chessdrills:training-activity";
const MODES = new Set([
  "openings", "game_review", "review_puzzles", "saved_mistakes",
  "pattern_recognition", "board_vision", "notation", "visualization"
]);
const memoryDays = new Map();

export function reportTrainingActivity(mode, uid, exercise) {
  if (!MODES.has(mode) || typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: { mode, uid, exercise } }));
  } catch (_) {}
}

export function accountAgeBucket(user, now = Date.now()) {
  const created = Date.parse(user?.metadata?.creationTime || "");
  if (!Number.isFinite(created) || created > now) return "unknown";
  const days = Math.floor((now - created) / 86400000);
  return days >= 30 ? "day_30_plus" : "day_" + days;
}

function trackDaily(user, mode, send) {
  if (!user?.uid) return;
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const key = "chessdrills.registered_activity.v1." + user.uid + "." + (mode || "active");
  if (memoryDays.get(key) === day) return;
  try { if (window.localStorage.getItem(key) === day) return; } catch (_) {}
  const params = { account_age_bucket: accountAgeBucket(user, now) };
  if (mode) params.training_mode = mode;
  send(mode ? "registered_training_active" : "registered_user_active", params, user, { persist: false });
  memoryDays.set(key, day);
  try { window.localStorage.setItem(key, day); } catch (_) {}
}

export function installRegisteredActivityTracking(user, send) {
  if (!user?.uid || typeof window === "undefined") return () => {};
  const active = () => {
    if (document.visibilityState !== "hidden") trackDaily(user, null, send);
  };
  const training = event => {
    const { mode, uid, exercise } = event.detail || {};
    if (!MODES.has(mode) || (uid && uid !== user.uid)) return;
    trackDaily(user, null, send);
    trackDaily(user, mode, send);
    if (mode === "notation" || mode === "visualization") recordRecommendationActivity(user.uid, mode, { qualified: mode === "notation" || exercise === "coordinates" });
  };
  const recommendation = event => {
    const detail = event.detail;
    if (!detail || detail.uid !== user.uid || !["impression", "select", "complete", "dismiss"].includes(detail.event)) return;
    send("recommendation_" + detail.event, detail.id ? { activity: detail.id } : {}, user, { persist: false });
  };
  active();
  window.addEventListener(RECOMMENDATIONS_UPDATED, recommendation);
  window.addEventListener("focus", active);
  document.addEventListener("visibilitychange", active);
  window.addEventListener(ACTIVITY_EVENT, training);
  return () => {
    window.removeEventListener(RECOMMENDATIONS_UPDATED, recommendation);
    window.removeEventListener("focus", active);
    document.removeEventListener("visibilitychange", active);
    window.removeEventListener(ACTIVITY_EVENT, training);
  };
}

import { dailyObjectives, mergeDailyObjectives, readDailyObjectives, readDailyVision, readDailyPatterns, VISION_DAILY_TARGET, PATTERN_DAILY_TARGET } from "./dailyObjectives";

const keyFor = uid => "chessdrills.completionFeedback.v1." + uid;
const memory = new Map();
const countFlags = flags => Object.values(flags || {}).filter(value => value === true).length;

function remoteCompleted(remote) {
  const result = mergeDailyObjectives(remote);
  if (countFlags(remote?.visionPositions) >= VISION_DAILY_TARGET) result.vision = true;
  if (countFlags(remote?.patternPositions) >= PATTERN_DAILY_TARGET) result.tactics = true;
  return result;
}

// A completion event, not a loaded/synchronized screen, is the trigger.
export function dailyCompletionNotice({ uid, date, key, completed, remote, membershipActive, storage = window.localStorage }) {
  const objectives = dailyObjectives(membershipActive);
  const objective = objectives.find(item => item.key === key);
  if (!uid || !objective || completed?.[key] !== true) return null;
  const already = remoteCompleted(remote);
  if (already[key]) return null;
  const flags = mergeDailyObjectives(already, completed, readDailyObjectives(uid, date, storage));
  if (readDailyVision(uid, date, remote, storage).count >= VISION_DAILY_TARGET) flags.vision = true;
  if (readDailyPatterns(uid, date, remote, storage).count >= PATTERN_DAILY_TARGET) flags.tactics = true;
  const full = objectives.every(item => flags[item.key]);
  if (full && claimCompletionNotice(uid, date, "daily", storage)) {
    claimCompletionNotice(uid, date, key, storage);
    return { kind: "daily", title: "Daily objectives complete", detail: "All " + objectives.length + " objectives completed" };
  }
  if (claimCompletionNotice(uid, date, key, storage)) return { kind: "objective", title: objective.label + " complete", detail: "Daily objective" };
  return null;
}

export function claimCompletionNotice(uid, date, kind, storage = window.localStorage) {
  if (!uid || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return false;
  const storageKey = keyFor(uid);
  let saved;
  try { saved = JSON.parse(storage.getItem(storageKey) || "null"); } catch (_) {}
  const inMemory = memory.get(uid);
  const seen = { ...(inMemory?.date === date ? inMemory.seen : {}), ...(saved?.date === date ? saved.seen : {}) };
  if (seen[kind] === true) return false;
  const next = { date, seen: { ...seen, [kind]: true } };
  memory.set(uid, next);
  try { storage.setItem(storageKey, JSON.stringify(next)); } catch (_) {}
  return true;
}

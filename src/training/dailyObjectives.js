import { markLineCompletedTodayDetailed } from "../utils/streak";
import { trainingDate } from "./trainingClock";

export const DAILY_OBJECTIVES_UPDATED = "daily-training:updated";
export const VISION_DAILY_TARGET = 5;
export const PATTERN_DAILY_TARGET = 5;
export const MISTAKES_DAILY_TARGET = 5;

const keys = ["vision", "opening", "tactics"];
const storageKey = uid => "chessdrills.dailyObjectives.v1." + uid;

export function mergeDailyObjectives(...sources) {
  const result = {};
  keys.forEach(key => {
    if (sources.some(source => source && source[key] === true)) result[key] = true;
  });
  return result;
}

export function readDailyObjectives(uid, date = trainingDate(uid), storage = window.localStorage) {
  if (!uid) return {};
  try {
    const saved = JSON.parse(storage.getItem(storageKey(uid)));
    return saved && saved.date === date ? mergeDailyObjectives(saved.completed) : {};
  } catch (_) {
    return {};
  }
}

export function recordDailyObjective(uid, key, storage = window.localStorage) {
  if (!uid || !keys.includes(key)) return false;
  const date = trainingDate(uid);
  const previous = readDailyObjectives(uid, date, storage);
  if (previous[key]) return false;
  const completed = { ...previous, [key]: true };
  try { storage.setItem(storageKey(uid), JSON.stringify({ date, completed })); } catch (_) {}
  // Opening training already maintains the streak and activity counter.
  if (key !== "opening") markLineCompletedTodayDetailed({ celebrate: false });
  window.dispatchEvent(new CustomEvent(DAILY_OBJECTIVES_UPDATED, { detail: { uid, date, key, completed } }));
  return true;
}

const visionStorageKey = uid => "chessdrills.dailyVision.v1." + uid;

function mergePositionFlags(...sources) {
  const result = {};
  sources.forEach(source => {
    Object.entries(source || {}).forEach(([id, value]) => {
      if (/^[a-zA-Z0-9_-]+$/.test(id) && value === true) result[id] = true;
    });
  });
  return result;
}

export function readDailyVision(uid, date = trainingDate(uid), remote = {}, storage = window.localStorage) {
  if (!uid) return { positions: {}, count: 0 };
  let local = {};
  try {
    const saved = JSON.parse(storage.getItem(visionStorageKey(uid)));
    if (saved?.date === date) local = saved.positions;
  } catch (_) {}
  const positions = mergePositionFlags(local, remote?.visionPositions);
  const completed = mergeDailyObjectives(readDailyObjectives(uid, date, storage), remote);
  return { positions, count: completed.vision ? VISION_DAILY_TARGET : Math.min(VISION_DAILY_TARGET, Object.keys(positions).length) };
}

export function recordDailyVisionPosition(uid, id, remote = {}, storage = window.localStorage) {
  const date = trainingDate(uid);
  const previous = readDailyVision(uid, date, remote, storage);
  if (!uid || !/^[a-zA-Z0-9_-]+$/.test(id || "") || previous.count >= VISION_DAILY_TARGET || Object.prototype.hasOwnProperty.call(previous.positions, id)) {
    return { ...previous, earned: false };
  }
  const positions = { ...previous.positions, [id]: true };
  const count = Math.min(VISION_DAILY_TARGET, Object.keys(positions).length);
  try { storage.setItem(visionStorageKey(uid), JSON.stringify({ date, positions })); } catch (_) {}
  // Send only monotonic position flags; existing objective and streak handling remains separate.
  window.dispatchEvent(new CustomEvent(DAILY_OBJECTIVES_UPDATED, {
    detail: { uid, date, key: "visionPosition", completed: { visionPositions: { [id]: true } } }
  }));
  const earned = count >= VISION_DAILY_TARGET && recordDailyObjective(uid, "vision", storage);
  return { positions, count, earned };
}

// Clean Pattern Recognition solves accumulate across visits on the same day.
const patternStorageKey = uid => "chessdrills.dailyPatterns.v1." + uid;

export function readDailyPatterns(uid, date = trainingDate(uid), remote = {}, storage = window.localStorage) {
  if (!uid) return { positions: {}, count: 0 };
  let local = {};
  try {
    const saved = JSON.parse(storage.getItem(patternStorageKey(uid)));
    if (saved?.date === date) local = saved.positions;
  } catch (_) {}
  const positions = mergePositionFlags(local, remote?.patternPositions);
  return { positions, count: Math.min(PATTERN_DAILY_TARGET, Object.keys(positions).length) };
}

export function recordDailyPatternPosition(uid, id, remote = {}, storage = window.localStorage) {
  const date = trainingDate(uid);
  const previous = readDailyPatterns(uid, date, remote, storage);
  const completed = mergeDailyObjectives(readDailyObjectives(uid, date, storage), remote);
  if (!uid || !/^[a-zA-Z0-9_-]+$/.test(id || "") || completed.tactics ||
      previous.count >= PATTERN_DAILY_TARGET || Object.prototype.hasOwnProperty.call(previous.positions, id)) {
    return { ...previous, earned: false };
  }
  const positions = { ...previous.positions, [id]: true };
  const count = Math.min(PATTERN_DAILY_TARGET, Object.keys(positions).length);
  try { storage.setItem(patternStorageKey(uid), JSON.stringify({ date, positions })); } catch (_) {}
  window.dispatchEvent(new CustomEvent(DAILY_OBJECTIVES_UPDATED, {
    detail: { uid, date, key: "patternPosition", completed: { patternPositions: { [id]: true } } }
  }));
  const earned = count >= PATTERN_DAILY_TARGET && recordDailyObjective(uid, "tactics", storage);
  return { positions, count, earned };
}

// A separate daily practice counter: saved attempts count, regardless of accuracy.
const mistakeStorageKey = uid => "chessdrills.dailyMistakes.v1." + uid;

export function readDailyMistakes(uid, date = trainingDate(uid), remote = {}, storage = window.localStorage) {
  if (!uid) return { positions: {}, count: 0 };
  let local = {};
  try {
    const saved = JSON.parse(storage.getItem(mistakeStorageKey(uid)));
    if (saved?.date === date) local = saved.positions;
  } catch (_) {}
  const positions = mergePositionFlags(local, remote?.mistakePositions);
  return { positions, count: Math.min(MISTAKES_DAILY_TARGET, Object.keys(positions).length) };
}

export function recordDailyMistakePosition(uid, id, remote = {}, storage = window.localStorage) {
  const date = trainingDate(uid);
  const previous = readDailyMistakes(uid, date, remote, storage);
  if (!uid || !/^[a-zA-Z0-9_-]+$/.test(id || "") || previous.count >= MISTAKES_DAILY_TARGET || Object.prototype.hasOwnProperty.call(previous.positions, id)) return previous;
  const positions = { ...previous.positions, [id]: true };
  try { storage.setItem(mistakeStorageKey(uid), JSON.stringify({ date, positions })); } catch (_) {}
  window.dispatchEvent(new CustomEvent(DAILY_OBJECTIVES_UPDATED, {
    detail: { uid, date, key: "mistakePosition", completed: { mistakePositions: { [id]: true } } }
  }));
  return { positions, count: Math.min(MISTAKES_DAILY_TARGET, Object.keys(positions).length) };
}

// Reconnect only the exact training day's local flags, never another day's work.
export function localDailyTrainingPatch(uid, date = trainingDate(uid)) {
  const completed = readDailyObjectives(uid, date);
  const { positions: visionPositions } = readDailyVision(uid, date);
  if (Object.keys(visionPositions).length) completed.visionPositions = visionPositions;
  const { positions: patternPositions } = readDailyPatterns(uid, date);
  if (Object.keys(patternPositions).length) completed.patternPositions = patternPositions;
  const { positions: mistakePositions } = readDailyMistakes(uid, date);
  if (Object.keys(mistakePositions).length) completed.mistakePositions = mistakePositions;
  return completed;
}

export function personalizedTrainingStatus({ tacticsDone, reviewed, mastery }) {
  const count = Math.min(MISTAKES_DAILY_TARGET, Math.max(0, Number(reviewed) || 0));
  const stats = mastery?.stats;
  const due = Number(stats?.due) || 0;
  const empty = stats?.total === 0;
  const link = empty ? "/my-games" : "/training?mode=mistakes";
  if (tacticsDone) return { message: "Daily Pattern Recognition complete", complete: true, link, action: empty ? "Review a game" : due > 0 ? "More practice" : "Open training" };
  if (count >= MISTAKES_DAILY_TARGET) return { message: `${MISTAKES_DAILY_TARGET} positions reviewed today`, complete: true, link, action: empty ? "Review a game" : due > 0 ? "More practice" : "Open training" };
  if (!mastery) return { message: "Checking your next session…", loading: true, link, action: "Open training" };
  if (mastery.error) return { message: "Couldn’t load your next session.", link, action: "Open training" };
  if (empty) return { message: "Save a mistake from Game Review to start.", link, action: "Review a game" };
  if (!due) return { message: "You’re caught up.", complete: true, link, action: "Open training" };
  return { message: `${count}/${MISTAKES_DAILY_TARGET} reviewed today`, link, action: count ? "Continue practice" : "Train my mistakes" };
}

export function dailyObjectives(membershipActive, completed = {}, visionCount = 0, patternCount = 0) {
  const objectives = [
    { key: "vision", icon: "puzzles", label: "Board Vision", detail: `${completed.vision ? VISION_DAILY_TARGET : visionCount}/${VISION_DAILY_TARGET} positions`, to: completed.vision ? "/training?mode=vision&start=1" : "/training?mode=vision&daily=1&start=1" },
    { key: "opening", icon: "openings", label: "Openings", detail: "Complete 1 line", to: "/openings/library" }
  ];
  if (membershipActive) objectives.push({ key: "tactics", icon: "review", label: "Pattern Recognition", detail: (patternCount > 0 && !completed.tactics ? `${patternCount}/5 puzzles today` : "5 puzzles today") + " or 1 saved mistake (first try, no hints)", to: completed.tactics ? "/training?mode=patterns&start=1" : "/training?mode=patterns&daily=1&start=1" });
  return objectives.map(objective => ({ ...objective, done: completed[objective.key] === true }));
}

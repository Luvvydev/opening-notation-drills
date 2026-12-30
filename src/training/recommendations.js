import { trainingDate } from "./trainingClock";
import { hasTrainingAccounts } from "./trainingAccounts";
import { publicProfileUrl } from "../utils/publicProfileUrl";

export const RECOMMENDATIONS_UPDATED = "chessdrills:recommendations";
const keyFor = uid => "chessdrills.recommendations.v1." + uid;
const ACTIVITIES = {
  rush: { title: "60 Second Rush", detail: "Find targets against the clock", time: "1 min", icon: "puzzles", group: "explore", to: "/training?mode=vision&recommend=rush" },
  threats: { title: "Spot threats", detail: "Find the threats in five positions", time: "3 min", icon: "puzzles", group: "improve", to: "/training?mode=vision&recommend=threats" },
  patterns: { title: "Practice tactics", detail: "Solve three patterns", time: "5 min", icon: "review", group: "improve", to: "/training?mode=patterns&recommend=patterns", premium: true },
  mistakes: { title: "Practice a missed tactic", detail: "Solve one saved mistake (first try, no hints)", time: "3 min", icon: "review", group: "improve", to: "/training?mode=mistakes&recommend=mistakes", premium: true },
  notation: { title: "Practice notation", detail: "Read three moves correctly", time: "2 min", icon: "notation", group: "explore", to: "/practice" },
  visualization: { title: "Find the square", detail: "Identify three squares", time: "1 min", icon: "notation", group: "explore", to: "/practice?exercise=coordinates" },
  avatar: { title: "Upload an avatar", detail: "Personalize your profile", time: "1 min", icon: "profile", group: "personalize", once: true, to: "/profile" },
  accounts: { title: "Link a chess account", detail: "Personalize your training", time: "2 min", icon: "profile", group: "personalize", once: true, to: "/profile#chess-accounts" },
  public_profile: { title: "View your public profile", detail: "See what other players see", time: "1 min", icon: "profile", group: "personalize", once: true },
  customize_profile: { title: "Customize your profile", detail: "Choose a personal display name", time: "1 min", icon: "profile", group: "personalize", once: true, to: "/profile" }
};
const valid = id => Object.prototype.hasOwnProperty.call(ACTIVITIES, id);
const memory = new Map();
const empty = date => ({ date, selected: null, status: "", count: 0, shown: false, offered: {}, used: {}, done: {} });

export function readRecommendations(uid, date = trainingDate(uid), storage = window.localStorage) {
  if (!uid) return empty(date);
  let state;
  try { state = JSON.parse(storage.getItem(keyFor(uid)) || "null"); }
  catch (_) { state = memory.get(uid); }
  if (!state || typeof state !== "object") return empty(date);
  const maps = {};
  for (const name of ["offered", "used", "done"]) {
    maps[name] = {};
    Object.keys(ACTIVITIES).forEach(id => {
      const value = state[name]?.[id];
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) maps[name][id] = value;
    });
  }
  return { ...empty(date), ...maps, ...(state.date === date ? {
    selected: valid(state.selected) ? state.selected : null,
    status: ["selected", "complete", "dismissed"].includes(state.status) ? state.status : "",
    count: Math.max(0, Math.min(3, Number(state.count) || 0)), shown: state.shown === true
  } : {}) };
}

function save(uid, state, event, id, storage) {
  memory.set(uid, state);
  try { storage.setItem(keyFor(uid), JSON.stringify(state)); } catch (_) {}
  try { window.dispatchEvent(new CustomEvent(RECOMMENDATIONS_UPDATED, { detail: { uid, event, id } })); } catch (_) {}
}

// Account-wide discovery is separate from daily completion and XP.
export const DISCOVERY_IDS = Object.freeze(["avatar", "accounts", "public_profile", "customize_profile"]);

export function mergeRecommendationDiscoveries(uid, discoveries, date = trainingDate(uid), storage = window.localStorage) {
  if (!uid || !discoveries) return;
  const state = readRecommendations(uid, date, storage);
  let changed = false;
  for (const id of DISCOVERY_IDS) {
    if (discoveries[id] === true && !state.done[id]) {
      state.done[id] = date;
      changed = true;
    }
  }
  if (changed) save(uid, state, "sync", null, storage);
}

export function recommendationChoices({ uid, date = trainingDate(uid), membershipActive, userDoc, weakness, due, patternUsed, state = readRecommendations(uid, date) }) {
  if (["complete", "dismissed"].includes(state.status)) return [];
  const avatar = Boolean(userDoc?.avatar?.dataUrl || userDoc?.avatarUrl);
  const accounts = hasTrainingAccounts(userDoc?.trainingAccounts);
  const username = typeof userDoc?.username === "string" ? userDoc.username.trim() : "";
  const displayName = typeof userDoc?.displayName === "string" ? userDoc.displayName.trim() : "";
  const customized = Boolean(displayName);
  const threatWeakness = ["hanging", "opponent"].includes(weakness?.key);
  const pool = Object.entries(ACTIVITIES).filter(([id, item]) => {
    if (item.premium && !membershipActive) return false;
    if ((id === "avatar" && avatar) || (id === "accounts" && accounts) || (id === "public_profile" && !username)) return false;
    if (id === "customize_profile" && (!username || customized)) return false;
    if (item.once && state.done[id]) return false;
    if (id === "mistakes" && !due) return false;
    if (id === "patterns" && patternUsed && state.selected !== id) return false;
    if (state.used[id] === date && state.selected !== id) return false;
    return true;
  }).map(([id, item]) => ({ id, ...item,
    ...(id === "public_profile" ? { to: publicProfileUrl(username) } : {}),
    ...(id === "threats" && threatWeakness ? { detail: "Practice threats from your recent games" } : {}) }));
  // Prefer a relevant weakness, a distinct training mode and missing profile
  // setup. Oldest offered activities win ties so the same tasks rotate.
  const rank = item => {
    if (item.id === state.selected) return -100;
    if (item.id === "mistakes" && due) return -3;
    if (item.id === "threats" && threatWeakness) return -2;
    return 0;
  };
  pool.sort((a, b) => rank(a) - rank(b) ||
    Number(state.offered[b.id] === date) - Number(state.offered[a.id] === date) ||
    (state.offered[a.id] || "").localeCompare(state.offered[b.id] || ""));
  const chosen = [];
  for (const group of ["improve", "explore", "personalize"]) {
    const item = pool.find(candidate => candidate.group === group);
    if (item) chosen.push(item);
  }
  const selected = pool.find(item => item.id === state.selected);
  if (selected && !chosen.includes(selected)) chosen.unshift(selected);
  for (const item of pool) if (chosen.length < 3 && !chosen.includes(item)) chosen.push(item);
  // Fill spare slots with repeatable verified training, not completed discoveries.
  for (const id of ["threats", "patterns", "rush"]) {
    if (chosen.length >= 3) break;
    const item = ACTIVITIES[id];
    if (chosen.some(candidate => candidate.id === id) || (item.premium && !membershipActive)) continue;
    chosen.push({ id, ...item });
  }
  return chosen.slice(0, 3);
}

export function markRecommendationImpression(uid, ids, date = trainingDate(uid), storage = window.localStorage) {
  if (!uid || !ids.length) return;
  const state = readRecommendations(uid, date, storage);
  if (state.shown || state.status === "dismissed" || state.status === "complete") return;
  state.shown = true;
  ids.filter(valid).forEach(id => { state.offered[id] = date; });
  save(uid, state, "impression", null, storage);
}

export function selectRecommendation(uid, id, date = trainingDate(uid), storage = window.localStorage) {
  if (!uid || !valid(id)) return false;
  const state = readRecommendations(uid, date, storage);
  if (state.status === "complete" || state.status === "dismissed" || (ACTIVITIES[id].once && state.done[id])) return false;
  if (state.selected === id) return true;
  state.selected = id;
  state.status = "selected";
  state.count = 0;
  save(uid, state, "select", id, storage);
  return true;
}

export function dismissRecommendations(uid, date = trainingDate(uid), storage = window.localStorage) {
  if (!uid) return;
  const state = readRecommendations(uid, date, storage);
  if (["complete", "dismissed"].includes(state.status)) return;
  state.status = "dismissed";
  save(uid, state, "dismiss", null, storage);
}

// Client-side engagement only. Never forward these events as verified XP.
export function recordRecommendationActivity(uid, id, { qualified = true, count = 1, date = trainingDate(uid), storage = window.localStorage } = {}) {
  if (!uid || !valid(id)) return false;
  const state = readRecommendations(uid, date, storage);
  const previouslyUsed = state.used[id] === date;
  state.used[id] = date;
  const newDiscovery = ACTIVITIES[id].once && qualified && !state.done[id];
  if (newDiscovery) state.done[id] = date;
  const selected = state.selected === id && state.status === "selected" && (!ACTIVITIES[id].once || newDiscovery);
  const offeredDiscovery = newDiscovery && state.offered[id] === date && !["complete", "dismissed"].includes(state.status);
  if ((selected || offeredDiscovery) && qualified) {
    if (offeredDiscovery && !selected) { state.selected = id; state.count = 0; }
    const target = ["notation", "visualization"].includes(id) ? 3 : 1;
    state.count = Math.min(target, state.count + count);
    if (state.count >= target) {
      state.status = "complete";
      save(uid, state, "complete", id, storage);
      return true;
    }
  }
  if (!previouslyUsed || selected || newDiscovery) save(uid, state, "activity", id, storage);
  return false;
}

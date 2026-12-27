import { httpsCallable } from "firebase/functions";
import { auth, functions } from "../firebase";
import { RECOMMENDATIONS_UPDATED, DISCOVERY_IDS, readRecommendations } from "./recommendations";
import { configureTrainingClock } from "./trainingClock";
import { clearProgressionDisplay, publishProgressionDisplay } from "./progressionPresentation";

let cachedUid;
let cachedStatus;
let prefetchedStatus;
let enabled = false;
let pending = false;
let lastRefresh = 0;
let generation = 0;
let claimTail = Promise.resolve();

function resetClock(uid) {
  if (cachedUid !== uid) return;
  generation++;
  cachedUid = undefined;
  cachedStatus = undefined;
  prefetchedStatus = undefined;
  enabled = false;
  pending = false;
  lastRefresh = 0;
  configureTrainingClock(uid, null);
  clearProgressionDisplay(uid);
}

function selectAccount(uid) {
  if (!uid || auth?.currentUser?.uid !== uid) return false;
  if (cachedUid !== uid) {
    resetClock(cachedUid);
    cachedUid = uid;
  }
  return true;
}

// Read the server snapshot while account sync runs. Clock initialization and
// discovery claims still wait for the existing account-sync boundary.
export function installProgressionDisplay(uid) {
  if (!selectAccount(uid)) return undefined;
  if (!cachedStatus && !prefetchedStatus) {
    const attemptGeneration = generation;
    const request = Promise.resolve().then(() => httpsCallable(functions, "progressionStatus")({}))
      .then(result => {
        if (generation === attemptGeneration && cachedUid === uid && auth?.currentUser?.uid === uid) {
          publishProgressionDisplay(uid, result.data);
          return result;
        }
      }).catch(() => {
        // If the background request failed before sync finished, allow the
        // normal clock installer to retry instead of consuming that failure.
        if (prefetchedStatus === request) prefetchedStatus = undefined;
      });
    prefetchedStatus = request;
  }
  return () => resetClock(uid);
}

export function loadProgressionClock(uid, refresh = false) {
  if (!selectAccount(uid)) return Promise.resolve(false);
  // Disabled progression makes one status request per sign-in. Active clocks
  // resynchronize after a device wakes, reconnects, or returns to the tab.
  if (!cachedStatus || (refresh && enabled && !pending && Math.abs(Date.now() - lastRefresh) >= 60000)) {
    const attemptGeneration = generation;
    const isCurrent = () => generation === attemptGeneration && cachedUid === uid && auth?.currentUser?.uid === uid;
    pending = true;
    const prefetched = prefetchedStatus;
    const request = prefetched || Promise.resolve().then(() => httpsCallable(functions, "progressionStatus")({}));
    prefetchedStatus = undefined;
    cachedStatus = request
      .then(async result => {
        if (!isCurrent()) return false;
        if (!result) throw new Error("progression_status_unavailable");
        let status = result.data;
        // The XP snapshot can render before an uninitialized clock is pinned.
        if (!prefetched && status?.enabled && !status.timeZone) publishProgressionDisplay(uid, status);
        if (status?.enabled && !status.timeZone && isCurrent()) {
          const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
          // Clock initialization returns time-zone fields, not the XP snapshot.
          status = { ...status, ...(await httpsCallable(functions, "progressionClock")({ timeZone })).data };
        }
        if (!isCurrent()) return false;
        configureTrainingClock(uid, status);
        enabled = status?.enabled === true && Boolean(status.timeZone) && Number.isSafeInteger(status.serverNowMs);
        publishProgressionDisplay(uid, enabled ? status : { enabled: false });
        lastRefresh = Date.now();
        return enabled;
      })
      .catch(() => { if (isCurrent()) cachedStatus = undefined; return false; })
      .finally(() => { if (isCurrent()) pending = false; });
  }
  return cachedStatus;
}

export function installProgressionClock(uid) {
  if (!uid) return undefined;
  void loadProgressionClock(uid);
  const refresh = () => { void loadProgressionClock(uid, true); };
  const visible = () => { if (!document.hidden) refresh(); };
  const claimDiscovery = () => {
    const state = readRecommendations(uid);
    if (state.status === "complete" && DISCOVERY_IDS.includes(state.selected) && state.done[state.selected] === state.date) {
      void submit(uid, "progressionProfileRecommendation", { id: state.selected });
    }
  };
  const recommendationChanged = event => {
    if (event.detail?.uid === uid && event.detail.event === "complete") claimDiscovery();
  };
  window.addEventListener(RECOMMENDATIONS_UPDATED, recommendationChanged);
  window.addEventListener("focus", claimDiscovery);
  claimDiscovery();
  window.addEventListener("focus", refresh);
  window.addEventListener("online", refresh);
  document.addEventListener("visibilitychange", visible);
  return () => {
    window.removeEventListener(RECOMMENDATIONS_UPDATED, recommendationChanged);
    window.removeEventListener("focus", claimDiscovery);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("online", refresh);
    document.removeEventListener("visibilitychange", visible);
    resetClock(uid);
  };
}

async function submit(uid, name, data) {
  const status = loadProgressionClock(uid);
  const attemptGeneration = generation;
  if (!(await status) || generation !== attemptGeneration || auth?.currentUser?.uid !== uid) return;
  // Preserve solve order across the daily/recommendation boundary in this tab.
  const attempt = claimTail.then(async () => {
    if (generation !== attemptGeneration || auth?.currentUser?.uid !== uid) return;
    const result = (await httpsCallable(functions, name)(data)).data;
    if (generation === attemptGeneration && auth?.currentUser?.uid === uid) publishProgressionDisplay(uid, result, true);
    return result;
  }).catch(() => {
    // Training never depends on progression.
  });
  claimTail = attempt;
  return attempt;
}

export async function submitVisionProgression(uid, id, mode, squares, recommendation, rushSession) {
  const rushId = rushSession ? await rushSession : null;
  return submit(uid, "progressionVision", { id, mode, squares,
    ...(recommendation === "threats" ? { recommendation } : {}), ...(rushId ? { rushId } : {}) });
}

export async function startRushProgression(uid) {
  const result = await submit(uid, "progressionRush", { action: "start" });
  return result?.sessionId || null;
}

export async function finishRushProgression(uid, rushSession) {
  const sessionId = await rushSession;
  if (!sessionId) return;
  const data = { action: "finish", sessionId };
  const result = await submit(uid, "progressionRush", data);
  if (result?.retryAfterMs > 0 && result.retryAfterMs <= 60000) {
    await new Promise(resolve => setTimeout(resolve, result.retryAfterMs + 100));
    return submit(uid, "progressionRush", data);
  }
}

export function submitPracticeProgression(uid, data) {
  return submit(uid, "progressionPractice", data);
}

export function submitMultiplayerProgression(uid, gameId) {
  return submit(uid, "progressionMultiplayer", { gameId });
}

import { httpsCallable } from "firebase/functions";
import { auth, functions } from "../firebase";
import { configureTrainingClock } from "./trainingClock";

let cachedUid;
let cachedStatus;
let claimTail = Promise.resolve();

export function loadProgressionClock(uid) {
  if (!uid || auth?.currentUser?.uid !== uid) return Promise.resolve(false);
  if (cachedUid !== uid || !cachedStatus) {
    cachedUid = uid;
    cachedStatus = httpsCallable(functions, "progressionStatus")({})
      .then(async result => {
        let status = result.data;
        if (status?.enabled && !status.timeZone && auth?.currentUser?.uid === uid) {
          const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
          status = (await httpsCallable(functions, "progressionClock")({ timeZone })).data;
        }
        if (auth?.currentUser?.uid !== uid) return false;
        configureTrainingClock(uid, status);
        return status?.enabled === true && Boolean(status.timeZone);
      })
      .catch(() => { if (cachedUid === uid) cachedStatus = undefined; return false; });
  }
  return cachedStatus;
}

async function submit(uid, name, data) {
  if (!(await loadProgressionClock(uid)) || auth?.currentUser?.uid !== uid) return;
  // Preserve solve order across the daily/recommendation boundary in this tab.
  const attempt = claimTail.then(async () => {
    if (auth?.currentUser?.uid !== uid) return;
    return (await httpsCallable(functions, name)(data)).data;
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

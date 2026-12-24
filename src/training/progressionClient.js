import { httpsCallable } from "firebase/functions";
import { auth, functions } from "../firebase";

let cachedUid;
let cachedStatus;
let claimTail = Promise.resolve();

async function submit(uid, name, data) {
  if (!uid || auth?.currentUser?.uid !== uid) return;
  if (cachedUid !== uid || !cachedStatus) {
    cachedUid = uid;
    cachedStatus = httpsCallable(functions, "progressionStatus")({})
      .then(result => result.data?.enabled === true)
      .catch(() => false);
  }
  if (!(await cachedStatus) || auth?.currentUser?.uid !== uid) return;
  // Preserve solve order across the daily/recommendation boundary in this tab.
  const attempt = claimTail.then(async () => {
    if (auth?.currentUser?.uid !== uid) return;
    await httpsCallable(functions, name)(data);
  }).catch(() => {
    // Training never depends on progression.
  });
  claimTail = attempt;
  return attempt;
}

export function submitVisionProgression(uid, id, mode, squares, recommendation) {
  return submit(uid, "progressionVision", { id, mode, squares,
    ...(recommendation === "threats" ? { recommendation } : {}) });
}

export function submitPracticeProgression(uid, data) {
  return submit(uid, "progressionPractice", data);
}

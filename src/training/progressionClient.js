import { httpsCallable } from "firebase/functions";
import { auth, functions } from "../firebase";

let cachedUid;
let cachedStatus;
export async function submitVisionProgression(uid, id, mode, squares) {
  if (!uid || auth?.currentUser?.uid !== uid) return;
  if (cachedUid !== uid || !cachedStatus) {
    cachedUid = uid;
    cachedStatus = httpsCallable(functions, "progressionStatus")({})
      .then(result => result.data?.enabled === true)
      .catch(() => false);
  }
  if (!(await cachedStatus) || auth?.currentUser?.uid !== uid) return;
  try {
    await httpsCallable(functions, "progressionVision")({ id, mode, squares });
  } catch (_) {
    // Training never depends on progression.
  }
}

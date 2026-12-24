import { doc, onSnapshot, setDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { DISCOVERY_IDS, RECOMMENDATIONS_UPDATED, mergeRecommendationDiscoveries, readRecommendations } from "./recommendations";

export function installRecommendationDiscoverySync(uid) {
  if (!uid) return undefined;
  const ref = doc(db, "users", uid, "recommendationHistory", "discovery");
  let active = true;
  let known = null;
  const pending = new Set();
  const sync = () => {
    if (!active || known === null || auth?.currentUser?.uid !== uid) return;
    const fields = {};
    const done = readRecommendations(uid).done;
    for (const id of DISCOVERY_IDS) {
      if (done[id] && known[id] !== true && !pending.has(id)) {
        fields[id] = true;
        pending.add(id);
      }
    }
    if (!Object.keys(fields).length) return;
    setDoc(ref, fields, { merge: true }).then(() => {
      if (known !== null) Object.assign(known, fields);
    }).catch(() => {
      // Local history remains available; retry on a later event or next sign-in.
    }).finally(() => {
      Object.keys(fields).forEach(id => pending.delete(id));
    });
  };
  const unsubscribe = onSnapshot(ref, snapshot => {
    if (!active || auth?.currentUser?.uid !== uid) return;
    known = snapshot.exists() ? snapshot.data() : {};
    mergeRecommendationDiscoveries(uid, known);
    sync();
  }, () => { known = null; });
  const changed = event => {
    if (event.detail?.uid === uid) sync();
  };
  window.addEventListener(RECOMMENDATIONS_UPDATED, changed);
  window.addEventListener("focus", sync);
  return () => {
    active = false;
    unsubscribe();
    window.removeEventListener(RECOMMENDATIONS_UPDATED, changed);
    window.removeEventListener("focus", sync);
  };
}

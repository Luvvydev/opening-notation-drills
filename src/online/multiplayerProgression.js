import { useEffect } from "react";
import { auth } from "../firebase";
import { submitMultiplayerProgression } from "../training/progressionClient";

const KEY = "chessdrills.onlineProgression.pending.v1.";
const MAX_AGE = 7 * 86400000;
const VALID = /^[A-Za-z0-9]{8}$/;
const busy = new Set();

function storageKey(session) { return KEY + session.uid + "." + session.account.id; }
function readPending(key) {
  try {
    const list = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(list) ? list.filter(item => VALID.test(item?.id || "") && Number.isFinite(item.at) &&
      Date.now() - item.at < MAX_AGE).slice(-100) : [];
  } catch (_) { return []; }
}
function savePending(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch (_) {}
}
export function enqueueMultiplayerGame(session, id) {
  if (!VALID.test(id || "")) return;
  const key = storageKey(session);
  const pending = readPending(key);
  if (!pending.some(item => item.id === id)) savePending(key, [...pending, { id, at: Date.now() }]);
}

// Rewards never block a game or postgame navigation. Unavailable verification
// retries on the next idle/finished visit, not during matchmaking or live play.
export function useMultiplayerProgression(session, view) {
  const uid = session?.uid, accountId = session?.account?.id;
  const finished = view.phase === "finished" && view.position?.ply >= 2 &&
    !["aborted", "noStart", "cheat"].includes(view.game?.state?.status);
  const id = finished ? view.gameId : null;
  const idle = view.phase === "idle" || view.phase === "finished";
  useEffect(() => {
    if (!uid || !accountId || !idle) return undefined;
    const account = { uid, account: { id: accountId } };
    const key = storageKey(account);
    if (id) enqueueMultiplayerGame(account, id);
    let active = true, timer;
    const check = async () => {
      if (!active || auth.currentUser?.uid !== uid) return;
      if (busy.has(key)) { timer = setTimeout(check, 3500); return; }
      const entry = readPending(key)[0];
      if (!entry) return;
      busy.add(key);
      let verified = false;
      try {
        const result = await submitMultiplayerProgression(uid, entry.id);
        if (result?.counted || result?.duplicate || result?.ineligible) {
          savePending(key, readPending(key).filter(item => item.id !== entry.id));
          verified = true;
        }
      } catch (_) { /* retain for retry */ }
      finally {
        busy.delete(key);
        if (active) timer = setTimeout(check, verified ? 3500 : 60000);
      }
    };
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [uid, accountId, idle, id]);
}

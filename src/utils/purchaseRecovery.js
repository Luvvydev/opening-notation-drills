import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import { isLocalTest, trackVerifiedPurchase } from "./trackEvent";

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const COOLDOWN_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const records = new Map();
const inFlight = new Set();

function isRecent(startedAt, now) {
  return Number.isFinite(startedAt) && startedAt > 0 && startedAt < now && now - startedAt <= WINDOW_MS;
}

// Membership alone is not a purchase. Limit recovery to an activated subscription
// that matches the same recent checkout the existing server callable validates.
export function getRecoverableCheckout(user, userDoc, now = Date.now()) {
  if (!user?.uid || !userDoc?.membershipActive || userDoc.membershipTier !== "member") return null;
  const subscriptionId = userDoc.pendingPaypalSubscriptionId;
  if (typeof subscriptionId !== "string" || !subscriptionId || subscriptionId.length > 128 ||
      subscriptionId !== userDoc.paypalSubscriptionId) return null;
  const createdAt = userDoc.pendingPaypalCreatedAt;
  const startedAt = typeof createdAt?.toMillis === "function" ? createdAt.toMillis() : 0;
  return isRecent(startedAt, now) ? { subscriptionId, startedAt } : null;
}

function keyFor(user, subscriptionId) {
  return "chessdrills.purchase_recovery.v1." + user.uid + "." + subscriptionId;
}

function readRecord(key) {
  const cached = records.get(key) || {};
  try {
    const stored = JSON.parse(window.localStorage.getItem(key) || "{}");
    // Keep successful markers from another tab and in-memory throttles.
    return {
      complete: !!(cached.complete || stored.complete),
      attempts: Math.max(cached.attempts || 0, stored.attempts || 0),
      lastAttempt: Math.max(cached.lastAttempt || 0, stored.lastAttempt || 0)
    };
  } catch (_) { return cached; }
}

function writeRecord(key, patch) {
  const record = { ...readRecord(key), ...patch };
  records.set(key, record);
  try { window.localStorage.setItem(key, JSON.stringify(record)); } catch (_) {}
}

// Called after the existing payment-return tracking has queued successfully.
export function rememberPurchaseTracked(user, subscriptionId) {
  if (isLocalTest() || !user?.uid || !subscriptionId) return;
  writeRecord(keyFor(user, subscriptionId), { complete: true });
}

// Read-only verification: no membership writes, charge creation, timers, or
// background polling. Retry only on a later visible visit/focus, at most 3 times
// for this checkout in the current browser.
export function installPurchaseRecovery(user, subscriptionId, startedAt) {
  if (isLocalTest() || !user?.uid || !subscriptionId || !isRecent(startedAt, Date.now())) return () => {};
  const key = keyFor(user, subscriptionId);
  let cancelled = false;
  async function recover() {
    const now = Date.now();
    if (cancelled || document.visibilityState === "hidden" || !isRecent(startedAt, now) || inFlight.has(key)) return;
    const record = readRecord(key);
    if (record.complete || record.attempts >= MAX_ATTEMPTS ||
        (record.lastAttempt && now - record.lastAttempt < COOLDOWN_MS)) return;
    writeRecord(key, { attempts: (record.attempts || 0) + 1, lastAttempt: now });
    inFlight.add(key);
    try {
      const verify = httpsCallable(functions, "getPaypalPurchase");
      const result = await verify({ subscriptionId });
      if (cancelled || !result?.data?.purchase) return;
      // Only the existing authenticated callable can supply the payment.
      if (await trackVerifiedPurchase(result.data.purchase, user)) {
        rememberPurchaseTracked(user, subscriptionId);
      }
    } catch (_) {
      // Analytics failure cannot block navigation or change membership.
    } finally {
      inFlight.delete(key);
    }
  }

  window.addEventListener("focus", recover);
  document.addEventListener("visibilitychange", recover);
  recover();
  return () => {
    cancelled = true;
    window.removeEventListener("focus", recover);
    document.removeEventListener("visibilitychange", recover);
  };
}

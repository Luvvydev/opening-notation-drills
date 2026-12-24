const crypto = require("crypto");

const SCHEMA_VERSION = 1;
// A release must deliberately set a server-side launch time. Do not enable
// until the verified activity adapters and the final earning rules are ready.
const LAUNCH_AT_MS = null;
const XP = Object.freeze({ position: 5, daily: 50, recommendation: 25, review: 15 });

function isActive(launchAtMs, nowMs) {
  return Number.isSafeInteger(launchAtMs) && launchAtMs > 0 &&
    Number.isSafeInteger(nowMs) && nowMs >= launchAtMs;
}

function assertXp(xp) {
  if (!Number.isSafeInteger(xp) || xp < 0) throw new Error("invalid_progression_xp");
}

function threshold(level) {
  const steps = BigInt(level - 1);
  return 75n * steps + 25n * steps * (steps - 1n) / 2n;
}

// Provisional curve: first daily can reach Level 2; each successive level
// needs 25 more XP. Calculate from lifetime XP, never from a client level.
function levelProgress(xp) {
  assertXp(xp);
  const total = BigInt(xp);
  let low = 1, high = 2;
  while (threshold(high) <= total) high *= 2;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (threshold(middle) <= total) low = middle;
    else high = middle;
  }
  const start = threshold(low);
  const next = threshold(low + 1);
  return { level: low, xp, levelXp: Number(total - start), levelTargetXp: Number(next - start) };
}

function isValidUid(uid) {
  return typeof uid === "string" && uid.length > 0 && uid.length <= 128 &&
    uid !== "." && uid !== ".." && !uid.includes("/") && !/^__.*__$/.test(uid);
}

function readXp(snap) {
  if (!snap.exists) return 0;
  const data = snap.data();
  if (data.schemaVersion !== SCHEMA_VERSION) throw new Error("unsupported_progression_schema");
  assertXp(data.xp);
  return data.xp;
}

// Only called with evidence already verified by trusted server code. A server
// timestamp and canonical identity must come from that adapter, NOT raw client
// claims. No exported Firebase callable grants rewards in this phase.
// UTC is provisional; align the final day policy with daily objectives before launch.
function rewardIdentity(activity, nowMs, launchAtMs) {
  if (!activity || !Object.prototype.hasOwnProperty.call(XP, activity.kind) ||
      !Number.isSafeInteger(activity.occurredAtMs) ||
      activity.occurredAtMs < launchAtMs || activity.occurredAtMs > nowMs) {
    throw new Error("invalid_verified_activity");
  }
  const { kind, occurredAtMs, canonicalId } = activity;
  const day = new Date(occurredAtMs).toISOString().slice(0, 10);
  let identity;
  if (kind === "position" || kind === "review") {
    if (typeof canonicalId !== "string" || canonicalId.length < 1 || canonicalId.length > 256) {
      throw new Error("invalid_canonical_activity_id");
    }
    // Adapters must normalize identical positions across training modes.
    identity = kind === "position" ? [kind, day, canonicalId] : [kind, canonicalId];
  } else {
    // One full daily and one recommendation, regardless of choice, per day.
    identity = [kind, day];
  }
  return { kind, day, xp: XP[kind],
    id: crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex") };
}

function createProgressionService({ db, timestamp, now = Date.now, launchAtMs = LAUNCH_AT_MS }) {
  const stateRef = uid => db.collection("users").doc(uid).collection("progression").doc("state");

  async function status(uid) {
    if (!isValidUid(uid)) throw new Error("invalid_progression_uid");
    if (!isActive(launchAtMs, now())) return { enabled: false, ...levelProgress(0) };
    return { enabled: true, ...levelProgress(readXp(await stateRef(uid).get())) };
  }

  // Internal API only. Future adapters must verify the activity, account and
  // entitlement before calling it. Keep all reads ahead of transaction writes.
  async function awardVerifiedActivity(uid, activity) {
    if (!isValidUid(uid)) throw new Error("invalid_progression_uid");
    const nowMs = now();
    if (!isActive(launchAtMs, nowMs)) return { enabled: false, awarded: false };
    const reward = rewardIdentity(activity, nowMs, launchAtMs);
    const userRef = db.collection("users").doc(uid);
    const state = stateRef(uid);
    const receipt = userRef.collection("progressionReceipts").doc(reward.id);
    const publicRef = db.collection("publicProgression").doc(uid);
    return db.runTransaction(async tx => {
      const [user, current, existing] = await Promise.all([
        tx.get(userRef), tx.get(state), tx.get(receipt)
      ]);
      if (!user.exists) throw new Error("progression_account_missing");
      const previousXp = readXp(current);
      if (existing.exists) return { enabled: true, awarded: false, duplicate: true, ...levelProgress(previousXp) };
      const next = levelProgress(previousXp + reward.xp);
      tx.create(receipt, { schemaVersion: SCHEMA_VERSION, kind: reward.kind,
        day: reward.day, xp: reward.xp, createdAt: timestamp() });
      tx.set(state, { schemaVersion: SCHEMA_VERSION, xp: next.xp, updatedAt: timestamp() }, { merge: true });
      // No private activities, timestamps, streak protection or weaknesses.
      tx.set(publicRef, { schemaVersion: SCHEMA_VERSION, xp: next.xp, level: next.level });
      return { enabled: true, awarded: true, awardedXp: reward.xp, ...next };
    });
  }

  return { status, awardVerifiedActivity };
}

function createProgressionStatusHandler({ service, HttpsError }) {
  return async (data, context) => {
    if (!context || !context.auth || !context.auth.uid) {
      throw new HttpsError("unauthenticated", "sign_in_required");
    }
    // Read only, self only. Do not accept IDs, activity, XP or other arguments.
    if (data !== undefined && data !== null &&
        (typeof data !== "object" || Array.isArray(data) || Object.keys(data).length)) {
      throw new HttpsError("invalid-argument", "invalid_progression_request");
    }
    return service.status(context.auth.uid);
  };
}

module.exports = { levelProgress, createProgressionService, createProgressionStatusHandler };

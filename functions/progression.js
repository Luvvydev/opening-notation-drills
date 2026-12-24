const crypto = require("crypto");
const { nextBudget, advanceTrainingDay } = require("./progressionTraining");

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
      // A board shared by Vision and Pattern Recognition earns base XP once,
      // but may still count toward each distinct daily category once.
      let extraCategoryRef = null;
      if (existing.exists) {
        const originalCategory = existing.data().trainingCategory;
        const category = activity.training?.category;
        if (!["vision", "pattern"].includes(originalCategory) || !["vision", "pattern"].includes(category) ||
            originalCategory === category) return { enabled: true, awarded: false, duplicate: true, ...levelProgress(previousXp) };
        const id = crypto.createHash("sha256").update(JSON.stringify(["category", reward.id, category])).digest("hex");
        extraCategoryRef = userRef.collection("progressionReceipts").doc(id);
        if ((await tx.get(extraCategoryRef)).exists) return { enabled: true, awarded: false, duplicate: true, ...levelProgress(previousXp) };
      }
      let trainingDay, trainingBudget;
      const bonuses = [];
      if (activity.training) {
        if (reward.kind !== "position" || reward.day !== new Date(nowMs).toISOString().slice(0, 10)) throw new Error("invalid_training_reward");
        const previous = current.exists ? current.data() : {};
        const training = extraCategoryRef ? { ...activity.training, recommendation: null } : activity.training;
        const result = advanceTrainingDay(previous.trainingDay, reward.day, training, user.data(), nowMs);
        if (!result) return { enabled: true, awarded: false, ineligible: true, ...levelProgress(previousXp) };
        trainingBudget = nextBudget(previous.trainingBudget, nowMs);
        if (!trainingBudget) return { enabled: true, awarded: false, rateLimited: true, ...levelProgress(previousXp) };
        trainingDay = result.state;
        for (const kind of ["daily", "recommendation"]) {
          if (!result[kind]) continue;
          const bonus = rewardIdentity({ kind, occurredAtMs: activity.occurredAtMs }, nowMs, launchAtMs);
          const ref = userRef.collection("progressionReceipts").doc(bonus.id);
          if (!(await tx.get(ref)).exists) bonuses.push({ ...bonus, ref });
        }
      }
      const baseXp = extraCategoryRef ? 0 : reward.xp;
      const awardedXp = baseXp + bonuses.reduce((sum, item) => sum + item.xp, 0);
      const next = levelProgress(previousXp + awardedXp);
      tx.create(extraCategoryRef || receipt, { schemaVersion: SCHEMA_VERSION,
        kind: extraCategoryRef ? "trainingEvidence" : reward.kind,
        day: reward.day, xp: baseXp, createdAt: timestamp(),
        ...(activity.training ? { trainingCategory: activity.training.category } : {}) });
      for (const bonus of bonuses) tx.create(bonus.ref, { schemaVersion: SCHEMA_VERSION, kind: bonus.kind,
        day: bonus.day, xp: bonus.xp, createdAt: timestamp() });
      tx.set(state, { schemaVersion: SCHEMA_VERSION, xp: next.xp, updatedAt: timestamp(),
        ...(trainingDay ? { trainingDay, trainingBudget } : {}) }, { merge: true });
      // No private activities, timestamps, streak protection or weaknesses.
      tx.set(publicRef, { schemaVersion: SCHEMA_VERSION, xp: next.xp, level: next.level });
      return { enabled: true, awarded: awardedXp > 0, awardedXp, ...next,
        ...(extraCategoryRef ? { duplicate: true, counted: true } : {}),
        ...(trainingDay ? { dailyAwarded: bonuses.some(b => b.kind === "daily"),
          recommendationAwarded: bonuses.some(b => b.kind === "recommendation") } : {}) };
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

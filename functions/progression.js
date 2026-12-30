const crypto = require("crypto");
const { nextBudget, advanceTrainingDay } = require("./progressionTraining");
const { normalizeTimeZone, trainingDay: dayFor } = require("./progressionClock");

const SCHEMA_VERSION = 1;
// A release must deliberately set a server-side launch time. Do not enable
// until the verified activity adapters and the final earning rules are ready.
const LAUNCH_AT_MS = Date.UTC(2026, 11, 24, 19, 0);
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
// The account clock is pinned before reward identity is derived.
function rewardIdentity(activity, nowMs, launchAtMs, timeZone = "UTC") {
  if (!activity || !Object.prototype.hasOwnProperty.call(XP, activity.kind) ||
      !Number.isSafeInteger(activity.occurredAtMs) ||
      activity.occurredAtMs < launchAtMs || activity.occurredAtMs > nowMs) {
    throw new Error("invalid_verified_activity");
  }
  const { kind, occurredAtMs, canonicalId } = activity;
  const day = dayFor(occurredAtMs, timeZone);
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
    const snap = await stateRef(uid).get();
    const xp = readXp(snap);
    const timeZone = snap.exists ? snap.data().timeZone : undefined;
    return { enabled: true, ...levelProgress(xp),
      ...(timeZone ? { timeZone: normalizeTimeZone(timeZone), serverNowMs: now() } : {}) };
  }

  async function initializeClock(uid, requestedZone) {
    if (!isValidUid(uid)) throw new Error("invalid_progression_uid");
    const nowMs = now();
    if (!isActive(launchAtMs, nowMs)) return { enabled: false };
    const requested = normalizeTimeZone(requestedZone);
    const userRef = db.collection("users").doc(uid);
    const ref = stateRef(uid);
    return db.runTransaction(async tx => {
      const [user, snap] = await Promise.all([tx.get(userRef), tx.get(ref)]);
      if (!user.exists) throw new Error("progression_account_missing");
      const xp = readXp(snap);
      const pinned = snap.exists ? snap.data().timeZone : undefined;
      const timeZone = pinned ? normalizeTimeZone(pinned) : xp > 0 ? "UTC" : requested;
      if (!pinned) tx.set(ref, { schemaVersion: SCHEMA_VERSION, xp, timeZone }, { merge: true });
      return { enabled: true, timeZone, serverNowMs: nowMs };
    });
  }

  async function startRush(uid) {
    if (!isValidUid(uid)) throw new Error("invalid_progression_uid");
    const nowMs = now();
    if (!isActive(launchAtMs, nowMs)) return { enabled: false };
    const ref = stateRef(uid);
    return db.runTransaction(async tx => {
      const [user, snap] = await Promise.all([tx.get(db.collection("users").doc(uid)), tx.get(ref)]);
      if (!user.exists) throw new Error("progression_account_missing");
      readXp(snap);
      const previous = snap.exists ? snap.data() : {};
      const day = dayFor(nowMs, previous.timeZone || "UTC");
      if (previous.trainingDay?.day !== day || !previous.trainingDay.dailyAwarded ||
          previous.trainingDay.recommendationAwarded) return { enabled: true, ready: false };
      if (previous.rush?.day === day && nowMs - previous.rush.startedAtMs <= 120000) return { enabled: true, ready: false };
      const rush = { id: crypto.randomBytes(16).toString("hex"), day, startedAtMs: nowMs, solved: false };
      tx.set(ref, { rush }, { merge: true });
      return { enabled: true, sessionId: rush.id };
    });
  }

  async function finishRush(uid, rushId) {
    return awardVerifiedActivity(uid, { kind: "recommendation", occurredAtMs: now(), rushId });
  }

  async function claimProfileRecommendation(uid, id) {
    if (!["avatar", "accounts", "public_profile", "customize_profile"].includes(id)) throw new Error("invalid_profile_recommendation");
    return awardVerifiedActivity(uid, { kind: "recommendation", occurredAtMs: now(), profileRecommendation: id });
  }

  // Internal API only. Future adapters must verify the activity, account and
  // entitlement before calling it. Keep all reads ahead of transaction writes.
  async function awardVerifiedActivity(uid, activity) {
    if (!isValidUid(uid)) throw new Error("invalid_progression_uid");
    const nowMs = now();
    if (!isActive(launchAtMs, nowMs)) return { enabled: false, awarded: false };
    rewardIdentity(activity, nowMs, launchAtMs); // validate before touching Firestore
    const userRef = db.collection("users").doc(uid);
    const state = stateRef(uid);
    const publicRef = db.collection("publicProgression").doc(uid);
    return db.runTransaction(async tx => {
      const [user, current] = await Promise.all([tx.get(userRef), tx.get(state)]);
      if (!user.exists) throw new Error("progression_account_missing");
      const previousXp = readXp(current);
      const previous = current.exists ? current.data() : {};
      const timeZone = previous.timeZone === undefined ? "UTC" : normalizeTimeZone(previous.timeZone);
      const reward = rewardIdentity(activity, nowMs, launchAtMs, timeZone);
      // User-saved answers are not independent engine evidence. Check the
      // account-owned, due, clean recorded attempt inside the reward transaction.
      if (activity.training?.category === "mistake") {
        const { itemId, attemptId, move } = activity.training;
        if (typeof itemId !== "string" || !/^[a-f0-9]{64}$/.test(itemId) ||
            activity.canonicalId !== "saved:" + itemId) throw new Error("invalid_saved_mistake");
        const attempt = await tx.get(userRef.collection("trainingItems").doc(itemId));
        const item = attempt.exists ? attempt.data() : null;
        const at = item?.lastAttemptAtMs;
        if (!item || item.lastAttemptId !== attemptId || item.lastAttemptMove !== move ||
            item.bestMove !== move || item.lastCorrect !== true || item.lastAssisted !== false ||
            item.lastAttemptWasDue !== true || !Number.isSafeInteger(at) ||
            at < launchAtMs || at > nowMs || nowMs - at > 600000 || dayFor(at, timeZone) !== reward.day) {
          return { enabled: true, awarded: false, ineligible: true, ...levelProgress(previousXp) };
        }
      }
      const receipt = userRef.collection("progressionReceipts").doc(reward.id);
      const existing = await tx.get(receipt);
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
      let trainingDay, trainingBudget, rush;
      if (activity.rushId) {
        const session = previous.rush;
        const elapsed = nowMs - session?.startedAtMs;
        if (reward.kind !== "recommendation" || session?.id !== activity.rushId || session.day !== reward.day ||
            previous.trainingDay?.day !== reward.day || !previous.trainingDay.dailyAwarded ||
            previous.trainingDay.recommendationAwarded || !session.solved || elapsed > 120000 || elapsed < 0) {
          return { enabled: true, awarded: false, ineligible: true };
        }
        if (elapsed < 60000) return { enabled: true, awarded: false, retryAfterMs: 60000 - elapsed };
        trainingDay = { ...previous.trainingDay, recommendationAwarded: true };
      }
      let profileReceipt;
      if (activity.profileRecommendation) {
        const id = activity.profileRecommendation;
        const data = user.data();
        const valid = id === "avatar" ? /^data:image\/(png|jpeg|webp|gif);base64,/i.test(data.avatar?.dataUrl || "") :
          id === "accounts" ? ["chesscom", "lichess"].some(key => /^[a-z0-9_-]{2,40}$/i.test(data.trainingAccounts?.[key] || "")) :
          id === "customize_profile" ? typeof data.username === "string" && Boolean(data.username.trim()) &&
          typeof data.displayName === "string" && data.displayName.trim().length > 0 && data.displayName.trim().length <= 40 :
          id === "public_profile" && typeof data.username === "string" && Boolean(data.username.trim());
        if (!valid || previous.trainingDay?.day !== reward.day || !previous.trainingDay.dailyAwarded || previous.trainingDay.recommendationAwarded) {
          return { enabled: true, awarded: false, ineligible: true, ...levelProgress(previousXp) };
        }
        profileReceipt = userRef.collection("progressionReceipts").doc("profile-" + id);
        if ((await tx.get(profileReceipt)).exists) return { enabled: true, awarded: false, duplicate: true, ...levelProgress(previousXp) };
        trainingDay = { ...previous.trainingDay, recommendationAwarded: true };
      }
      const bonuses = [];
      if (activity.training) {
        if (reward.kind !== "position" || reward.day !== dayFor(nowMs, timeZone)) throw new Error("invalid_training_reward");
        const training = extraCategoryRef ? { ...activity.training, recommendation: null } : activity.training;
        const result = advanceTrainingDay(previous.trainingDay, reward.day, training, user.data(), nowMs);
        if (!result) return { enabled: true, awarded: false, ineligible: true, ...levelProgress(previousXp) };
        trainingBudget = nextBudget(previous.trainingBudget, nowMs);
        if (!trainingBudget) return { enabled: true, awarded: false, rateLimited: true, ...levelProgress(previousXp) };
        trainingDay = result.state;
        if (!extraCategoryRef && training.category === "vision" && training.rushId &&
            previous.rush?.id === training.rushId && previous.rush.day === reward.day &&
            nowMs >= previous.rush.startedAtMs && nowMs - previous.rush.startedAtMs <= 60000) {
          rush = { ...previous.rush, solved: true };
        }
        for (const kind of ["daily", "recommendation"]) {
          if (!result[kind]) continue;
          const bonus = rewardIdentity({ kind, occurredAtMs: activity.occurredAtMs }, nowMs, launchAtMs, timeZone);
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
      if (profileReceipt) tx.create(profileReceipt, { schemaVersion: SCHEMA_VERSION, kind: "profileRecommendation", day: reward.day, createdAt: timestamp() });
      for (const bonus of bonuses) tx.create(bonus.ref, { schemaVersion: SCHEMA_VERSION, kind: bonus.kind,
        day: bonus.day, xp: bonus.xp, createdAt: timestamp() });
      tx.set(state, { schemaVersion: SCHEMA_VERSION, xp: next.xp, timeZone, updatedAt: timestamp(),
        ...(trainingDay ? { trainingDay } : {}), ...(trainingBudget ? { trainingBudget } : {}), ...(rush ? { rush } : {}) }, { merge: true });
      // No private activities, timestamps, streak protection or weaknesses.
      tx.set(publicRef, { schemaVersion: SCHEMA_VERSION, xp: next.xp, level: next.level });
      return { enabled: true, awarded: awardedXp > 0, awardedXp, ...next,
        ...(extraCategoryRef ? { duplicate: true, counted: true } : {}),
        ...(trainingDay ? { dailyAwarded: bonuses.some(b => b.kind === "daily"),
          recommendationAwarded: Boolean(activity.rushId || activity.profileRecommendation) || bonuses.some(b => b.kind === "recommendation") } : {}) };
    });
  }

  // Separate lifetime counter, no training rewards or daily objectives are affected.
  // Evidence has already been checked against the Lichess export by the server.
  async function recordMultiplayerGame(uid, evidence) {
    if (!isValidUid(uid)) throw new Error("invalid_progression_uid");
    const nowMs = now();
    if (!isActive(launchAtMs, nowMs)) return { enabled: false, awarded: false };
    const { gameId, accountId, credentialId, occurredAtMs } = evidence || {};
    if (!/^[A-Za-z0-9]{8}$/.test(gameId || "") || !/^[a-z0-9_-]{2,40}$/.test(accountId || "") ||
        !/^[a-f0-9]{32}$/.test(credentialId || "") || !Number.isSafeInteger(occurredAtMs) ||
        occurredAtMs < launchAtMs || occurredAtMs > nowMs) throw new Error("invalid_multiplayer_evidence");
    const userRef = db.collection("users").doc(uid);
    const state = stateRef(uid);
    // One receipt per Lichess participant, even if linked to another ChessDrills account.
    const receiptId = crypto.createHash("sha256").update(JSON.stringify([gameId, accountId])).digest("hex");
    const receipt = db.collection("multiplayerGameReceipts").doc(receiptId);
    return db.runTransaction(async tx => {
      const [user, current, prior, vault] = await Promise.all([
        tx.get(userRef), tx.get(state), tx.get(receipt), tx.get(db.collection("lichessConnections").doc(uid))
      ]);
      if (!user.exists) throw new Error("progression_account_missing");
      if (vault.data()?.connection?.id !== credentialId || vault.data()?.connection?.expiresAt <= nowMs) {
        return { enabled: true, awarded: false, ineligible: true };
      }
      const xp = readXp(current);
      if (prior.exists) return { enabled: true, awarded: false, duplicate: true, ...levelProgress(xp) };
      const remainder = current.data()?.multiplayerGameRemainder ?? 0;
      if (!Number.isInteger(remainder) || remainder < 0 || remainder >= 15) throw new Error("invalid_multiplayer_counter");
      const awardedXp = remainder === 14 ? 1 : 0;
      const next = levelProgress(xp + awardedXp);
      const timeZone = current.data()?.timeZone || "UTC";
      tx.create(receipt, { schemaVersion: SCHEMA_VERSION, uid, gameId, createdAt: timestamp() });
      tx.set(state, { schemaVersion: SCHEMA_VERSION, xp: next.xp, timeZone,
        multiplayerGameRemainder: (remainder + 1) % 15, updatedAt: timestamp() }, { merge: true });
      if (awardedXp) tx.set(db.collection("publicProgression").doc(uid), { schemaVersion: SCHEMA_VERSION, xp: next.xp, level: next.level });
      return { enabled: true, counted: true, awarded: awardedXp > 0, awardedXp, ...next };
    });
  }

  return { status, initializeClock, startRush, finishRush, claimProfileRecommendation, awardVerifiedActivity, recordMultiplayerGame };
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

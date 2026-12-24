const assert = require("node:assert/strict");
const { test } = require("node:test");
const project = process.env.GCLOUD_PROJECT || "demo-chessdrills";
if (!project.startsWith("demo-")) throw new Error("Emulator tests require a demo project");

const authBase = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1";
const storeBase = "http://127.0.0.1:8080/v1/projects/" + project + "/databases/(default)/documents/";
const callBase = "http://127.0.0.1:5001/" + project + "/us-central1/";
async function account(label) {
  const res = await fetch(authBase + "/accounts:signUp?key=fake-api-key", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: label + Date.now() + "@example.test", password: "LocalTest123!", returnSecureToken: true })
  });
  assert.equal(res.status, 200);
  return res.json();
}
function request(path, token, method = "GET", fields) {
  return fetch(storeBase + path, { method,
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" },
    ...(fields ? { body: JSON.stringify({ fields }) } : {}) });
}
function number(n) { return { integerValue: String(n) }; }
function callable(data, token) {
  return fetch(callBase + "progressionStatus", { method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ data }) });
}

test("server-owned progression documents, public visibility, and disabled callable", async () => {
  const a = await account("progression_a");
  const b = await account("progression_b");
  const privatePath = "users/" + a.localId + "/progression/state";
  const receiptPath = "users/" + a.localId + "/progressionReceipts/sample";
  const publicPath = "publicProgression/" + a.localId;
  const fields = { schemaVersion: number(1), xp: number(0) };
  for (const path of [privatePath, receiptPath, publicPath]) {
    assert.equal((await request(path, a.idToken, "PATCH", fields)).status, 403, "owner cannot create " + path);
    assert.equal((await request(path, "owner", "PATCH", fields)).status, 200, "emulator admin seed");
    for (const token of [a.idToken, b.idToken, null]) {
      assert.equal((await request(path, token, "PATCH", { xp: number(99999) })).status, 403, "client cannot update " + path);
      assert.equal((await request(path, token, "DELETE")).status, 403, "client cannot delete " + path);
    }
  }
  assert.equal((await request(privatePath, a.idToken)).status, 200);
  assert.equal((await request(privatePath, b.idToken)).status, 403);
  assert.equal((await request(receiptPath, a.idToken)).status, 403);
  assert.equal((await request(publicPath, null)).status, 200);
  assert.equal((await request("publicProgression", a.idToken)).status, 403);
  const anon = await callable({}, null);
  assert.equal(anon.status, 401);
  const forged = await callable({ xp: 9000, uid: b.localId }, a.idToken);
  assert.equal(forged.status, 400);
  const before = await callable({}, a.idToken);
  assert.equal(before.status, 200);
  assert.deepEqual((await before.json()).result, { enabled: false, level: 1, xp: 0, levelXp: 0, levelTargetXp: 75 });
});

test("real Firestore transactions deduplicate concurrent reward grants", async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  const fromFunctions = require("node:module").createRequire(require("node:path").resolve(__dirname, "../functions/package.json"));
  const admin = fromFunctions("firebase-admin");
  const { FieldValue } = fromFunctions("firebase-admin/firestore");
  const { createProgressionService } = require("../functions/progression");
  const app = admin.initializeApp({ projectId: project }, "progression-emulator-" + Date.now());
  try {
    const db = app.firestore();
    const a = await account("progression_transaction");
    const uid = a.localId;
    await db.collection("users").doc(uid).set({ displayName: "Test Account", membershipTier: "free" });
    const now = Date.now();
    const service = createProgressionService({ db, timestamp: () => FieldValue.serverTimestamp(),
      now: () => now, launchAtMs: now });
    const event = { kind: "position", canonicalId: "verified-position-fixture", occurredAtMs: now };
    const results = await Promise.all([
      service.awardVerifiedActivity(uid, event),
      service.awardVerifiedActivity(uid, event),
      service.awardVerifiedActivity(uid, { kind: "daily", occurredAtMs: now })
    ]);
    assert.equal(results.filter(r => r.awarded).length, 2);
    assert.equal(results.filter(r => r.duplicate).length, 1);
    assert.equal((await service.status(uid)).xp, 55);
    assert.deepEqual((await db.collection("publicProgression").doc(uid).get()).data(),
      { schemaVersion: 1, xp: 55, level: 1 });
  } finally {
    await app.delete();
  }
});

test("discovery history is private, monotonic, restricted and does not grant XP", async () => {
  const a = await account("discovery_a");
  const b = await account("discovery_b");
  const path = "users/" + a.localId + "/recommendationHistory/discovery";
  const avatar = { booleanValue: true };
  assert.equal((await request(path, b.idToken, "PATCH", { avatar })).status, 403);
  assert.equal((await request(path, a.idToken, "PATCH", { avatar })).status, 200);
  assert.equal((await request(path, a.idToken)).status, 200);
  assert.equal((await request(path, b.idToken)).status, 403);
  assert.equal((await request(path, null)).status, 403);
  assert.equal((await request(path, a.idToken, "PATCH", { avatar, xp: number(50) })).status, 403);
  assert.equal((await request(path, a.idToken, "PATCH", { avatar: { booleanValue: false } })).status, 403);
  assert.equal((await request(path, a.idToken, "PATCH", { accounts: avatar })).status, 403);
  assert.equal((await request(path, a.idToken, "PATCH", { avatar, public_profile: avatar })).status, 200);
  assert.equal((await request(path, a.idToken, "DELETE")).status, 403);
});

test("vision callable rejects injected rewards and stays disabled for real accounts", async () => {
  const accountData = await account("vision");
  const evidence = require("../functions/visionEvidence.json");
  const [id, position] = Object.entries(evidence)[0];
  const [mode, squares] = Object.entries(position.targets)[0];
  const payload = { id, mode, squares };
  const call = (data, token) => fetch(callBase + "progressionVision", {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ data })
  });
  assert.equal((await call(payload, null)).status, 401);
  assert.equal((await call({ ...payload, xp: 500 }, accountData.idToken)).status, 400);
  const result = await call(payload, accountData.idToken);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).result, { enabled: false, awarded: false });
  assert.equal((await request("users/" + accountData.localId + "/progression/state", accountData.idToken)).status, 404);
});

test("practice callable checks exact transcripts and is disabled by default", async () => {
  const a = await account("practice");
  const { openings, patterns } = require("../functions/trainingEvidence.json");
  const [opening, lines] = Object.entries(openings)[0];
  const [id, entry] = Object.entries(lines)[0];
  const payload = { category: "opening", id, opening, moves: entry[1] };
  const call = (data, token) => fetch(callBase + "progressionPractice", {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ data })
  });
  assert.equal((await call(payload, null)).status, 401);
  assert.equal((await call({ ...payload, xp: 500 }, a.idToken)).status, 400);
  assert.equal((await call({ ...payload, moves: [] }, a.idToken)).status, 400);
  let result = await call(payload, a.idToken);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).result, { enabled: false, awarded: false });
  const [patternId, pattern] = Object.entries(patterns)[0];
  result = await call({ category: "pattern", id: patternId, moves: pattern[1][0],
    sessionId: "session01", recommendation: null }, a.idToken);
  assert.deepEqual((await result.json()).result, { enabled: false, awarded: false });
  assert.equal((await request("users/" + a.localId + "/progression/state", a.idToken)).status, 404);
});

test("verified training bonuses are atomic, once per day, and ignore client daily flags", async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  const fromFunctions = require("node:module").createRequire(require("node:path").resolve(__dirname, "../functions/package.json"));
  const admin = fromFunctions("firebase-admin");
  const { FieldValue } = fromFunctions("firebase-admin/firestore");
  const { createProgressionService } = require("../functions/progression");
  const app = admin.initializeApp({ projectId: project }, "training-emulator-" + Date.now());
  try {
    const db = app.firestore();
    const { localId: uid } = await account("training_bonuses");
    let now = Date.UTC(2026, 11, 24, 12);
    await db.collection("users").doc(uid).set({ membershipTier: "free",
      dailyTraining: { "2026-12-24": { vision: true, opening: true, tactics: true } } });
    const service = createProgressionService({ db, timestamp: () => FieldValue.serverTimestamp(), now: () => now, launchAtMs: now });
    const event = (category, canonicalId, recommendation = null) => ({ kind: "position", canonicalId,
      occurredAtMs: now, training: { category, mode: "threats", recommendation } });
    const opening = await service.awardVerifiedActivity(uid, event("opening", "line"));
    assert.equal(opening.awardedXp, 5);
    for (let i = 0; i < 4; i++) {
      now += 1500;
      assert.equal((await service.awardVerifiedActivity(uid, event("vision", "v" + i))).awardedXp, 5);
    }
    now += 1500;
    const last = event("vision", "v4");
    const retries = await Promise.all([service.awardVerifiedActivity(uid, last), service.awardVerifiedActivity(uid, last)]);
    assert.equal(retries.filter(r => r.dailyAwarded).length, 1);
    assert.equal((await service.status(uid)).xp, 80);
    for (let i = 0; i < 5; i++) {
      now += 1500;
      const result = await service.awardVerifiedActivity(uid, event("vision", "extra" + i, "threats"));
      assert.equal(result.awardedXp, i === 4 ? 30 : 5);
    }
    assert.equal((await service.status(uid)).xp, 130);
    assert.deepEqual((await db.collection("publicProgression").doc(uid).get()).data(), { schemaVersion: 1, xp: 130, level: 2 });
  } finally { await app.delete(); }
});

test("clock and rush callable authentication, strict arguments and disabled production", async () => {
  const a = await account("clock_rush");
  const call = (name, data, token) => fetch(callBase + name, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ data })
  });
  for (const [name, data] of [["progressionClock", { timeZone: "America/New_York" }], ["progressionRush", { action: "start" }]]) {
    assert.equal((await call(name, data, null)).status, 401);
    assert.equal((await call(name, { ...data, xp: 500 }, a.idToken)).status, 400);
    const response = await call(name, data, a.idToken);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).result, { enabled: false });
  }
  assert.equal((await request("users/" + a.localId + "/progression/state", a.idToken)).status, 404);
});

test("independent service instances agree on the pinned account day and deduplicate across devices", async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  const fromFunctions = require("node:module").createRequire(require("node:path").resolve(__dirname, "../functions/package.json"));
  const admin = fromFunctions("firebase-admin");
  const { FieldValue } = fromFunctions("firebase-admin/firestore");
  const { createProgressionService } = require("../functions/progression");
  const app = admin.initializeApp({ projectId: project }, "clock-devices-" + Date.now());
  try {
    const db = app.firestore();
    const { localId: uid } = await account("clock_devices");
    const midnight = Date.UTC(2026, 11, 24, 5);
    let now = midnight - 1;
    await db.collection("users").doc(uid).set({ membershipTier: "free" });
    const options = { db, timestamp: () => FieldValue.serverTimestamp(), now: () => now, launchAtMs: now };
    const desktop = createProgressionService(options);
    const mobile = createProgressionService(options);
    assert.equal((await desktop.initializeClock(uid, "America/New_York")).timeZone, "America/New_York");
    assert.equal((await mobile.initializeClock(uid, "Asia/Tokyo")).timeZone, "America/New_York");
    const event = () => ({ kind: "position", canonicalId: "local-midnight-board", occurredAtMs: now, training: { category: "vision" } });
    const grants = await Promise.all([desktop.awardVerifiedActivity(uid, event()), mobile.awardVerifiedActivity(uid, event())]);
    assert.equal(grants.filter(r => r.awardedXp === 5).length, 1);
    now = midnight;
    assert.equal((await mobile.awardVerifiedActivity(uid, event())).awardedXp, 5);
    assert.equal((await desktop.status(uid)).xp, 10);
    const state = (await db.collection("users").doc(uid).collection("progression").doc("state").get()).data();
    assert.equal(state.trainingDay.day, "2026-12-24");
    assert.equal(state.trainingDay.vision, 1);
  } finally { await app.delete(); }
});

test("saved mistake attempt evidence and XP are account-owned, current, and deduplicated", async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  const fromFunctions = require("node:module").createRequire(require("node:path").resolve(__dirname, "../functions/package.json"));
  const admin = fromFunctions("firebase-admin");
  const { FieldValue } = fromFunctions("firebase-admin/firestore");
  const { createProgressionService } = require("../functions/progression");
  const { createTrainingHandler, normalizeReview } = require("../functions/trainingWorkspace");
  const { createProgressionPracticeHandler } = require("../functions/progressionPractice");
  class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const app = admin.initializeApp({ projectId: project }, "mistake-emulator-" + Date.now());
  try {
    const db = app.firestore();
    const { localId: uid } = await account("saved_mistake_xp");
    const context = { auth: { uid } };
    let now = Date.UTC(2026, 11, 24, 12);
    await db.collection("users").doc(uid).set({ membershipTier: "member", membershipActive: true });
    const service = createProgressionService({ db, timestamp: () => FieldValue.serverTimestamp(), now: () => now, launchAtMs: now });
    const training = createTrainingHandler({ db, timestamp: () => FieldValue.serverTimestamp(), HttpsError, now: () => now });
    const practice = createProgressionPracticeHandler({ service, HttpsError, now: () => now });
    for (const [category, canonicalId] of [["opening", "line"], ...Array.from({ length: 5 }, (_, i) => ["vision", "v" + i])]) {
      now += 1500;
      await service.awardVerifiedActivity(uid, { kind: "position", canonicalId, occurredAtMs: now, training: { category } });
    }
    const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const review = { gameKey: "e2e4 e7e5", orientation: "white", startFen: fen, items: [{ fen, bestMove: "e2e4" }] };
    await training({ action: "save_review", review }, context);
    const id = normalizeReview(review).items[0].id;
    const attemptId = "attempt_123456";
    const payload = { category: "saved_mistake", id, moves: ["e2e4"], attemptId, recommendation: null };
    assert.equal((await practice(payload, context)).ineligible, true);
    await training({ action: "attempt", itemId: id, correct: true, assisted: false, move: "e2e4", attemptId }, context);
    const rewards = await Promise.all([practice(payload, context), practice(payload, context)]);
    assert.equal(rewards.filter(r => r.dailyAwarded).length, 1);
    assert.equal(rewards.filter(r => r.duplicate).length, 1);
    assert.deepEqual((await db.collection("publicProgression").doc(uid).get()).data(), { schemaVersion: 1, xp: 85, level: 2 });
  } finally { await app.delete(); }
});

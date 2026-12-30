const { test } = require("node:test");
const assert = require("node:assert/strict");
const { levelProgress, createProgressionService, createProgressionStatusHandler } = require("./progression");

const launch = Date.UTC(2026, 11, 24);
const context = { auth: { uid: "alice" } };
class HttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function fixture({ enabled = true } = {}) {
  const docs = new Map([
    ["users/alice", { membershipTier: "free", dailyTraining: { historical: true } }],
    ["users/bob", { membershipTier: "member", membershipActive: true }]
  ]);
  let time = launch, reads = 0, tail = Promise.resolve(), failCommit = false;
  const snapshot = key => { reads++; return { exists: docs.has(key), data: () => docs.get(key) }; };
  const collection = key => ({ doc: id => ref(key + "/" + id) });
  const ref = key => ({ key, collection: name => collection(key + "/" + name), get: async () => snapshot(key) });
  const db = { collection, runTransaction: task => {
    const run = tail.then(async () => {
      let writing = false;
      const writes = [];
      const result = await task({
        get: async r => { assert.equal(writing, false, "reads before writes"); return snapshot(r.key); },
        create: (r, data) => { writing = true; assert.equal(docs.has(r.key), false); writes.push([r.key, data]); },
        set: (r, data, options) => { writing = true; writes.push([r.key, options?.merge ? { ...docs.get(r.key), ...data } : data]); }
      });
      if (failCommit) { failCommit = false; throw new Error("simulated_commit_failure"); }
      for (const [key, data] of writes) docs.set(key, data);
      return result;
    });
    tail = run.catch(() => {});
    return run;
  }};
  const service = createProgressionService({ db, timestamp: () => "server-time",
    now: () => time, launchAtMs: enabled ? launch : null });
  return { docs, service, call: createProgressionStatusHandler({ service, HttpsError }),
    setTime: value => { time = value; }, reads: () => reads, failNext: () => { failCommit = true; } };
}

function activity(kind, canonicalId, occurredAtMs = launch) {
  return { kind, canonicalId, occurredAtMs };
}

test("level curve is fast early, increases monotonically and derives from XP", () => {
  assert.deepEqual(levelProgress(0), { level: 1, xp: 0, levelXp: 0, levelTargetXp: 75 });
  assert.equal(levelProgress(74).level, 1);
  assert.deepEqual(levelProgress(75), { level: 2, xp: 75, levelXp: 0, levelTargetXp: 100 });
  assert.equal(levelProgress(174).level, 2);
  assert.equal(levelProgress(175).level, 3);
  assert.ok(levelProgress(Number.MAX_SAFE_INTEGER).level > 100);
  for (const invalid of [-1, NaN, Infinity, 0.5, "100", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => levelProgress(invalid), /invalid_progression_xp/);
  }
});

test("explicitly disabled service, no Firestore reads or writes", async () => {
  const f = fixture({ enabled: false });
  assert.deepEqual(await f.call({}, context), { enabled: false, ...levelProgress(0) });
  assert.deepEqual(await f.service.awardVerifiedActivity("alice", activity("daily")), { enabled: false, awarded: false });
  assert.equal(f.docs.size, 2);
  assert.equal(f.reads(), 0);
});

test("status requires auth and rejects all reward or target arguments", async () => {
  const f = fixture();
  await assert.rejects(f.call({}, {}), { code: "unauthenticated" });
  for (const data of [{ uid: "bob" }, { xp: 500 }, { action: "award" }, { activity: {} }, [], "daily"]) {
    await assert.rejects(f.call(data, context), { code: "invalid-argument" });
  }
  assert.equal((await f.call({}, context)).xp, 0);
  assert.equal(f.docs.size, 2);
});

test("prelaunch, future and invalid evidence cannot be credited", async () => {
  const f = fixture();
  for (const invalid of [activity("daily", null, launch - 1), activity("daily", null, launch + 1),
    activity("unknown"), activity("position", ""), activity("review", "x".repeat(257)),
    { kind: "position", occurredAtMs: "2026-12-24", canonicalId: "position" }]) {
    await assert.rejects(f.service.awardVerifiedActivity("alice", invalid), /invalid_/);
  }
  await assert.rejects(f.service.awardVerifiedActivity("not/an/account", activity("daily")), /invalid_progression_uid/);
  await assert.rejects(f.service.awardVerifiedActivity("missing", activity("daily")), /progression_account_missing/);
  assert.equal(f.docs.size, 2);
});

test("credit is atomic, isolated by account and ignores injected XP and level", async () => {
  const f = fixture();
  const existing = { ...f.docs.get("users/alice") };
  const a = await f.service.awardVerifiedActivity("alice", { ...activity("position", "canonical-board"), xp: 999, level: 200 });
  assert.equal(a.awardedXp, 5);
  assert.deepEqual(f.docs.get("users/alice"), existing);
  assert.deepEqual(f.docs.get("publicProgression/alice"), { schemaVersion: 1, xp: 5, level: 1 });
  assert.equal((await f.service.status("bob")).xp, 0);
  await f.service.awardVerifiedActivity("bob", activity("position", "canonical-board"));
  assert.equal((await f.service.status("bob")).xp, 5);
  assert.equal((await f.service.status("alice")).xp, 5);
});

test("simultaneous same-day retries credit exactly once; daily and recommendation are independent", async () => {
  const f = fixture();
  const results = await Promise.all([
    f.service.awardVerifiedActivity("alice", activity("position", "same")),
    f.service.awardVerifiedActivity("alice", activity("position", "same")),
    f.service.awardVerifiedActivity("alice", activity("daily", "first")),
    f.service.awardVerifiedActivity("alice", activity("daily", "second")),
    f.service.awardVerifiedActivity("alice", activity("recommendation", "choiceA")),
    f.service.awardVerifiedActivity("alice", activity("recommendation", "choiceB"))
  ]);
  assert.equal(results.filter(r => r.awarded).length, 3);
  assert.equal(results.filter(r => r.duplicate).length, 3);
  assert.equal((await f.service.status("alice")).xp, 80);
  assert.equal(f.docs.get("publicProgression/alice").level, 2);
});

test("UTC day boundary allows new practice but not replay of a prior event or review", async () => {
  const f = fixture();
  const end = launch + 86400000 - 1;
  const nextDay = end + 1;
  f.setTime(end);
  await f.service.awardVerifiedActivity("alice", activity("position", "same", end));
  await f.service.awardVerifiedActivity("alice", activity("review", "game", end));
  f.setTime(nextDay);
  assert.equal((await f.service.awardVerifiedActivity("alice", activity("position", "same", end))).duplicate, true);
  assert.equal((await f.service.awardVerifiedActivity("alice", activity("position", "same", nextDay))).awarded, true);
  assert.equal((await f.service.awardVerifiedActivity("alice", activity("review", "game", nextDay))).duplicate, true);
  assert.equal((await f.service.status("alice")).xp, 25);
});

test("a failed transaction leaves no receipt or summary; retry is safe", async () => {
  const f = fixture();
  f.failNext();
  await assert.rejects(f.service.awardVerifiedActivity("alice", activity("daily")), /simulated_commit_failure/);
  assert.equal(f.docs.size, 2);
  assert.equal((await f.service.awardVerifiedActivity("alice", activity("daily"))).awarded, true);
  assert.equal((await f.service.status("alice")).xp, 50);
});

test("corrupt or unknown state fails closed rather than overwriting it", async () => {
  const f = fixture();
  f.docs.set("users/alice/progression/state", { schemaVersion: 99, xp: 200 });
  await assert.rejects(f.service.awardVerifiedActivity("alice", activity("daily")), /unsupported_progression_schema/);
  assert.equal(f.docs.get("users/alice/progression/state").xp, 200);
  f.docs.set("users/alice/progression/state", { schemaVersion: 1, xp: -1 });
  await assert.rejects(f.service.awardVerifiedActivity("alice", activity("daily")), /invalid_progression_xp/);
});

const verified = (category, id, at, details = {}) => ({
  kind: "position", canonicalId: id, occurredAtMs: at, training: { category, ...details }
});

test("free verified daily awards 50 XP once and only extra chosen work earns optional XP", async () => {
  const f = fixture();
  let at = launch;
  async function solve(category, id, details) {
    at += 1500;
    f.setTime(at);
    return f.service.awardVerifiedActivity("alice", verified(category, id, at, details));
  }
  for (let i = 0; i < 5; i++) {
    const r = await solve("vision", "v" + i, { mode: "threats", recommendation: "threats" });
    assert.equal(r.awardedXp, 5);
  }
  const daily = await solve("opening", "opening");
  assert.equal(daily.awardedXp, 55);
  assert.equal(daily.dailyAwarded, true);
  assert.equal(daily.xp, 80);
  assert.equal((await solve("vision", "v0", { mode: "threats", recommendation: "threats" })).duplicate, true);
  for (let i = 0; i < 4; i++) assert.equal((await solve("vision", "extra" + i, { mode: "threats", recommendation: "threats" })).awardedXp, 5);
  const bonus = await solve("vision", "extra4", { mode: "threats", recommendation: "threats" });
  assert.equal(bonus.awardedXp, 30);
  assert.equal(bonus.recommendationAwarded, true);
  assert.equal((await solve("vision", "extra5", { mode: "threats", recommendation: "threats" })).awardedXp, 5);
  assert.equal((await solve("opening", "newLine")).awardedXp, 5);
  assert.equal(f.docs.get("publicProgression/alice").xp, 140);
  assert.equal(f.docs.get("users/alice/progression/state").trainingDay.threatBonus, 5);
  assert.deepEqual(Object.keys(f.docs.get("publicProgression/alice")).sort(), ["level", "schemaVersion", "xp"]);
});

test("Premium requires five verified pattern answers across sessions; free cannot claim pattern XP", async () => {
  const f = fixture();
  let at = launch;
  async function solve(uid, category, id, details) {
    at += 1500;
    f.setTime(at);
    return f.service.awardVerifiedActivity(uid, verified(category, id, at, details));
  }
  assert.equal((await solve("alice", "pattern", "denied", { sessionId: "session01" })).ineligible, true);
  for (let i = 0; i < 5; i++) await solve("bob", "vision", "v" + i, { mode: "hanging" });
  assert.equal((await solve("bob", "opening", "line")).awardedXp, 5);
  for (let i = 0; i < 4; i++) await solve("bob", "pattern", "first" + i, { sessionId: "session01" });
  assert.equal((await solve("bob", "pattern", "second0", { sessionId: "session02" })).awardedXp, 55);
  for (let i = 1; i < 4; i++) await solve("bob", "pattern", "second" + i, { sessionId: "session02" });
  assert.equal((await solve("bob", "pattern", "second4", { sessionId: "session02" })).awardedXp, 5);
  for (let i = 0; i < 2; i++) assert.equal((await solve("bob", "pattern", "extra" + i, { sessionId: "session03", recommendation: "patterns" })).awardedXp, 5);
  assert.equal((await solve("bob", "pattern", "extra2", { sessionId: "session03", recommendation: "patterns" })).awardedXp, 30);
});

test("training pace bounds bursts and refills without a fixed daily cap; duplicates never consume budget", async () => {
  const f = fixture();
  const solve = id => f.service.awardVerifiedActivity("alice", verified("vision", id, launch, { mode: "hanging" }));
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => solve("v" + i)));
  assert.equal(results.filter(r => r.awarded).length, 8);
  assert.equal(results.filter(r => r.rateLimited).length, 4);
  assert.equal((await solve("v0")).duplicate, true);
  f.setTime(launch + 1500);
  assert.equal((await f.service.awardVerifiedActivity("alice", verified("vision", "v8", launch + 1500, { mode: "hanging" }))).awarded, true);
  const nextDay = launch + 86400000;
  f.setTime(nextDay);
  assert.equal((await f.service.awardVerifiedActivity("alice", verified("vision", "v0", nextDay, { mode: "hanging" }))).awarded, true);
  const day = f.docs.get("users/alice/progression/state").trainingDay;
  assert.equal(day.vision, 1);
  assert.equal(day.dailyAwarded, false);
});

test("same board across Vision and Patterns counts both daily categories but never pays base XP twice", async () => {
  const f = fixture();
  const vision = verified("vision", "shared", launch, { mode: "hanging" });
  const pattern = verified("pattern", "shared", launch, { sessionId: "session01" });
  assert.equal((await f.service.awardVerifiedActivity("bob", vision)).awardedXp, 5);
  const results = await Promise.all([f.service.awardVerifiedActivity("bob", pattern), f.service.awardVerifiedActivity("bob", pattern)]);
  assert.equal(results.filter(r => r.counted).length, 1);
  assert.equal((await f.service.status("bob")).xp, 5);
  const day = f.docs.get("users/bob/progression/state").trainingDay;
  assert.equal(day.vision, 1);
  assert.equal(day.patternCount, 1);
});

test("account clock is pinned once, private, and resets at local midnight", async () => {
  const f = fixture();
  const first = await f.service.initializeClock("alice", "America/New_York");
  assert.equal(first.timeZone, "America/New_York");
  assert.equal((await f.service.initializeClock("alice", "Asia/Tokyo")).timeZone, first.timeZone);
  const before = launch + 5 * 3600000 - 1;
  f.setTime(before);
  await f.service.awardVerifiedActivity("alice", activity("position", "local", before));
  f.setTime(before + 1);
  assert.equal((await f.service.awardVerifiedActivity("alice", activity("position", "local", before + 1))).awarded, true);
  assert.equal((await f.service.status("alice")).timeZone, first.timeZone);
  assert.equal(f.docs.get("publicProgression/alice").timeZone, undefined);
  const { trainingDay } = require("./progressionClock");
  assert.equal(trainingDay(Date.UTC(2026, 2, 9, 3, 59), first.timeZone), "2026-03-08");
  assert.equal(trainingDay(Date.UTC(2026, 2, 9, 4), first.timeZone), "2026-03-09");
});

test("clock and rush make no reads or writes when disabled; callable inputs are strict", async () => {
  const f = fixture({ enabled: false });
  const { createProgressionClockHandler, createProgressionRushHandler } = require("./progressionClock");
  const clock = createProgressionClockHandler({ service: f.service, HttpsError });
  const rush = createProgressionRushHandler({ service: f.service, HttpsError });
  for (const handler of [clock, rush]) await assert.rejects(handler({}, {}), { code: "unauthenticated" });
  await assert.rejects(clock({ timeZone: "invalid" }, context), { code: "invalid-argument" });
  await assert.rejects(clock({ timeZone: "UTC", uid: "bob" }, context), { code: "invalid-argument" });
  await assert.rejects(rush({ action: "start", xp: 500 }, context), { code: "invalid-argument" });
  assert.deepEqual(await clock({ timeZone: "UTC" }, context), { enabled: false });
  assert.deepEqual(await rush({ action: "start" }, context), { enabled: false });
  assert.deepEqual(await rush({ action: "finish", sessionId: "a".repeat(32) }, context), { enabled: false, awarded: false });
  assert.equal(f.reads(), 0);
});

test("rush requires today's verified daily, one fresh solved board and 60 server seconds", async () => {
  const f = fixture();
  assert.equal((await f.service.startRush("alice")).ready, false);
  let at = launch;
  const solve = async (category, id, details) => {
    at += 1500; f.setTime(at);
    return f.service.awardVerifiedActivity("alice", verified(category, id, at, details));
  };
  for (let i = 0; i < 5; i++) await solve("vision", "v" + i);
  await solve("opening", "line");
  const { sessionId } = await f.service.startRush("alice");
  assert.match(sessionId, /^[a-f0-9]{32}$/);
  assert.equal((await f.service.startRush("alice")).ready, false);
  assert.equal((await f.service.finishRush("bob", sessionId)).ineligible, true);
  assert.equal((await f.service.finishRush("alice", sessionId)).ineligible, true);
  const started = at;
  await solve("vision", "v0", { rushId: sessionId });
  assert.equal((await f.service.finishRush("alice", sessionId)).ineligible, true);
  await solve("vision", "new", { rushId: sessionId });
  assert.equal((await f.service.finishRush("alice", sessionId)).retryAfterMs, 57000);
  f.setTime(started + 60000);
  const results = await Promise.all([f.service.finishRush("alice", sessionId), f.service.finishRush("alice", sessionId)]);
  assert.equal(results.filter(r => r.awardedXp === 25).length, 1);
  assert.equal((await f.service.status("alice")).xp, 110);
  assert.equal((await f.service.startRush("alice")).ready, false);
});

test("concurrent first-device clocks pin one zone, and independent devices cannot double-credit", async () => {
  const f = fixture();
  const [a, b] = await Promise.all([
    f.service.initializeClock("alice", "America/New_York"),
    f.service.initializeClock("alice", "Asia/Tokyo")
  ]);
  assert.equal(a.timeZone, b.timeZone);
  const midnight = launch + 5 * 3600000;
  f.setTime(midnight - 1);
  const solve = () => f.service.awardVerifiedActivity("alice", verified("vision", "same-board", midnight - 1));
  const attempts = await Promise.all([solve(), solve()]);
  assert.equal(attempts.filter(r => r.awardedXp === 5).length, 1);
  assert.equal((await f.service.status("alice")).xp, 5);
  f.setTime(midnight);
  assert.equal((await f.service.awardVerifiedActivity("alice", verified("vision", "same-board", midnight))).awardedXp, 5);
  assert.equal((await f.service.status("alice")).xp, 10);
  assert.equal(f.docs.get("users/alice/progression/state").trainingDay.vision, 1);
});

test("active trial and paid training get identical position XP; expired and future trials do not", async () => {
  const f = fixture();
  const at = launch + 1000;
  f.setTime(at);
  for (const [uid, start, used] of [
    ["active", at - 100, true], ["expired", at - 3 * 86400000, true],
    ["future", at + 100, true], ["unused", at - 100, false]
  ]) f.docs.set("users/" + uid, { membershipTier: "free", trialUsed: used, trialStartedAt: { toMillis: () => start } });
  for (const uid of ["bob", "active"]) {
    assert.equal((await f.service.awardVerifiedActivity(uid, verified("pattern", "board", at, { sessionId: "session01" }))).awardedXp, 5);
  }
  for (const uid of ["alice", "expired", "future", "unused"]) {
    assert.equal((await f.service.awardVerifiedActivity(uid, verified("pattern", "board", at, { sessionId: "session01" }))).ineligible, true);
    assert.equal((await f.service.status(uid)).xp, 0);
  }
});

test("a clean due saved mistake counts toward Premium daily XP with bounded optional rewards", async () => {
  const f = fixture();
  let at = launch;
  const solve = async (category, id, details) => {
    at += 1500; f.setTime(at);
    return f.service.awardVerifiedActivity("bob", verified(category, id, at, details));
  };
  for (let i = 0; i < 5; i++) await solve("vision", "v" + i);
  await solve("opening", "line");
  const attempt = { bestMove: "e2e4", lastAttemptMove: "e2e4", lastAttemptId: "attempt_123456",
    lastCorrect: true, lastAssisted: false, lastAttemptWasDue: true, lastAttemptAtMs: at };
  const claim = (id, recommendation = null, changes = {}) => solve("mistake", "saved:" + id, {
    itemId: id, attemptId: attempt.lastAttemptId, move: "e2e4", recommendation, ...changes
  });
  const id = "a".repeat(64), second = "b".repeat(64), third = "c".repeat(64);
  const path = id => "users/bob/trainingItems/" + id;
  assert.equal((await claim(id)).ineligible, true);
  for (const invalid of [{ lastAssisted: true }, { lastCorrect: false }, { lastAttemptWasDue: false },
    { lastAttemptMove: null }, { lastAttemptAtMs: launch - 1 }, { lastAttemptAtMs: at + 10000000 }]) {
    f.docs.set(path(id), { ...attempt, ...invalid });
    assert.equal((await claim(id)).ineligible, true);
  }
  f.docs.set(path(id), attempt);
  assert.equal((await claim(id, null, { move: "e2e3" })).ineligible, true);
  assert.equal((await claim(id, null, { attemptId: "attempt_forged" })).ineligible, true);
  const result = await claim(id);
  assert.equal(result.awardedXp, 55);
  assert.equal(result.dailyAwarded, true);
  assert.equal(result.level, 2);
  assert.equal((await claim(id, "mistakes")).duplicate, true);
  f.docs.set(path(second), attempt);
  assert.equal((await claim(second)).ineligible, true);
  const bonus = await claim(second, "mistakes");
  assert.equal(bonus.awardedXp, 30);
  assert.equal(bonus.recommendationAwarded, true);
  f.docs.set(path(third), attempt);
  assert.equal((await claim(third, "mistakes")).ineligible, true);
  assert.equal((await f.service.status("bob")).xp, 115);
  f.docs.set("users/alice/trainingItems/" + id, attempt);
  assert.equal((await f.service.awardVerifiedActivity("alice", verified("mistake", "saved:" + id, at, {
    itemId: id, attemptId: attempt.lastAttemptId, move: "e2e4"
  }))).ineligible, true);
  f.setTime(at + 86400000);
  assert.equal((await f.service.awardVerifiedActivity("bob", verified("mistake", "saved:" + second, at + 86400000, {
    itemId: second, attemptId: attempt.lastAttemptId, move: "e2e4"
  }))).ineligible, true);
});

test("profile recommendation requires verified daily and persisted setup, and is once per day and lifetime", async () => {
  const f = fixture();
  let at = launch;
  const solve = async (category, id) => { at += 1500; f.setTime(at); return f.service.awardVerifiedActivity("alice", verified(category, id, at, { mode: "threats" })); };
  assert.equal((await f.service.claimProfileRecommendation("alice", "avatar")).ineligible, true);
  for (let i=0;i<5;i++) await solve("vision", "v"+i);
  await solve("opening", "o");
  assert.equal((await f.service.claimProfileRecommendation("alice", "avatar")).ineligible, true);
  Object.assign(f.docs.get("users/alice"), { avatar: { dataUrl: "data:image/jpeg;base64,abc" }, trainingAccounts: { chesscom: "player" } });
  const results = await Promise.all([f.service.claimProfileRecommendation("alice", "avatar"), f.service.claimProfileRecommendation("alice", "avatar")]);
  assert.equal(results.filter(r => r.awarded).length, 1);
  assert.equal(results[0].awardedXp, 25);
  assert.equal(results[0].recommendationAwarded, true);
  assert.equal((await f.service.claimProfileRecommendation("alice", "accounts")).awarded, false);
  at += 86400000; f.setTime(at);
  for (let i=0;i<5;i++) await solve("vision", "v"+i);
  await solve("opening", "o");
  assert.equal((await f.service.claimProfileRecommendation("alice", "avatar")).duplicate, true);
  assert.equal((await f.service.claimProfileRecommendation("alice", "accounts")).awardedXp, 25);
});

test("multiplayer rewards one XP per fifteen games, independently of training", async () => {
  const f = fixture();
  const credentialId = "a".repeat(32);
  f.docs.set("lichessConnections/alice", { connection: { id: credentialId, expiresAt: launch + 100000 } });
  f.docs.set("lichessConnections/bob", { connection: { id: credentialId, expiresAt: launch + 100000 } });
  const evidence = i => ({ gameId: String(i).padStart(8, "0"), accountId: "alice", credentialId, occurredAtMs: launch });
  for (let i = 1; i <= 14; i++) {
    assert.equal((await f.service.recordMultiplayerGame("alice", evidence(i))).awardedXp, 0);
  }
  assert.equal((await f.service.recordMultiplayerGame("bob", evidence(1))).duplicate, true);
  const results = await Promise.all([f.service.recordMultiplayerGame("alice", evidence(15)), f.service.recordMultiplayerGame("alice", evidence(15))]);
  assert.equal(results.filter(r => r.awardedXp === 1).length, 1);
  assert.equal(results.filter(r => r.duplicate).length, 1);
  assert.equal((await f.service.status("alice")).xp, 1);
  assert.equal(f.docs.get("publicProgression/alice").xp, 1);
  assert.equal(f.docs.get("users/alice/progression/state").multiplayerGameRemainder, 0);
  await f.service.awardVerifiedActivity("alice", activity("position", "board"));
  for (let i = 16; i <= 30; i++) await f.service.recordMultiplayerGame("alice", evidence(i));
  assert.equal((await f.service.status("alice")).xp, 7);
  assert.equal((await f.service.recordMultiplayerGame("alice", { ...evidence(31), credentialId: "b".repeat(32) })).ineligible, true);
});

test("custom profile reward requires a saved display name and cannot be repeated", async () => {
  const f = fixture();
  let at = launch;
  const daily = async () => {
    for (let i = 0; i < 5; i++) {
      at += 1500; f.setTime(at);
      await f.service.awardVerifiedActivity("alice", verified("vision", "cv" + i, at, { mode: "hanging" }));
    }
    at += 1500; f.setTime(at);
    await f.service.awardVerifiedActivity("alice", verified("opening", "co", at));
  };
  await daily();
  Object.assign(f.docs.get("users/alice"), { username: "player", displayName: "" });
  assert.equal((await f.service.claimProfileRecommendation("alice", "customize_profile")).ineligible, true);
  f.docs.get("users/alice").displayName = "Player";
  const first = await f.service.claimProfileRecommendation("alice", "customize_profile");
  assert.equal(first.awardedXp, 25);
  at += 86400000; f.setTime(at);
  await daily();
  f.docs.get("users/alice").displayName = "Another Name";
  assert.equal((await f.service.claimProfileRecommendation("alice", "customize_profile")).duplicate, true);
});

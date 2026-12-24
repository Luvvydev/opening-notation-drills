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
    now: () => time, ...(enabled ? { launchAtMs: launch } : {}) });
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

test("production default is disabled, no Firestore reads or writes", async () => {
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

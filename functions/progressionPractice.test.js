const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProgressionPracticeHandler } = require("./progressionPractice");
const evidence = require("./trainingEvidence.json");
class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
const ctx = { auth: { uid: "player" } };
test("trusted opening transcript and pattern answers, not arbitrary FEN or reward flags", async () => {
  const calls = [];
  const handler = createProgressionPracticeHandler({ HttpsError, now: () => 12345,
    service: { awardVerifiedActivity: async (...args) => calls.push(args) } });
  const [opening, lines] = Object.entries(evidence.openings)[0];
  const [lineId, [openingIdentity, moves]] = Object.entries(lines)[0];
  const complete = { category: "opening", opening, id: lineId, moves };
  await assert.rejects(handler(complete, {}), { code: "unauthenticated" });
  for (const invalid of [{ ...complete, xp: 9000 }, { ...complete, uid: "other" }, { ...complete, moves: moves.slice(0, -1) },
    { ...complete, id: "unknown" }, { ...complete, opening: "__proto__" }, { ...complete, moves: ["a1a2"] }]) {
    await assert.rejects(handler(invalid, ctx), { code: "invalid-argument" });
  }
  await handler(complete, ctx);
  assert.deepEqual(calls[0], ["player", { kind: "position", canonicalId: openingIdentity, occurredAtMs: 12345, training: { category: "opening" } }]);
  const [id, [identity, solutions]] = Object.entries(evidence.patterns)[0];
  const pattern = { category: "pattern", id, moves: solutions[0], sessionId: "session01", recommendation: null };
  for (const invalid of [{ ...pattern, correct: true }, { ...pattern, recommendation: "avatar" },
    { ...pattern, sessionId: 12345678 }, { ...pattern, moves: [] }, { ...pattern, id: "missing" }]) {
    await assert.rejects(handler(invalid, ctx), { code: "invalid-argument" });
  }
  await handler(pattern, ctx);
  assert.deepEqual(calls[1], ["player", { kind: "position", canonicalId: identity, occurredAtMs: 12345,
    training: { category: "pattern", sessionId: "session01", recommendation: null } }]);
  assert.equal(calls.length, 2);
});

test("unsupported review and forged saved mistake requests cannot claim XP", async () => {
  const calls = [];
  const handler = createProgressionPracticeHandler({ HttpsError,
    service: { awardVerifiedActivity: async (...args) => calls.push(args) } });
  for (const category of ["review", "saved_mistake", "mistake", "daily", "recommendation"]) {
    await assert.rejects(handler({ category, id: "fake", moves: ["e2e4"] }, ctx), { code: "invalid-argument" });
  }
  assert.equal(calls.length, 0);
});

test("saved mistake accepts only account-scoped recorded move evidence", async () => {
  const calls = [];
  const handler = createProgressionPracticeHandler({ HttpsError, now: () => 12345,
    service: { awardVerifiedActivity: async (...args) => calls.push(args) } });
  const id = "a".repeat(64);
  const valid = { category: "saved_mistake", id, moves: ["e2e4"], attemptId: "attempt_123456", recommendation: null };
  for (const invalid of [{ ...valid, xp: 500 }, { ...valid, uid: "other" },
    { ...valid, attemptId: "x" }, { ...valid, recommendation: "avatar" }, { ...valid, moves: ["e2e4", "e7e5"] }]) {
    await assert.rejects(handler(invalid, ctx), { code: "invalid-argument" });
  }
  await handler(valid, ctx);
  assert.deepEqual(calls[0], ["player", { kind: "position", canonicalId: "saved:" + id, occurredAtMs: 12345,
    training: { category: "mistake", itemId: id, attemptId: "attempt_123456", move: "e2e4", recommendation: null } }]);
});

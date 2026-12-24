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

test("client-generated reviews and saved mistakes cannot claim position or daily XP", async () => {
  const calls = [];
  const handler = createProgressionPracticeHandler({ HttpsError,
    service: { awardVerifiedActivity: async (...args) => calls.push(args) } });
  for (const category of ["review", "saved_mistake", "mistake", "daily", "recommendation"]) {
    await assert.rejects(handler({ category, id: "fake", moves: ["e2e4"] }, ctx), { code: "invalid-argument" });
  }
  assert.equal(calls.length, 0);
});

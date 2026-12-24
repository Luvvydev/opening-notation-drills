const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProgressionVisionHandler } = require("./progressionVision");
const evidence = require("./visionEvidence.json");
class HttpsError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}
const [id, entry] = Object.entries(evidence)[0];
const [mode, squares] = Object.entries(entry.targets)[0];
const data = { id, mode, squares };
const context = { auth: { uid: "player" } };
test("only exact curated answers reach the server-owned award API", async () => {
  const calls = [];
  const handler = createProgressionVisionHandler({
    service: { awardVerifiedActivity: async (...args) => { calls.push(args); return { enabled: false, awarded: false }; } },
    HttpsError, now: () => 12345
  });
  await assert.rejects(handler(data, {}), { code: "unauthenticated" });
  for (const invalid of [{ ...data, xp: 9999 }, { ...data, uid: "other" }, { ...data, occurredAtMs: 1 },
    { ...data, id: "unknown" }, { ...data, mode: "invalid" }, { ...data, squares: [] },
    { ...data, squares: [...squares, squares[0]] }, { ...data, squares: ["a0"] },
    { ...data, squares: [squares[0] === "a1" ? "b1" : "a1"] }]) {
    await assert.rejects(handler(invalid, context), { code: "invalid-argument" });
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await handler({ ...data, squares: [...squares].reverse() }, context), { enabled: false, awarded: false });
  assert.deepEqual(calls, [["player", { kind: "position", canonicalId: entry.canonical, occurredAtMs: 12345, training: { category: "vision", mode, recommendation: null } }]]);
});
test("same board across modes uses identical reward identity", async () => {
  const [id, entry] = Object.entries(evidence).find(([, item]) => Object.keys(item.targets).length >= 2);
  const identities = [];
  const handler = createProgressionVisionHandler({
    HttpsError, now: () => 12345,
    service: { awardVerifiedActivity: async (_, activity) => identities.push(activity.canonicalId) }
  });
  for (const [mode, squares] of Object.entries(entry.targets)) await handler({ id, mode, squares }, context);
  assert.ok(identities.length >= 2);
  assert.equal(new Set(identities).size, 1);
});

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { eligibleGame, createMultiplayerProgressionHandler } = require("./progressionMultiplayer");
const now = Date.UTC(2026, 11, 27, 10);
const game = { id: "abcd1234", variant: "standard", status: "mate", clock: { initial: 600, increment: 0 }, createdAt: now - 10000, lastMoveAt: now - 1000,
  moves: "e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#", players: { white: { user: { id: "alice" } }, black: { user: { id: "bob" } } } };
test("only completed standard human games of the linked account are accepted", () => {
  assert.ok(eligibleGame(game, game.id, "alice", now));
  assert.ok(eligibleGame({ ...game, status: "draw" }, game.id, "bob", now));
  for (const invalid of [
    { ...game, status: "aborted" }, { ...game, status: "started" }, { ...game, moves: "e4" },
    { ...game, variant: "atomic" }, { ...game, clock: { initial: 60, increment: 0 } }, { ...game, lastMoveAt: now + 1 },
    { ...game, players: { ...game.players, black: { aiLevel: 3 } } },
    { ...game, players: { ...game.players, black: { user: { id: "bot", title: "BOT" } } } }
  ]) assert.equal(eligibleGame(invalid, game.id, "alice", now), false);
  assert.equal(eligibleGame(game, game.id, "carol", now), false);
  assert.equal(eligibleGame(game, "other123", "alice", now), false);
});
test("callable ignores client reward claims and checks authoritative export", async () => {
  let fetched = 0, recorded = 0, throttle;
  class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
  const ref = { collection: () => ref, doc: () => ref };
  const handler = createMultiplayerProgressionHandler({
    db: { collection: () => ref, runTransaction: fn => fn({ get: async () => ({ data: () => throttle }), set: (_, data) => { throttle = data; } }) },
    service: { recordMultiplayerGame: async (uid, evidence) => { recorded++; assert.equal(uid, "uid"); assert.equal(evidence.gameId, game.id); assert.equal(evidence.accountId, "alice"); return { counted: true }; } },
    HttpsError, getSecret: () => "secret", now: () => now,
    readCredential: async () => ({ token: "token", account: { id: "alice" }, credentialId: "a".repeat(32) }),
    fetchImpl: async (url, opts) => { fetched++; assert.match(url, /\/game\/export\/abcd1234\?/); assert.equal(opts.headers.Authorization, "Bearer token"); assert.equal(opts.headers["User-Agent"], "ChessDrills (https://chessdrills.net)"); return { ok: true, json: async () => game }; }
  });
  const context = { auth: { uid: "uid" } };
  await assert.rejects(handler({ gameId: game.id }, {}), { code: "unauthenticated" });
  await assert.rejects(handler({ gameId: game.id, xp: 100 }, context), { code: "invalid-argument" });
  assert.equal(fetched, 0);
  assert.deepEqual(await handler({ gameId: game.id }, context), { counted: true });
  assert.equal(recorded, 1);
  await assert.rejects(handler({ gameId: game.id }, context), { code: "resource-exhausted" });
  assert.equal(fetched, 1);
});

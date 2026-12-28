const test = require("node:test");
const assert = require("node:assert/strict");
const { createLichessConnectionHandler, allowedCallback } = require("./lichessConnection");

class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
const key = "d".repeat(64);
const token = "lip_mock_board_token";
const connect = { action: "connect", code: "mock_code", verifier: "a".repeat(43), clientId: "chessdrills.net", redirectUri: "https://chessdrills.net/lichess-callback.html" };
function setup() {
  const records = new Map();
  const calls = [];
  let clock = 1000000;
  let scope = "board:play";
  let currentToken = token;
  let status = 204;
  let secret = key;
  const db = {
    collection(name) { assert.equal(name, "lichessConnections"); return { doc(uid) { return { uid, get: async () => ({ data: () => records.get(uid) }) }; } }; },
    async runTransaction(work) {
      return work({ get: ref => ref.get(), set: (ref, data, options) => records.set(ref.uid, options?.merge ? { ...records.get(ref.uid), ...data } : data), delete: ref => records.delete(ref.uid) });
    }
  };
  const response = (data, code = 200) => ({ ok: code >= 200 && code < 300, status: code, json: async () => data });
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers["User-Agent"], "ChessDrills (https://chessdrills.net)");
    if (url.endsWith("/api/token") && opts.method === "POST") {
      assert.equal(opts.body.get("code_verifier"), connect.verifier);
      assert.equal(opts.body.get("redirect_uri"), connect.redirectUri);
      return response({ access_token: currentToken, expires_in: 365 * 86400 });
    }
    if (url.endsWith("/api/token/test")) { assert.equal(opts.body, currentToken); return response({ [currentToken]: { userId: "actual", scopes: scope } }); }
    if (url.endsWith("/api/account")) { assert.equal(opts.headers.Authorization, "Bearer " + currentToken); return response({ id: "actual", username: "Actual", perfs: { rapid: { rating: 1000 } } }); }
    if (url.endsWith("/api/token") && opts.method === "DELETE") { assert.ok(opts.headers.Authorization.startsWith("Bearer ")); return response(null, status); }
    throw Error("Unexpected request");
  };
  const handler = createLichessConnectionHandler({ db, HttpsError, getSecret: () => secret, fetchImpl, now: () => clock });
  const call = (uid, data) => handler({ ...data, expectedUid: uid }, { auth: { uid } });
  return { handler, call, records, calls, setClock: value => { clock = value; }, setScope: value => { scope = value; }, setStatus: value => { status = value; }, setSecret: value => { secret = value; }, setToken: value => { currentToken = value; } };
}

test("verified connection restores from any device using the same Firebase UID, ciphertext only at rest", async () => {
  const { call, records, calls } = setup();
  const { session } = await call("member", connect);
  assert.equal(session.token, token);
  assert.equal(session.expiresAt, 1000000 + 365 * 86400000);
  assert.equal(session.account.username, "Actual");
  const saved = records.get("member");
  assert.ok(saved.connection.ciphertext);
  assert.ok(!JSON.stringify(saved).includes(token));
  assert.ok(!JSON.stringify(saved).includes("Actual"));
  assert.deepEqual(await call("member", { action: "restore" }), { session });
  assert.deepEqual(await call("other", { action: "restore" }), { session: null });
  assert.equal(calls.length, 3); // restore never calls Lichess
  records.set("other", saved);
  await assert.rejects(call("other", { action: "restore" }), { code: "unavailable" });
});

test("no authentication, account substitution and callback abuse are rejected", async () => {
  const { handler, call, calls } = setup();
  await assert.rejects(handler(connect, {}), { code: "unauthenticated" });
  await assert.rejects(handler({ action: "restore", expectedUid: "victim" }, { auth: { uid: "other" } }), { code: "invalid-argument" });
  await assert.rejects(call("member", { ...connect, redirectUri: "https://chessdrills.net.evil.test/lichess-callback.html" }), { code: "invalid-argument" });
  assert.equal(calls.length, 0);
  assert.equal(allowedCallback("chessdrills.net-local-pilot", "http://localhost:3000/online-play"), true);
  assert.equal(allowedCallback("chessdrills.net-local-pilot", "http://localhost.evil.test:3000/online-play"), false);
});

test("expiry, invalid scope, active game identity, and connect throttling", async () => {
  const f = setup();
  f.setScope("board:play,email:read");
  await assert.rejects(f.call("member", connect), { code: "failed-precondition" });
  assert.equal(f.records.get("member").connection, undefined);
  assert.equal(f.calls.at(-1).opts.method, "DELETE");
  await assert.rejects(f.call("member", connect), { code: "resource-exhausted" });
  f.setClock(1020000); f.setScope("board:play");
  await assert.rejects(f.call("member", { ...connect, requiredAccountId: "wrong" }), { code: "failed-precondition" });
  f.setClock(1040000);
  const { session } = await f.call("member", connect);
  f.setClock(session.expiresAt + 1);
  assert.deepEqual(await f.call("member", { action: "restore" }), { session: null });
  assert.equal(f.records.has("member"), false);
});

test("disconnect revokes stored Lichess credential; stale device cannot clear newer connection", async () => {
  const f = setup();
  const { session: old } = await f.call("member", connect);
  f.setClock(1020000);
  const { session } = await f.call("member", connect);
  for (const action of ["disconnect", "forget"]) assert.equal((await f.call("member", { action, credentialId: old.credentialId })).changed, true);
  f.setStatus(429);
  await assert.rejects(f.call("member", { action: "disconnect", credentialId: session.credentialId }), { code: "resource-exhausted" });
  assert.ok(f.records.has("member"));
  f.setStatus(401);
  await f.call("member", { action: "disconnect", credentialId: session.credentialId });
  assert.equal(f.records.has("member"), false);
  assert.deepEqual(await f.call("member", { action: "restore" }), { session: null });
});

test("revoked credentials are removed and unavailable encryption key never destroys saved data", async () => {
  const f = setup();
  const { session } = await f.call("member", connect);
  f.setSecret("invalid");
  await assert.rejects(f.call("member", { action: "restore" }), { code: "unavailable" });
  assert.ok(f.records.has("member"));
  f.setSecret(key);
  await f.call("member", { action: "forget", credentialId: session.credentialId });
  assert.deepEqual(await f.call("member", { action: "restore" }), { session: null });
});


test("replacing a saved credential revokes the previous one; stale rating refresh remains on demand", async () => {
  const f = setup();
  const { session: old } = await f.call("member", connect);
  f.setClock(1020000);
  f.setToken("lip_replacement_token");
  const { session } = await f.call("member", connect);
  assert.equal(session.token, "lip_replacement_token");
  assert.equal(f.calls.at(-1).opts.method, "DELETE");
  assert.equal(f.calls.at(-1).opts.headers.Authorization, "Bearer " + old.token);
  f.setClock(1020000 + 86400001);
  const restored = await f.call("member", { action: "restore" });
  assert.equal(restored.session.account.ratings, undefined);
  assert.equal(restored.session.account.username, "Actual");
});

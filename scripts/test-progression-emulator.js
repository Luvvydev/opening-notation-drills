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

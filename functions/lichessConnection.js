const crypto = require("node:crypto");
const COLLECTION = "lichessConnections";
const ROOT = "https://lichess.org";
const LICHESS_USER_AGENT = "ChessDrills (https://chessdrills.net)";
const TOKEN = /^[A-Za-z0-9_]{1,512}$/;
const ID = /^[a-f0-9]{32}$/;
const PROFILE = /^[a-z0-9_-]{2,40}$/i;

function allowedCallback(clientId, redirectUri) {
  if (clientId === "chessdrills.net") return redirectUri === "https://chessdrills.net/lichess-callback.html";
  if (clientId !== "chessdrills.net-local-pilot" || typeof redirectUri !== "string") return false;
  try {
    const url = new URL(redirectUri);
    return ["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.pathname === "/online-play" && !url.search && !url.hash && !url.username && !url.password && url.href === redirectUri;
  } catch (_) { return false; }
}

function keyBytes(secret) {
  if (typeof secret !== "string" || !/^[a-f0-9]{64}$/i.test(secret.trim())) throw new Error("Invalid connection key configuration.");
  return Buffer.from(secret.trim(), "hex");
}

function seal(session, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${session.uid}:${session.credentialId}:v1`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(session), "utf8"), cipher.final()]);
  return { id: session.credentialId, expiresAt: session.expiresAt, iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
}

function unseal(record, uid, key) {
  if (!record || !ID.test(record.id || "")) throw new Error("Invalid saved connection.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(record.iv, "base64"));
  decipher.setAAD(Buffer.from(`${uid}:${record.id}:v1`));
  decipher.setAuthTag(Buffer.from(record.tag, "base64"));
  const session = JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64")), decipher.final()]).toString("utf8"));
  if (session.uid !== uid || session.credentialId !== record.id || !TOKEN.test(session.token || "") ||
      session.expiresAt !== record.expiresAt || !Number.isFinite(session.expiresAt) ||
      !PROFILE.test(session.account?.id || "") || !PROFILE.test(session.account?.username || "")) throw new Error("Invalid saved connection.");
  return session;
}

function createLichessConnectionHandler({ db, HttpsError, getSecret, fetchImpl = fetch, now = Date.now }) {
  const error = (code, message) => new HttpsError(code, message);
  async function request(path, options = {}, allowUnauthorized = false) {
    let response;
    try { response = await fetchImpl(ROOT + path, { ...options, headers: { ...options.headers, "User-Agent": LICHESS_USER_AGENT }, redirect: "error", signal: AbortSignal.timeout(12000) }); }
    catch (_) { throw error("unavailable", "Lichess is temporarily unavailable. Try again."); }
    if (response.status === 429) throw error("resource-exhausted", "Lichess rate limit reached. Wait at least 60 seconds before retrying.");
    if (response.status === 401 && allowUnauthorized) return response;
    if (!response.ok) throw error(response.status === 400 || response.status === 401 ? "failed-precondition" : "unavailable", "Lichess did not accept the connection request. Try again.");
    return response;
  }
  const bearer = token => ({ Authorization: "Bearer " + token });
  async function revoke(token) { await request("/api/token", { method: "DELETE", headers: bearer(token) }, true); }
  const deleteIfCurrent = (ref, id) => db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.data()?.connection?.id === id) tx.delete(ref);
  });

  return async function handle(data, context) {
    const uid = context.auth?.uid;
    if (!uid) throw error("unauthenticated", "Sign in to ChessDrills first.");
    if (!data || data.expectedUid !== uid || !["connect", "restore", "disconnect", "forget"].includes(data.action)) throw error("invalid-argument", "Invalid connection action.");
    const ref = db.collection(COLLECTION).doc(uid);
    let key;
    try { key = keyBytes(getSecret()); }
    catch (_) { throw error("unavailable", "Connection storage is unavailable. Try again later."); }
    if (data.action === "connect") {
      if (!allowedCallback(data.clientId, data.redirectUri) || typeof data.code !== "string" || !TOKEN.test(data.code) ||
          typeof data.verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(data.verifier) ||
          (data.requiredAccountId != null && !PROFILE.test(data.requiredAccountId))) throw error("invalid-argument", "Invalid Lichess authorization request.");
      const attempt = crypto.randomBytes(16).toString("hex");
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const previous = snap.data()?.attemptedAt;
        if (Number.isFinite(previous) && now() - previous < 10000) throw error("resource-exhausted", "Wait before trying to connect again.");
        tx.set(ref, { attemptedAt: now(), attempt }, { merge: true });
      });
      const result = await (await request("/api/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: data.code, code_verifier: data.verifier, redirect_uri: data.redirectUri, client_id: data.clientId }) })).json();
      const expiresAt = now() + result.expires_in * 1000;
      if (typeof result.access_token !== "string" || !TOKEN.test(result.access_token) || !Number.isFinite(result.expires_in) || result.expires_in <= 0 || !Number.isFinite(expiresAt)) throw error("failed-precondition", "Invalid Lichess token response.");
      const token = result.access_token;
      let session;
      try {
        // Lichess returns scopes via its token-test endpoint, not the OAuth exchange response.
        const tested = await (await request("/api/token/test", { method: "POST", headers: { "Content-Type": "text/plain" }, body: token })).json();
        const verified = tested[token];
        if (verified?.scopes !== "board:play" || !PROFILE.test(verified.userId || "")) throw error("failed-precondition", "Only Lichess board play permission is supported.");
        const account = await (await request("/api/account", { headers: bearer(token) })).json();
        if (!PROFILE.test(account.id || "") || !PROFILE.test(account.username || "") || account.id !== verified.userId || account.title === "BOT") throw error("failed-precondition", "Connect a normal Lichess player account.");
        if (data.requiredAccountId && account.id !== data.requiredAccountId) throw error("failed-precondition", "Reconnect the original Lichess account to recover your game.");
        const ratings = {};
        for (const perf of ["rapid", "classical"]) if (Number.isFinite(account.perfs?.[perf]?.rating)) ratings[perf] = account.perfs[perf].rating;
        session = { uid, token, account: { id: account.id, username: account.username, ratings }, ratingsAt: now(), expiresAt, credentialId: crypto.randomBytes(16).toString("hex") };
        const connection = seal(session, key);
        // If replacing a previously saved authorization, revoke that credential
        // before publishing the replacement so old devices cannot keep playing.
        const before = (await ref.get()).data();
        if (before?.attempt !== attempt) throw error("failed-precondition", "Connection changed. Try again.");
        if (before.connection && before.connection.expiresAt > now()) {
          const previous = unseal(before.connection, uid, key);
          if (previous.token !== token) await revoke(previous.token);
        }
        await db.runTransaction(async tx => {
          const snap = await tx.get(ref);
          if (snap.data()?.attempt !== attempt) throw error("failed-precondition", "Connection changed. Try again.");
          tx.set(ref, { connection }, { merge: true });
        });
      } catch (err) {
        // Do not leave a newly issued credential behind when validation/storage fails.
        // A 429 requires a pause; do not send an additional Lichess request.
        if (err?.code !== "resource-exhausted") { try { await revoke(token); } catch (_) {} }
        if (err instanceof HttpsError) throw err;
        throw error("unavailable", "Could not save the Lichess connection. Try again.");
      }
      return { session };
    }
    const snap = await ref.get();
    const record = snap.data()?.connection;
    if (!record) return { session: null };
    if (data.action !== "restore" && (!ID.test(data.credentialId || "") || data.credentialId !== record.id)) return { session: null, changed: true };
    if (!Number.isFinite(record.expiresAt) || record.expiresAt <= now() || data.action === "forget") {
      await deleteIfCurrent(ref, record.id);
      return { session: null };
    }
    let session;
    try { session = unseal(record, uid, key); }
    catch (_) { throw error("unavailable", "Could not read the saved connection. Try again later."); }
    if (data.action === "disconnect") {
      await revoke(session.token);
      await deleteIfCurrent(ref, record.id);
      return { session: null };
    }
    // After one day, the existing Board controller refreshes ratings on demand.
    // Avoid displaying the rating captured at initial authorization forever.
    if (!Number.isFinite(session.ratingsAt) || now() - session.ratingsAt > 86400000) {
      const { ratings, ...identity } = session.account;
      session = { ...session, account: identity };
    }
    return { session };
  };
}

// Internal only. Do not expose the decrypted token through a reward callable.
async function readLichessCredential(db, uid, secret, now) {
  const record = (await db.collection(COLLECTION).doc(uid).get()).data()?.connection;
  if (!record || !Number.isFinite(record.expiresAt) || record.expiresAt <= now) return null;
  return unseal(record, uid, keyBytes(secret));
}

module.exports = { createLichessConnectionHandler, allowedCallback, readLichessCredential, LICHESS_USER_AGENT };

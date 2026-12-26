// Online play is restricted to the production origin and opt-in localhost. Never persist OAuth tokens in Firebase.
export const ONLINE_PATH = "/online-play";
export const PRESETS = Object.freeze([
  { label: "5+5", time: 5, increment: 5 },
  { label: "10+0", time: 10, increment: 0 },
  { label: "15+0", time: 15, increment: 0 },
  { label: "30+0", time: 30, increment: 0 }
]);

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const SESSION = "chessdrills.lichessPilot.session.v1";
const PENDING = "chessdrills.lichessPilot.oauth.v1";
const ACTIVE = "chessdrills.lichessPilot.active.v1";
export const COMPLETED_REVIEW = "chessdrills.lichessPilot.completedReview.v1";
const CLIENT = "chessdrills.net-local-pilot";
const PRODUCTION_ORIGIN = "https://chessdrills.net";
const PRODUCTION_CLIENT = "chessdrills.net";
const PRODUCTION_CALLBACK = "/lichess-callback.html";
const ROOT = "https://lichess.org";
const TOKEN_FORMAT = /^[A-Za-z0-9_]+$/;
export const validGameId = id => typeof id === "string" && /^[A-Za-z0-9]{8}$/.test(id);

export function lichessPilotEnabled() {
  if (typeof window === "undefined" || process.env.REACT_APP_LICHESS_PILOT === "false") return false;
  if (process.env.NODE_ENV === "production") return window.location.origin === PRODUCTION_ORIGIN;
  return process.env.NODE_ENV === "development" && process.env.REACT_APP_LICHESS_PILOT === "true" &&
    LOOPBACK.includes(window.location.hostname);
}

function oauthClient() {
  return window.location.origin === PRODUCTION_ORIGIN ? PRODUCTION_CLIENT : CLIENT;
}

function oauthRedirectUri() {
  return window.location.origin + (window.location.origin === PRODUCTION_ORIGIN ? PRODUCTION_CALLBACK : ONLINE_PATH);
}

export function readPilotCallback(uid) {
  const pending = read(PENDING);
  return lichessPilotEnabled() && pending?.uid === uid && typeof pending.callbackSearch === "string" ? pending.callbackSearch : "";
}

function read(key) {
  try { return JSON.parse(sessionStorage.getItem(key)); } catch (_) { return null; }
}

function write(key, value) {
  if (value === null) sessionStorage.removeItem(key);
  else sessionStorage.setItem(key, JSON.stringify(value));
}

export function clearForeignPilotState(uid) {
  for (const key of [SESSION, PENDING, ACTIVE, COMPLETED_REVIEW]) {
    try {
      const value = read(key);
      if (value && (!uid || value.uid !== uid)) write(key, null);
    } catch (_) {}
  }
}

export function readPilotSession(uid) {
  const value = read(SESSION);
  return uid && value?.uid === uid && TOKEN_FORMAT.test(value.token || "") &&
    typeof value.account?.id === "string" && typeof value.account?.username === "string" &&
    Number.isFinite(value.expiresAt) && value.expiresAt > Date.now() ? value : null;
}

export function savePilotRatings(uid, account) {
  const session = readPilotSession(uid);
  if (!session || account?.id !== session.account.id) return null;
  const ratings = { rapid: account.perfs?.rapid?.rating, classical: account.perfs?.classical?.rating };
  write(SESSION, { ...session, account: { ...session.account, ratings } });
  return ratings;
}

export function consumeProfileUsername(uid) {
  const session = readPilotSession(uid);
  if (!session?.profileFill) return null;
  write(SESSION, { ...session, profileFill: false });
  return session.account.username;
}

export function readPilotActivity(uid) {
  const value = read(ACTIVE);
  return uid && value?.uid === uid && (value.gameId === null || validGameId(value.gameId)) ? value : null;
}

export function savePilotActivity(uid, gameId) {
  if (!uid || (gameId !== null && !validGameId(gameId))) throw new Error("Invalid local game reference.");
  const account = read(SESSION)?.uid === uid ? read(SESSION).account : null;
  write(ACTIVE, { uid, gameId, accountId: account?.id, username: account?.username });
}

export function clearPilotActivity(uid) {
  if (readPilotActivity(uid)) write(ACTIVE, null);
}

export function clearPilotSession(uid) {
  if (read(SESSION)?.uid === uid) write(SESSION, null);
}

let blockedUntil = 0;
const COOLDOWN = "chessdrills.lichessPilot.cooldown.v1";

export function getPilotCooldownMs() {
  const stored = read(COOLDOWN);
  return Math.max(0, Math.max(blockedUntil, Number(stored) || 0) - Date.now());
}

export class LichessRequestError extends Error {
  constructor(status) {
    super(status === 401 ? "Lichess authorization expired or was revoked. Reconnect your account."
      : status === 429 ? "Lichess rate limit reached. Wait at least 60 seconds before retrying."
      : status === 403 ? "Lichess did not permit this action or time control."
      : status === 400 ? "Lichess rejected this request. Check the game or time control."
      : "Lichess request failed (" + status + ").");
    this.status = status;
  }
}

// All paths are application-controlled and never accepted from the OAuth response.
export async function lichessRequest(path, { token, body, method = "GET", signal, accept } = {}) {
  if (getPilotCooldownMs() > 0) throw new LichessRequestError(429);
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (accept) headers.Accept = accept;
  if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  const response = await fetch(ROOT + path, { method, headers, body, signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
  if (response.status === 429) {
    const header = response.headers.get("Retry-After");
    const now = Date.now();
    const seconds = Number(header);
    const retry = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
    blockedUntil = Math.max(now + Math.max(60000, retry || 0), now + getPilotCooldownMs());
    try { write(COOLDOWN, blockedUntil); } catch (_) {}
  }
  if (!response.ok) throw new LichessRequestError(response.status);
  return response;
}

function randomString() {
  return base64Url(window.crypto.getRandomValues(new Uint8Array(32)));
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function createPilotAuthorization(uid, username, returnToProfile = false) {
  if (!lichessPilotEnabled() || !uid || !window.crypto?.subtle) throw new Error("Use an enabled ChessDrills session to connect.");
  const active = readPilotActivity(uid);
  if (active && !active.accountId) throw new Error("Finish the current online game before changing accounts.");
  if (active) username = active.username;
  const verifier = randomString();
  const state = randomString();
  const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const redirectUri = oauthRedirectUri();
  write(PENDING, { uid, verifier, state, redirectUri, issuedAt: Date.now(), returnToProfile, requiredAccountId: active?.accountId });
  const params = new URLSearchParams({
    response_type: "code", client_id: oauthClient(), redirect_uri: redirectUri,
    code_challenge_method: "S256", code_challenge: base64Url(new Uint8Array(digest)), state, scope: "board:play"
  });
  if (/^[a-z0-9_-]{2,40}$/i.test(username || "")) params.set("username", username);
  return ROOT + "/oauth?" + params;
}

export async function completePilotAuthorization(uid, search, signal, isCurrent = () => true) {
  const params = new URLSearchParams(search);
  const pending = read(PENDING);
  if (!lichessPilotEnabled() || !pending || pending.uid !== uid || pending.state !== params.get("state") ||
      pending.redirectUri !== oauthRedirectUri() ||
      !Number.isFinite(pending.issuedAt) || Date.now() - pending.issuedAt > 10 * 60 * 1000 || pending.issuedAt > Date.now()) {
    throw new Error("Lichess connection could not be verified. Start a new connection.");
  }
  write(PENDING, null); // consume before exchanging: no replay
  if (params.has("error")) throw new Error("Lichess authorization was canceled.");
  const code = params.get("code");
  if (!TOKEN_FORMAT.test(code || "")) throw new Error("Invalid Lichess authorization response.");
  const response = await lichessRequest("/api/token", {
    method: "POST", signal, body: new URLSearchParams({
      grant_type: "authorization_code", code, code_verifier: pending.verifier,
      redirect_uri: pending.redirectUri, client_id: oauthClient()
    })
  });
  const result = await response.json();
  if (!TOKEN_FORMAT.test(result.access_token || "") || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
    throw new Error("Invalid Lichess token response.");
  }
  const account = await (await lichessRequest("/api/account", { token: result.access_token, signal })).json();
  if (!account?.id || !account?.username || account.title === "BOT") throw new Error("Connect a normal Lichess player account.");
  if (pending.requiredAccountId && account.id !== pending.requiredAccountId) {
    try { await lichessRequest("/api/token", { token: result.access_token, method: "DELETE", signal }); } catch (_) {}
    throw new Error("Reconnect the original Lichess account to recover your game.");
  }
  if (!isCurrent() || signal?.aborted) throw new Error("ChessDrills account changed. Connect again.");
  // Keep the credential only for this browser tab, bounded by the token expiry.
  const session = { uid, token: result.access_token, account: { id: account.id, username: account.username, ratings: { rapid: account.perfs?.rapid?.rating, classical: account.perfs?.classical?.rating } },
    expiresAt: Date.now() + Math.min(result.expires_in, 12 * 60 * 60) * 1000, profileFill: pending.returnToProfile === true };
  write(SESSION, session);
  return { session, returnToProfile: pending.returnToProfile === true };
}

export async function revokePilotSession(uid, token) {
  await lichessRequest("/api/token", { token, method: "DELETE" });
  clearPilotSession(uid);
}

export function seekBody(label, rated) {
  const preset = PRESETS.find(item => item.label === label);
  if (!preset || typeof rated !== "boolean") throw new Error("Select a supported pilot time control.");
  return new URLSearchParams({ time: String(preset.time), increment: String(preset.increment),
    rated: String(rated), variant: "standard", color: "random" });
}

// NDJSON permits arbitrary transport chunk boundaries and blank keep-alive lines.
export async function readNdjson(response, onEvent, signal) {
  if (!response.body?.getReader) throw new Error("This browser does not support live Lichess streams.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) return;
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop();
      for (const line of lines) {
        if (signal?.aborted) return;
        if (line.trim()) onEvent(JSON.parse(line));
      }
      if (done) {
        if (rest.trim()) onEvent(JSON.parse(rest));
        return;
      }
      if (rest.length > 1000000) throw new Error("Invalid Lichess stream.");
    }
  } finally {
    try { await reader.cancel(); } catch (_) {}
    reader.releaseLock();
  }
}

export async function drainSeek(response, signal) {
  if (!response.body?.getReader) throw new Error("This browser does not support live matchmaking.");
  const reader = response.body.getReader();
  let closing;
  const close = () => {
    if (!closing) closing = Promise.resolve().then(() => reader.cancel()).catch(() => {});
    return closing;
  };
  // Cancel the response body itself, even when a read is currently pending.
  signal.addEventListener("abort", close, { once: true });
  try {
    while (!signal.aborted) {
      const { done } = await reader.read();
      if (done) return;
    }
  } finally {
    signal.removeEventListener("abort", close);
    await close();
    reader.releaseLock();
  }
}

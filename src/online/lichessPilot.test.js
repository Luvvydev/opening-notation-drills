import { TextEncoder, TextDecoder } from "util";
import { createHash, randomFillSync } from "crypto";
import fs from "fs";
import vm from "vm";
import { createPilotAuthorization, completePilotAuthorization, readPilotSession, readPilotActivity,
  savePilotActivity, clearForeignPilotState, consumeProfileUsername, readPilotCallback, restorePilotSession, revokePilotSession, seekBody, readNdjson, drainSeek, lichessPilotEnabled, lichessRequest, getPilotCooldownMs } from "./lichessPilot";

import { requestPilotConnection } from "./pilotConnectionCloud";
jest.mock("./pilotConnectionCloud", () => ({ requestPilotConnection: jest.fn() }));
const cloudSession = () => ({ uid: "firebase-id", token: "local_mock_token", expiresAt: Date.now() + 999990000, credentialId: "a".repeat(32), account: { id: "actual", username: "Actual" } });

const originalEnv = process.env.NODE_ENV;
const originalFlag = process.env.REACT_APP_LICHESS_PILOT;
const originalCrypto = window.crypto;
const oldFetch = global.fetch;
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  process.env.NODE_ENV = "development";
  process.env.REACT_APP_LICHESS_PILOT = "true";
  global.TextEncoder = TextEncoder;
  global.TextDecoder = TextDecoder;
  Object.defineProperty(window, "crypto", { configurable: true, value: {
    getRandomValues: array => randomFillSync(array),
    subtle: { digest: async (_, bytes) => createHash("sha256").update(bytes).digest() }
  } });
  global.fetch = jest.fn();
  requestPilotConnection.mockReset();
});
afterEach(() => {
  process.env.NODE_ENV = originalEnv;
  if (originalFlag === undefined) delete process.env.REACT_APP_LICHESS_PILOT;
  else process.env.REACT_APP_LICHESS_PILOT = originalFlag;
  Object.defineProperty(window, "crypto", { configurable: true, value: originalCrypto });
  global.fetch = oldFetch;
});

const response = data => ({ ok: true, status: 200, json: async () => data });
test("localhost is opt-in, PKCE challenge is correct, username is only a hint", async () => {
  expect(lichessPilotEnabled()).toBe(true);
  const url = new URL(await createPilotAuthorization("firebase-id", "ChaosTempo101", true));
  const pending = JSON.parse(sessionStorage.getItem("chessdrills.lichessPilot.oauth.v1"));
  const digest = createHash("sha256").update(pending.verifier).digest("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  expect(url.origin).toBe("https://lichess.org");
  expect(url.searchParams.get("code_challenge")).toBe(digest);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("scope")).toBe("board:play");
  expect(url.searchParams.get("username")).toBe("ChaosTempo101");
  expect(url.href).not.toContain(pending.verifier);
  process.env.NODE_ENV = "production";
  expect(lichessPilotEnabled()).toBe(false);
});

test("only a matching, single-use state can exchange a code; account identity is verified independently of hint", async () => {
  const url = new URL(await createPilotAuthorization("firebase-id", "Hint", true));
  const state = url.searchParams.get("state");
  await expect(completePilotAuthorization("other", "?code=code&state=" + state)).rejects.toThrow();
  await expect(completePilotAuthorization("firebase-id", "?code=code&state=bad")).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect(requestPilotConnection).not.toHaveBeenCalled();
  requestPilotConnection.mockResolvedValueOnce({ session: cloudSession() });
  const result = await completePilotAuthorization("firebase-id", "?code=code&state=" + state);
  expect(result.returnToProfile).toBe(true);
  expect(result.session.account.username).toBe("Actual");
  expect(requestPilotConnection).toHaveBeenCalledWith("firebase-id", expect.objectContaining({ action: "connect", code: "code", clientId: "chessdrills.net-local-pilot" }));
  expect(result.session.expiresAt - Date.now()).toBeGreaterThan(12 * 60 * 60 * 1000);
  expect(fetch).not.toHaveBeenCalled();
  expect(readPilotSession("other")).toBeNull();
  expect(readPilotSession("firebase-id").account.id).toBe("actual");
  expect(consumeProfileUsername("firebase-id")).toBe("Actual");
  expect(consumeProfileUsername("firebase-id")).toBeNull();
  expect(localStorage.length).toBe(0);
  await expect(completePilotAuthorization("firebase-id", "?code=code&state=" + state)).rejects.toThrow();
  savePilotActivity("firebase-id", "abcd1234");
  expect(readPilotActivity("other")).toBeNull();
  clearForeignPilotState("other");
  expect(readPilotSession("firebase-id")).toBeNull();
  expect(readPilotActivity("firebase-id")).toBeNull();
});

test("four presets only, including 5+5 (seconds increment), 10, 15, 30; no arbitrary blitz", () => {
  for (const [label, time, increment] of [["5+5", "5", "5"], ["10+0", "10", "0"], ["15+0", "15", "0"], ["30+0", "30", "0"]]) {
    const form = seekBody(label, false);
    expect(form.get("time")).toBe(time);
    expect(form.get("increment")).toBe(increment);
    expect(form.get("rated")).toBe("false");
    expect(seekBody(label, true).get("rated")).toBe("true");
  }
  expect(() => seekBody("5+0", true)).toThrow();
});

test("NDJSON reconstructs split events, ignores keepalives, handles final record without newline", async () => {
  const chunks = ["\n{\"type\":\"game", "Start\"}\n\n", "{\"type\":\"gameFinish\"}"];
  const reader = { read: jest.fn(async () => chunks.length ? { done: false, value: new TextEncoder().encode(chunks.shift()) } : { done: true }),
    cancel: jest.fn(async () => {}), releaseLock: jest.fn() };
  const callback = jest.fn();
  await readNdjson({ body: { getReader: () => reader } }, callback);
  expect(callback.mock.calls.map(call => call[0].type)).toEqual(["gameStart", "gameFinish"]);
  expect(reader.releaseLock).toHaveBeenCalled();
});

test("429 stores a same-tab cooldown and blocks requests until the full Retry-After interval", async () => {
  let now = 2000000;
  const clock = jest.spyOn(Date, "now").mockImplementation(() => now);
  try {
    fetch.mockResolvedValueOnce({ ok: false, status: 429, headers: { get: () => "75" } });
    await expect(lichessRequest("/api/account")).rejects.toMatchObject({ status: 429 });
    expect(getPilotCooldownMs()).toBe(75000);
    expect(JSON.parse(sessionStorage.getItem("chessdrills.lichessPilot.cooldown.v1"))).toBe(now + 75000);
    await expect(lichessRequest("/api/account")).rejects.toMatchObject({ status: 429 });
    expect(fetch).toHaveBeenCalledTimes(1);
    now += 75001;
    fetch.mockResolvedValueOnce(response({}));
    await expect(lichessRequest("/api/account")).resolves.toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
    now = 3000000;
    fetch.mockResolvedValueOnce({ ok: false, status: 429, headers: { get: () => new Date(now + 90000).toUTCString() } });
    await expect(lichessRequest("/api/account")).rejects.toMatchObject({ status: 429 });
    expect(getPilotCooldownMs()).toBe(90000);
  } finally { clock.mockRestore(); }
});

test("canceling a seek closes a pending read and waits for the body cancellation to complete", async () => {
  let finishRead, finishCancel;
  const reader = {
    read: jest.fn(() => new Promise(resolve => { finishRead = resolve; })),
    cancel: jest.fn(() => new Promise(resolve => { finishRead({ done: true }); finishCancel = resolve; })),
    releaseLock: jest.fn()
  };
  const ctrl = new AbortController();
  const draining = drainSeek({ body: { getReader: () => reader } }, ctrl.signal);
  expect(reader.read).toHaveBeenCalledTimes(1);
  ctrl.abort();
  await Promise.resolve();
  await Promise.resolve();
  expect(reader.cancel).toHaveBeenCalledTimes(1);
  expect(reader.releaseLock).not.toHaveBeenCalled();
  finishCancel();
  await draining;
  expect(reader.releaseLock).toHaveBeenCalledTimes(1);
});

test("production is enabled only on the canonical HTTPS origin and can be switched off", () => {
  const original = Object.getOwnPropertyDescriptor(window, "location");
  const setOrigin = url => Object.defineProperty(window, "location", { configurable: true, value: new URL(url) });
  try {
    process.env.NODE_ENV = "production";
    delete process.env.REACT_APP_LICHESS_PILOT;
    setOrigin("https://chessdrills.net");
    expect(lichessPilotEnabled()).toBe(true);
    process.env.REACT_APP_LICHESS_PILOT = "false";
    expect(lichessPilotEnabled()).toBe(false);
    process.env.REACT_APP_LICHESS_PILOT = "true";
    for (const url of ["http://chessdrills.net", "https://www.chessdrills.net", "https://chessdrills.net.attacker.example", "http://localhost:3000"]) {
      setOrigin(url);
      expect(lichessPilotEnabled()).toBe(false);
    }
  } finally { Object.defineProperty(window, "location", original); }
});

test("production callback uses the static page, strips the response URL and exchanges once", async () => {
  const original = Object.getOwnPropertyDescriptor(window, "location");
  const redirect = jest.fn();
  try {
    process.env.NODE_ENV = "production";
    delete process.env.REACT_APP_LICHESS_PILOT;
    Object.defineProperty(window, "location", { configurable: true, value: new URL("https://chessdrills.net") });
    const url = new URL(await createPilotAuthorization("firebase-id", "Hint", true));
    expect(url.searchParams.get("client_id")).toBe("chessdrills.net");
    expect(url.searchParams.get("redirect_uri")).toBe("https://chessdrills.net/lichess-callback.html");
    const html = fs.readFileSync("public/lichess-callback.html", "utf8");
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).toContain('content="no-referrer"');
    const callback = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const context = { sessionStorage, URLSearchParams, window: { location: {
      origin: "https://chessdrills.net", search: "?code=test_code&state=" + url.searchParams.get("state"), replace: redirect
    } } };
    vm.runInNewContext(callback, context);
    expect(redirect).toHaveBeenCalledWith("/?p=/online-play");
    expect(readPilotCallback("wrong")).toBe("");
    const search = readPilotCallback("firebase-id");
    expect(search).toContain("test_code");
    requestPilotConnection.mockResolvedValueOnce({ session: cloudSession() });
    await completePilotAuthorization("firebase-id", search);
    expect(requestPilotConnection).toHaveBeenCalledWith("firebase-id", expect.objectContaining({ action: "connect", clientId: "chessdrills.net", redirectUri: "https://chessdrills.net/lichess-callback.html" }));
    expect(readPilotCallback("firebase-id")).toBe("");
    expect(localStorage.length).toBe(0);
    await expect(completePilotAuthorization("firebase-id", search)).rejects.toThrow();
    expect(requestPilotConnection).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    context.window.location.search = "?code=bad&state=bad";
    vm.runInNewContext(callback, context);
    expect(redirect).toHaveBeenLastCalledWith("/?p=/online-play&q=error%3Dinvalid_callback");
  } finally { Object.defineProperty(window, "location", original); }
});


test("restores a verified cloud connection after all browser storage is cleared", async () => {
  const session = cloudSession();
  sessionStorage.clear(); localStorage.clear();
  requestPilotConnection.mockResolvedValueOnce({ session });
  expect(await restorePilotSession("firebase-id")).toEqual(session);
  expect(readPilotSession("firebase-id")).toEqual(session);
  expect(readPilotSession("other")).toBeNull();
  expect(localStorage.length).toBe(0);
  expect(requestPilotConnection).toHaveBeenCalledWith("firebase-id", { action: "restore" });
  expect(fetch).not.toHaveBeenCalled();
});

test("restore rejects foreign sessions, account changes and expired values", async () => {
  requestPilotConnection.mockResolvedValueOnce({ session: cloudSession() });
  await expect(restorePilotSession("other")).rejects.toThrow("Invalid saved");
  requestPilotConnection.mockResolvedValueOnce({ session: { ...cloudSession(), expiresAt: Date.now() - 1 } });
  await expect(restorePilotSession("firebase-id")).rejects.toThrow("Invalid saved");
  let current = true;
  requestPilotConnection.mockImplementationOnce(async () => { current = false; return { session: cloudSession() }; });
  expect(await restorePilotSession("firebase-id", () => current)).toBeNull();
  expect(readPilotSession("firebase-id")).toBeNull();
});

test("disconnect removes local copy and requests server revocation by credential id", async () => {
  const session = cloudSession();
  requestPilotConnection.mockResolvedValueOnce({ session }).mockResolvedValueOnce({ session: null });
  await restorePilotSession(session.uid);
  await revokePilotSession(session.uid, session.token);
  expect(requestPilotConnection).toHaveBeenLastCalledWith(session.uid, { action: "disconnect", credentialId: session.credentialId });
  expect(readPilotSession(session.uid)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("401 forgets only the matching saved credential; non-authentication errors preserve it", async () => {
  const session = cloudSession();
  requestPilotConnection.mockResolvedValueOnce({ session }).mockResolvedValueOnce({ session: null });
  await restorePilotSession(session.uid);
  fetch.mockResolvedValueOnce({ ok: false, status: 503 });
  await expect(lichessRequest("/api/account", { token: session.token })).rejects.toMatchObject({ status: 503 });
  expect(readPilotSession(session.uid)).not.toBeNull();
  fetch.mockResolvedValueOnce({ ok: false, status: 401 });
  await expect(lichessRequest("/api/account", { token: session.token })).rejects.toMatchObject({ status: 401 });
  expect(readPilotSession(session.uid)).toBeNull();
  expect(requestPilotConnection).toHaveBeenLastCalledWith(session.uid, { action: "forget", credentialId: session.credentialId });
});

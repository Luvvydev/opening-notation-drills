import { PilotController, SEEK_RELEASE_GRACE_MS, LIVE_RECONNECT_DELAYS_MS, LIVE_CONNECT_TIMEOUT_MS } from "./PilotController";
import { lichessRequest, readNdjson, drainSeek, readPilotActivity } from "./lichessPilot";

jest.mock("./lichessPilot", () => ({
  ...jest.requireActual("./lichessPilot"), lichessRequest: jest.fn(), readNdjson: jest.fn(), drainSeek: jest.fn()
}));
const session = { uid: "member", token: "mock", account: { id: "own", username: "Own", ratings: { rapid: 1000, classical: 1050 } }, expiresAt: 9999999999999 };
const gameId = "abcd1234";
const state = { type: "gameState", moves: "", status: "started", wtime: 600000, btime: 600000 };
const full = { type: "gameFull", id: gameId, speed: "rapid", variant: { key: "standard" },
  white: { id: "own" }, black: { id: "opponent" }, initialFen: "startpos", state };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const flush = async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); };
let eventHandler, gameHandler, controller;
const waitAbort = signal => new Promise(resolve => {
  if (signal.aborted) resolve();
  else signal.addEventListener("abort", resolve, { once: true });
});

beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  sessionStorage.setItem("chessdrills.lichessPilot.session.v1", JSON.stringify(session));
  lichessRequest.mockImplementation(async path => ({
    path, json: async () => ({ nowPlaying: [] })
  }));
  readNdjson.mockImplementation((response, receive, signal) => {
    if (response.path === "/api/stream/event") eventHandler = receive;
    else gameHandler = receive;
    return waitAbort(signal);
  });
  drainSeek.mockImplementation((_, signal) => waitAbort(signal));
  controller = new PilotController(session, jest.fn());
});
afterEach(() => { controller.stop(); jest.useRealTimers(); });

test("event stream opens before public seek, instant match opens the game, moves update only from server", async () => {
  await controller.start();
  expect(controller.state.phase).toBe("idle");
  const seek = controller.seek("10+0", true);
  await tick();
  expect(lichessRequest.mock.calls.map(call => call[0])).toEqual(["/api/account/playing?nb=50", "/api/stream/event", "/api/board/seek"]);
  eventHandler({ type: "gameStart", game: { gameId, speed: "rapid", variant: { key: "standard" } } });
  await seek;
  await tick();
  gameHandler(full);
  expect(controller.state.phase).toBe("playing");
  expect(controller.canMove()).toBe(true);
  await controller.move("e2e4");
  expect(controller.state.position.ply).toBe(0);
  expect(controller.state.optimistic.chess.get("e4").type).toBe("p");
  expect(controller.state.pending).toBe(true);
  await controller.move("d2d4");
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/"))).toHaveLength(1);
  gameHandler({ ...state, moves: "e2e4" });
  expect(controller.state.position.ply).toBe(1);
  expect(controller.canMove()).toBe(false);
  gameHandler({ ...state, moves: "e2e4 e7e5" });
  expect(controller.canMove()).toBe(true);
  gameHandler({ ...state, moves: "e2e4 e7e5", status: "resign", winner: "white" });
  expect(controller.state.phase).toBe("finished");
  expect(readPilotActivity("member")).toBeNull();
});

test("cancellation waits for reader closure and the server grace period, reuses one event stream, and automatically starts the queued seek", async () => {
  jest.useFakeTimers();
  await controller.start();
  let finishReader;
  drainSeek.mockImplementationOnce((_, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => { finishReader = resolve; }, { once: true });
  }));
  const seek = controller.seek("5+5", false);
  await flush();
  expect(controller.state.phase).toBe("seeking");
  const eventSignal = lichessRequest.mock.calls.find(call => call[0] === "/api/stream/event")[1].signal;
  const firstSeekSignal = lichessRequest.mock.calls.find(call => call[0] === "/api/board/seek")[1].signal;
  controller.cancelSeek();
  expect(controller.state.phase).toBe("canceling");
  expect(eventSignal.aborted).toBe(false);
  expect(firstSeekSignal.aborted).toBe(false); // Reader is closed before aborting its fetch.
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS);
  await flush();
  await controller.seek("10+0", true);
  expect(controller.state.queuedSearch).toEqual({ label: "10+0", rated: true });
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
  finishReader();
  await flush();
  expect(firstSeekSignal.aborted).toBe(true);
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS - 1);
  await flush();
  expect(controller.state.phase).toBe("canceling");
  expect(lichessRequest.mock.calls.filter(call => call[0].startsWith("/api/account/playing"))).toHaveLength(1);
  jest.advanceTimersByTime(1);
  await seek;
  await flush();
  expect(controller.state.phase).toBe("seeking");
  expect(controller.state.queuedSearch).toBeNull();
  expect(readPilotActivity("member")).not.toBeNull();
  expect(eventSignal.aborted).toBe(false);
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/stream/event")).toHaveLength(1);
  const seeks = lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek");
  expect(seeks).toHaveLength(2);
  expect(seeks[1][1].body.get("time")).toBe("10");
  expect(seeks[1][1].body.get("rated")).toBe("true");
  controller.cancelSeek();
  await flush();
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS);
  await flush();
  expect(controller.state.phase).toBe("idle");
});

test("an event stream closing during cancellation does not shorten the seek grace interval", async () => {
  jest.useFakeTimers();
  await controller.start();
  let closeEvent;
  readNdjson.mockImplementationOnce((_, receive, signal) => new Promise(resolve => {
    closeEvent = resolve;
    signal.addEventListener("abort", resolve, { once: true });
  }));
  const seek = controller.seek("5+5", false);
  await flush();
  controller.cancelSeek();
  await flush();
  closeEvent();
  await flush();
  expect(controller.state.phase).toBe("canceling");
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS - 1);
  await flush();
  expect(controller.state.phase).toBe("canceling");
  jest.advanceTimersByTime(1);
  await seek;
  expect(controller.state.phase).toBe("idle");
  const second = controller.seek("10+0", false);
  await flush();
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/stream/event")).toHaveLength(2);
  controller.cancelSeek();
  await flush();
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS);
  await second;
});

test("a gameStart during cancellation wins the race and opens exactly one game stream", async () => {
  jest.useFakeTimers();
  await controller.start();
  const seek = controller.seek("5+5", false);
  await flush();
  controller.cancelSeek();
  await flush();
  expect(controller.state.phase).toBe("canceling");
  await controller.seek("10+0", true);
  eventHandler({ type: "gameStart", game: { gameId, speed: "rapid", variant: { key: "standard" } } });
  await seek;
  await flush();
  gameHandler(full);
  expect(controller.state.phase).toBe("playing");
  expect(readPilotActivity("member").gameId).toBe(gameId);
  expect(controller.state.queuedSearch).toBeNull();
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/game/stream/" + gameId)).toHaveLength(1);
  expect(lichessRequest.mock.calls.filter(call => call[0].startsWith("/api/account/playing"))).toHaveLength(1);
});

test("a gameStart during the ongoing-game check cannot be overwritten by its stale response", async () => {
  jest.useFakeTimers();
  await controller.start();
  const seek = controller.seek("5+5", false);
  await flush();
  controller.cancelSeek();
  await flush();
  let respond;
  lichessRequest.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS);
  await flush();
  expect(controller.state.phase).toBe("checking");
  eventHandler({ type: "gameStart", game: { gameId, speed: "rapid", variant: { key: "standard" } } });
  await flush();
  gameHandler(full);
  respond({ json: async () => ({ nowPlaying: [] }) });
  await seek;
  expect(controller.state.phase).toBe("playing");
  expect(readPilotActivity("member").gameId).toBe(gameId);
});

test("a 429 waits for the full cooldown, reconciles and automatically retries once", async () => {
  jest.useFakeTimers();
  await controller.start();
  lichessRequest.mockImplementationOnce(async path => ({ path }))
    .mockRejectedValueOnce(Object.assign(new Error("Previous request active"), { status: 429 }));
  const seek = controller.seek("5+5", false);
  await flush();
  expect(controller.state.coolingDown).toBe(true);
  expect(controller.state.queuedSearch).toEqual({ label: "5+5", rated: false });
  expect(lichessRequest.mock.calls.map(call => call[0])).toEqual([
    "/api/account/playing?nb=50", "/api/stream/event", "/api/board/seek"
  ]);
  jest.advanceTimersByTime(59999);
  await flush();
  expect(lichessRequest).toHaveBeenCalledTimes(3);
  // The single automatic retry is also rate limited, so do not retry it again.
  lichessRequest.mockImplementationOnce(async path => ({ path, json: async () => ({ nowPlaying: [] }) }))
    .mockRejectedValueOnce(Object.assign(new Error("Rate limited"), { status: 429 }));
  jest.advanceTimersByTime(1);
  await seek;
  await flush();
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(2);
  expect(controller.state.coolingDown).toBe(true);
  expect(controller.state.queuedSearch).toBeNull();
  jest.advanceTimersByTime(60000);
  await flush();
  expect(controller.state.phase).toBe("idle");
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(2);
});

test("cancel before event headers arrive never sends a seek", async () => {
  jest.useFakeTimers();
  await controller.start();
  lichessRequest.mockImplementationOnce((_, { signal }) => waitAbort(signal).then(() => { throw new Error("Aborted"); }));
  const seek = controller.seek("5+5", false);
  await flush();
  controller.cancelSeek();
  await flush();
  jest.advanceTimersByTime(350);
  await seek;
  expect(controller.state.phase).toBe("idle");
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(0);
});

test("refresh restores the remembered game and cannot submit a move before gameFull", async () => {
  sessionStorage.setItem("chessdrills.lichessPilot.active.v1", JSON.stringify({ uid: session.uid, gameId }));
  await controller.start();
  await tick();
  expect(controller.state.phase).toBe("opening");
  expect(controller.canMove()).toBe(false);
  gameHandler({ ...full, state: { ...state, moves: "e2e4 e7e5" } });
  expect(controller.state.position.ply).toBe(2);
  expect(controller.canMove()).toBe(true);
});

test("when a move fails the board locks and reconnect resynchronizes without resending the move", async () => {
  sessionStorage.setItem("chessdrills.lichessPilot.active.v1", JSON.stringify({ uid: session.uid, gameId }));
  await controller.start(); await tick(); gameHandler(full);
  lichessRequest.mockRejectedValueOnce(new Error("Network error"));
  await controller.move("e2e4");
  expect(controller.state.phase).toBe("recover");
  expect(controller.canMove()).toBe(false);
  void controller.reconnect(); await tick();
  gameHandler({ ...full, state: { ...state, moves: "e2e4" } });
  expect(controller.state.position.ply).toBe(1);
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/"))).toHaveLength(1);
});

test("a closed game stream automatically reconnects to the same game without unlocking the old board", async () => {
  jest.useFakeTimers();
  let closeStream;
  readNdjson.mockImplementationOnce((_, receive) => {
    gameHandler = receive;
    return new Promise(resolve => { closeStream = resolve; });
  });
  const opening = controller.openGame(gameId);
  await flush();
  gameHandler({ ...full, state: { ...state, moves: "e2e4 e7e5" } });
  expect(controller.canMove()).toBe(true);
  closeStream();
  await opening;
  expect(controller.state.phase).toBe("recover");
  expect(controller.state.reconnecting).toBe(true);
  expect(controller.canMove()).toBe(false);
  expect(controller.state.position.ply).toBe(2);
  jest.advanceTimersByTime(LIVE_RECONNECT_DELAYS_MS[0]);
  await flush();
  expect(controller.state.phase).toBe("opening");
  expect(controller.canMove()).toBe(false);
  gameHandler({ ...full, state: { ...state, moves: "e2e4 e7e5 g1f3" } });
  expect(controller.state.phase).toBe("playing");
  expect(controller.state.position.ply).toBe(3);
  expect(lichessRequest.mock.calls.map(call => call[0])).toEqual([
    "/api/board/game/stream/" + gameId, "/api/board/game/stream/" + gameId
  ]);
});

test("uncertain move recovery only fetches the game and never resubmits the move", async () => {
  jest.useFakeTimers();
  void controller.openGame(gameId);
  await flush();
  gameHandler(full);
  lichessRequest.mockRejectedValueOnce(new Error("Network error"));
  await controller.move("e2e4");
  expect(controller.state.phase).toBe("recover");
  expect(controller.state.optimistic).toBeNull();
  expect(controller.canMove()).toBe(false);
  jest.advanceTimersByTime(LIVE_RECONNECT_DELAYS_MS[0]);
  await flush();
  expect(controller.canMove()).toBe(false);
  gameHandler({ ...full, state: { ...state, moves: "e2e4" } });
  expect(controller.state.position.ply).toBe(1);
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/"))).toHaveLength(1);
});

test("live reconnects are bounded and a missing initial gameFull cannot unlock a cached state", async () => {
  jest.useFakeTimers();
  void controller.openGame(gameId);
  await flush();
  gameHandler(full);
  lichessRequest.mockRejectedValueOnce(new Error("Network error"));
  await controller.move("e2e4");
  readNdjson.mockImplementationOnce(async (_, receive) => receive({ ...state, moves: "e2e4" }));
  jest.advanceTimersByTime(LIVE_RECONNECT_DELAYS_MS[0]);
  await flush();
  expect(controller.state.phase).toBe("recover");
  expect(controller.state.position.ply).toBe(0);
  expect(controller.canMove()).toBe(false);
  lichessRequest.mockRejectedValue(Object.assign(new Error("Service unavailable"), { status: 503 }));
  for (const delay of LIVE_RECONNECT_DELAYS_MS.slice(1)) {
    jest.advanceTimersByTime(delay);
    await flush();
  }
  expect(controller.state.phase).toBe("recover");
  expect(controller.state.reconnecting).toBe(false);
  const calls = lichessRequest.mock.calls.length;
  jest.advanceTimersByTime(120000);
  await flush();
  expect(lichessRequest.mock.calls).toHaveLength(calls);
});

test("the live stream handshake times out and manual reconnect cancels the scheduled retry", async () => {
  jest.useFakeTimers();
  void controller.openGame(gameId);
  await flush();
  expect(controller.state.phase).toBe("opening");
  jest.advanceTimersByTime(LIVE_CONNECT_TIMEOUT_MS);
  await flush();
  expect(controller.state.phase).toBe("recover");
  expect(controller.state.reconnecting).toBe(true);
  void controller.reconnect();
  await flush();
  gameHandler(full);
  jest.advanceTimersByTime(LIVE_RECONNECT_DELAYS_MS[0]);
  await flush();
  expect(controller.state.phase).toBe("playing");
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/stream/"))).toHaveLength(2);
});

test("live recovery honors rate limits and stops retrying on authorization errors or controller teardown", async () => {
  jest.useFakeTimers();
  lichessRequest.mockRejectedValueOnce(Object.assign(new Error("Rate limit"), { status: 429 }));
  await controller.openGame(gameId);
  expect(controller.state.reconnecting).toBe(true);
  jest.advanceTimersByTime(59999);
  await flush();
  expect(lichessRequest.mock.calls).toHaveLength(1);
  lichessRequest.mockRejectedValueOnce(Object.assign(new Error("Unauthorized"), { status: 401 }));
  jest.advanceTimersByTime(1);
  await flush();
  expect(controller.state.needsAuthorization).toBe(true);
  expect(controller.state.reconnecting).toBe(false);
  jest.advanceTimersByTime(120000);
  await flush();
  expect(lichessRequest.mock.calls).toHaveLength(2);
  lichessRequest.mockRejectedValueOnce(new Error("Network error"));
  await controller.reconnect();
  expect(controller.state.reconnecting).toBe(true);
  controller.stop();
  jest.advanceTimersByTime(120000);
  await flush();
  expect(lichessRequest.mock.calls).toHaveLength(3);
});

test("premove is displayed locally, waits for opponent, revalidates and sends once", async () => {
  sessionStorage.setItem("chessdrills.lichessPilot.active.v1", JSON.stringify({ uid: session.uid, gameId }));
  await controller.start(); await tick(); gameHandler(full);
  await controller.move("e2e4");
  expect(controller.queuePremove("g1f3")).toBe(true);
  expect(controller.state.premove).toBe("g1f3");
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/"))).toHaveLength(1);
  gameHandler({ ...state, moves: "e2e4" });
  expect(controller.state.optimistic).toBeNull();
  gameHandler({ ...state, moves: "e2e4 e7e5" });
  await tick();
  expect(controller.state.premove).toBeNull();
  expect(controller.state.optimistic.chess.get("f3").type).toBe("n");
  gameHandler({ ...state, moves: "e2e4 e7e5" });
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/")).map(call => call[0])).toEqual([
    "/api/board/game/abcd1234/move/e2e4", "/api/board/game/abcd1234/move/g1f3"
  ]);
  gameHandler({ ...state, moves: "e2e4 e7e5 g1f3", status: "resign", winner: "white" });
  expect(controller.state.optimistic).toBeNull();
  expect(controller.state.premove).toBeNull();
  expect(controller.state.phase).toBe("finished");
});

test("premove that cannot be played after an opponent move is discarded", async () => {
  sessionStorage.setItem("chessdrills.lichessPilot.active.v1", JSON.stringify({ uid: session.uid, gameId }));
  await controller.start(); await tick();
  gameHandler({ ...full, state: { ...state, moves: "e2e4 d7d5 e4e5" } });
  expect(controller.queuePremove("e5e6")).toBe(true);
  gameHandler({ ...state, moves: "e2e4 d7d5 e4e5 e7e6" });
  expect(controller.state.premove).toBeNull();
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/"))).toHaveLength(0);
});

test("a rejected optimistic move rolls back and clears a queued premove", async () => {
  sessionStorage.setItem("chessdrills.lichessPilot.active.v1", JSON.stringify({ uid: session.uid, gameId }));
  await controller.start(); await tick(); gameHandler(full);
  let reject;
  lichessRequest.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const moving = controller.move("e2e4");
  expect(controller.state.optimistic.chess.get("e4").type).toBe("p");
  expect(controller.queuePremove("g1f3")).toBe(true);
  reject(new Error("Rejected"));
  await moving;
  expect(controller.state.phase).toBe("recover");
  expect(controller.state.optimistic).toBeNull();
  expect(controller.state.premove).toBeNull();
  expect(controller.state.position.chess.get("e2").type).toBe("p");
});

test.each([["e5d4", true], ["b8c6", false]])("queued recapture sends only if the opponent captured the friendly piece (%s)", async (reply, shouldSend) => {
  sessionStorage.setItem("chessdrills.lichessPilot.active.v1", JSON.stringify({ uid: session.uid, gameId }));
  await controller.start(); await tick();
  const moves = "d2d4 e7e5 e2e3";
  gameHandler({ ...full, state: { ...state, moves } });
  expect(controller.queuePremove("e3d4")).toBe(true);
  expect(controller.state.position.chess.get("d4").color).toBe("w");
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/"))).toHaveLength(0);
  gameHandler({ ...state, moves: moves + " " + reply });
  await tick();
  expect(controller.state.premove).toBeNull();
  expect(lichessRequest.mock.calls.filter(call => call[0].includes("/move/")).map(call => call[0]))
    .toEqual(shouldSend ? ["/api/board/game/abcd1234/move/e3d4"] : []);
});

test("canceling a queued replacement removes it without restarting the release grace", async () => {
  jest.useFakeTimers();
  await controller.start();
  const seek = controller.seek("5+5", false);
  await flush();
  controller.cancelSeek();
  await flush();
  jest.advanceTimersByTime(2000);
  await controller.seek("10+0", true);
  controller.cancelSeek();
  expect(controller.state.queuedSearch).toBeNull();
  await controller.seek("15+0", false);
  controller.cancelSeek();
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS - 2000);
  await seek;
  expect(controller.state.phase).toBe("idle");
  expect(controller.state.cancelingSeek).toBe(false);
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
});

test("a rate limited reconciliation waits without sending a replacement that was canceled", async () => {
  jest.useFakeTimers();
  await controller.start();
  const seek = controller.seek("5+5", false);
  await flush();
  controller.cancelSeek();
  await flush();
  await controller.seek("10+0", true);
  lichessRequest.mockRejectedValueOnce(Object.assign(new Error("Rate limited"), { status: 429 }));
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS);
  await flush();
  expect(controller.state.coolingDown).toBe(true);
  expect(controller.state.queuedSearch).toEqual({ label: "10+0", rated: true });
  controller.cancelSeek();
  expect(controller.state.queuedSearch).toBeNull();
  jest.advanceTimersByTime(60000);
  await seek;
  expect(controller.state.phase).toBe("idle");
  expect(controller.state.cancelingSeek).toBe(false);
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
});

test("the stored provider cooldown is honored even when longer than a minute", async () => {
  jest.useFakeTimers();
  let now = Date.now();
  const clock = jest.spyOn(Date, "now").mockImplementation(() => now);
  try {
    await controller.start();
    lichessRequest.mockImplementationOnce(async path => ({ path }))
      .mockImplementationOnce(async () => {
        sessionStorage.setItem("chessdrills.lichessPilot.cooldown.v1", JSON.stringify(now + 75000));
        throw Object.assign(new Error("Rate limited"), { status: 429 });
      });
    const seek = controller.seek("5+5", false);
    await flush();
    now += 74999;
    jest.advanceTimersByTime(74999);
    await flush();
    expect(lichessRequest).toHaveBeenCalledTimes(3);
    now += 1;
    jest.advanceTimersByTime(1);
    await seek;
    await flush();
    expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(2);
  } finally { clock.mockRestore(); }
});

test("a queued replacement cannot start after the controller stops", async () => {
  jest.useFakeTimers();
  await controller.start();
  const seek = controller.seek("5+5", false);
  await flush();
  controller.cancelSeek();
  await flush();
  await controller.seek("10+0", true);
  controller.stop();
  jest.advanceTimersByTime(SEEK_RELEASE_GRACE_MS);
  await seek;
  expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
});

test("a late game during the 429 cooldown is recovered instead of retrying matchmaking", async () => {
  jest.useFakeTimers();
  let now = Date.now();
  const clock = jest.spyOn(Date, "now").mockImplementation(() => now);
  try {
    await controller.start();
    lichessRequest.mockImplementationOnce(async path => ({ path }))
      .mockImplementationOnce(async () => {
        sessionStorage.setItem("chessdrills.lichessPilot.cooldown.v1", JSON.stringify(now + 60000));
        throw Object.assign(new Error("Rate limited"), { status: 429 });
      });
    const seek = controller.seek("5+5", false);
    await flush();
    eventHandler({ type: "gameStart", game: { gameId, speed: "rapid", variant: { key: "standard" } } });
    await seek;
    expect(controller.state.phase).toBe("opening");
    expect(readPilotActivity("member").gameId).toBe(gameId);
    expect(controller.state.queuedSearch).toBeNull();
    now += 59999;
    jest.advanceTimersByTime(59999);
    await flush();
    expect(lichessRequest).toHaveBeenCalledTimes(3);
    now += 1;
    jest.advanceTimersByTime(1);
    await flush();
    gameHandler(full);
    expect(controller.state.phase).toBe("playing");
    expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
    expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/game/stream/" + gameId)).toHaveLength(1);
  } finally { clock.mockRestore(); }
});

test("stopping the controller cancels a scheduled rate limit retry", async () => {
  jest.useFakeTimers();
  await controller.start();
  lichessRequest.mockImplementationOnce(async path => ({ path }))
    .mockRejectedValueOnce(Object.assign(new Error("Rate limited"), { status: 429 }));
  const seek = controller.seek("5+5", false);
  await flush();
  expect(controller.state.coolingDown).toBe(true);
  controller.stop();
  jest.advanceTimersByTime(60000);
  await seek;
  expect(lichessRequest).toHaveBeenCalledTimes(3);
});

test("player chat uses the game stream and a separate command without changing game position", async () => {
  void controller.openGame(gameId);
  await tick();
  gameHandler(full);
  gameHandler({ type: "chatLine", room: "spectator", username: "Other", text: "hidden" });
  gameHandler({ type: "chatLine", room: "player", username: "Other", text: "Good luck" });
  gameHandler({ type: "chatLine", room: "player", username: "Other", text: "Good luck" });
  expect(controller.state.chat.map(line => line.text)).toEqual(["Good luck", "Good luck"]);
  const sent = await controller.sendChat("  hello  ");
  expect(sent).toBe(true);
  const [path, options] = lichessRequest.mock.calls.find(call => call[0].endsWith("/chat"));
  expect(path).toBe("/api/board/game/" + gameId + "/chat");
  expect(options.body.get("room")).toBe("player");
  expect(options.body.get("text")).toBe("hello");
  expect(controller.state.position.ply).toBe(0);
  expect(controller.canMove()).toBe(true);
  expect(await controller.sendChat("again")).toBe(false);
  expect(lichessRequest.mock.calls.filter(call => call[0].endsWith("/chat"))).toHaveLength(1);
});

test("failed chat does not stop gameplay", async () => {
  void controller.openGame(gameId);
  await tick();
  gameHandler(full);
  lichessRequest.mockRejectedValueOnce(new Error("Chat unavailable"));
  expect(await controller.sendChat("hello")).toBe(false);
  expect(controller.state.phase).toBe("playing");
  expect(controller.state.chatError).toMatch(/could not be sent/);
  expect(controller.canMove()).toBe(true);
});

import { auth } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { submitVisionProgression, submitPracticeProgression, startRushProgression, finishRushProgression } from "./progressionClient";

jest.mock("../firebase", () => ({ auth: { currentUser: { uid: "player" } }, functions: {} }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
test("disabled or signed-out users never send position claims, enabled users send only solutions", async () => {
  const status = jest.fn().mockResolvedValue({ data: { enabled: false } });
  const claim = jest.fn().mockResolvedValue({ data: {} });
  httpsCallable.mockImplementation((_, name) => name === "progressionStatus" ? status : claim);
  await submitVisionProgression(undefined, "a", "hanging", ["a1"]);
  expect(httpsCallable).not.toHaveBeenCalled();
  await submitVisionProgression("player", "a", "hanging", ["a1"]);
  await submitVisionProgression("player", "b", "hanging", ["a2"]);
  expect(status).toHaveBeenCalledTimes(1);
  expect(claim).not.toHaveBeenCalled();
  auth.currentUser = { uid: "other" };
  status.mockResolvedValue({ data: { enabled: true, timeZone: "America/New_York", serverNowMs: 1798100000000 } });
  await submitVisionProgression("other", "a", "hanging", ["a1"]);
  expect(claim).toHaveBeenCalledWith({ id: "a", mode: "hanging", squares: ["a1"] });
});

test("enabled practice sends the actual transcript, never a locally calculated reward", async () => {
  auth.currentUser = { uid: "third" };
  const status = jest.fn().mockResolvedValue({ data: { enabled: true, timeZone: "America/New_York", serverNowMs: 1798100000000 } });
  const claim = jest.fn().mockResolvedValue({ data: {} });
  httpsCallable.mockImplementation((_, name) => name === "progressionStatus" ? status : claim);
  const data = { category: "opening", opening: "london", id: "line", moves: ["d2d4", "d7d5"] };
  await submitPracticeProgression("third", data);
  expect(httpsCallable).toHaveBeenCalledWith({}, "progressionPractice");
  expect(claim).toHaveBeenCalledWith(data);
  await submitPracticeProgression("other", data);
  expect(claim).toHaveBeenCalledTimes(1);
});


test("rush ties a verified solve and finish to the server session, never a client duration", async () => {
  auth.currentUser = { uid: "rushPlayer" };
  const id = "a".repeat(32);
  const status = jest.fn().mockResolvedValue({ data: { enabled: true } });
  const clock = jest.fn().mockResolvedValue({ data: { enabled: true, timeZone: "UTC", serverNowMs: 1798100000000 } });
  const rush = jest.fn().mockResolvedValueOnce({ data: { sessionId: id } }).mockResolvedValueOnce({ data: { awarded: true } });
  const claim = jest.fn().mockResolvedValue({ data: {} });
  httpsCallable.mockImplementation((_, name) => ({ progressionStatus: status, progressionClock: clock, progressionRush: rush, progressionVision: claim }[name]));
  const session = startRushProgression("rushPlayer");
  await submitVisionProgression("rushPlayer", "board", "hanging", ["a1"], undefined, session);
  await finishRushProgression("rushPlayer", session);
  expect(clock).toHaveBeenCalledWith({ timeZone: expect.any(String) });
  expect(rush).toHaveBeenNthCalledWith(1, { action: "start" });
  expect(claim).toHaveBeenCalledWith({ id: "board", mode: "hanging", squares: ["a1"], rushId: id });
  expect(rush).toHaveBeenNthCalledWith(2, { action: "finish", sessionId: id });
});

test("active clocks resync on focus, disabled clocks stay quiet, and account changes discard old responses", async () => {
  const { installProgressionClock, loadProgressionClock } = require("./progressionClient");
  const { trainingDate } = require("./trainingClock");
  const clockNow = jest.spyOn(Date, "now").mockReturnValue(100000);
  auth.currentUser = { uid: "focus-user" };
  const status = jest.fn().mockResolvedValue({ data: { enabled: true, timeZone: "UTC", serverNowMs: Date.UTC(2026, 11, 24, 23, 59) } });
  httpsCallable.mockImplementation(() => status);
  const uninstall = installProgressionClock("focus-user");
  try {
    await loadProgressionClock("focus-user");
    expect(trainingDate("focus-user")).toBe("2026-12-24");
    window.dispatchEvent(new Event("focus"));
    await loadProgressionClock("focus-user");
    expect(status).toHaveBeenCalledTimes(1);
    clockNow.mockReturnValue(200000);
    status.mockResolvedValue({ data: { enabled: true, timeZone: "UTC", serverNowMs: Date.UTC(2026, 11, 25, 1) } });
    window.dispatchEvent(new Event("focus"));
    await loadProgressionClock("focus-user");
    expect(trainingDate("focus-user")).toBe("2026-12-25");
    expect(status).toHaveBeenCalledTimes(2);
  } finally { uninstall(); clockNow.mockRestore(); }

  auth.currentUser = { uid: "disabled-focus" };
  status.mockResolvedValue({ data: { enabled: false } });
  const disabledOff = installProgressionClock("disabled-focus");
  await loadProgressionClock("disabled-focus");
  const calls = status.mock.calls.length;
  window.dispatchEvent(new Event("online"));
  await loadProgressionClock("disabled-focus");
  expect(status).toHaveBeenCalledTimes(calls);
  disabledOff();

  auth.currentUser = { uid: "stale" };
  let resolveOld;
  status.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  const staleOff = installProgressionClock("stale");
  const old = loadProgressionClock("stale");
  await Promise.resolve();
  staleOff();
  auth.currentUser = { uid: "fresh" };
  status.mockResolvedValue({ data: { enabled: true, timeZone: "UTC", serverNowMs: Date.UTC(2026, 11, 26) } });
  await loadProgressionClock("fresh");
  resolveOld({ data: { enabled: true, timeZone: "UTC", serverNowMs: Date.UTC(2000, 0, 1) } });
  expect(await old).toBe(false);
  expect(trainingDate("fresh")).toBe("2026-12-26");
});

test("initializing the account clock preserves the server XP snapshot for display", async () => {
  const { loadProgressionClock } = require("./progressionClient");
  const { readProgressionDisplay } = require("./progressionPresentation");
  auth.currentUser = { uid: "new-clock-display" };
  const status = jest.fn().mockResolvedValue({ data: { enabled: true, level: 1, xp: 0, levelXp: 0, levelTargetXp: 75 } });
  const clock = jest.fn().mockResolvedValue({ data: { enabled: true, timeZone: "UTC", serverNowMs: 1798100000000 } });
  httpsCallable.mockImplementation((_, name) => ({ progressionStatus: status, progressionClock: clock }[name]));
  expect(await loadProgressionClock("new-clock-display")).toBe(true);
  expect(readProgressionDisplay("new-clock-display")).toEqual({ level: 1, xp: 0, levelXp: 0, levelTargetXp: 75 });
});

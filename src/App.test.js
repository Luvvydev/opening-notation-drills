import React from "react";
import { render, cleanup } from "@testing-library/react";
import App from "./App";
jest.mock("./firebase", () => ({ db: {}, functions: {}, auth: {} }));
jest.mock("./auth/AuthProvider", () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => ({ user: null, authLoading: false, userDocLoading: false })
}));
jest.mock("./utils/cloudSync", () => ({ installCloudSync: () => () => {} }));
jest.mock("./utils/trackEvent", () => ({
  trackDiscoveryEntry: jest.fn(), trackFirstVisit: jest.fn(), trackDay2Return: jest.fn(), trackMembershipMilestones: jest.fn(), trackEvent: jest.fn()
}));
jest.mock("./training/progressionClient", () => ({ installProgressionClock: () => () => {}, installProgressionDisplay: () => () => {} }));
jest.mock("./training/recommendationSync", () => ({ installRecommendationDiscoverySync: () => () => {} }));
jest.mock("./review/weaknessCloudSync", () => ({ installWeaknessCloudSync: () => () => {} }));
jest.mock("./components/Practice", () => () => null);
jest.mock("./components/StreakModal", () => () => null);
jest.mock("./components/TopNav", () => () => null);
jest.mock("./components/LandingPage", () => () => <h1>Opening landing</h1>);
jest.mock("./components/TrainingPage", () => () => {
  if (global.window.__testTrainingFailure) throw global.window.__testTrainingFailure;
  return <h1>Daily training page</h1>;
});
jest.mock("./components/GameReview", () => () => <h1>Free review workspace</h1>);
jest.mock("./components/LichessPilot", () => () => <h1>Online game workspace</h1>);
beforeEach(() => { window.matchMedia = () => ({ matches: false, addListener: jest.fn(), removeListener: jest.fn() }); });
afterEach(cleanup);
test.each([["/my-games", "Free review workspace"], ["/review", "Free review workspace"], ["/training", "Daily training page"]])("anonymous route %s stays available", async (path, heading) => {
  window.history.replaceState({}, "", path);
  const screen = render(<App />);
  expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
  expect(window.location.pathname).toBe(path);
});

test.each([["abcd1234", false], [null, false], [null, true]])("production online route guard: game %s, canceled monitor %s", async (gameId, permitted) => {
  const env = process.env.NODE_ENV;
  const flag = process.env.REACT_APP_LICHESS_PILOT;
  const location = Object.getOwnPropertyDescriptor(window, "location");
  const auth = require("./auth/AuthProvider");
  const useAuth = jest.spyOn(auth, "useAuth").mockReturnValue({ user: { uid: "pilot-member" }, authLoading: false, userDocLoading: false });
  const unregister = permitted ? require("./online/lichessPilot").registerPilotCancellationMonitor("pilot-member", () => true) : () => {};
  try {
    process.env.NODE_ENV = "production";
    delete process.env.REACT_APP_LICHESS_PILOT;
    window.history.replaceState({}, "", "/my-games");
    // Keep the actual browser history and pathname, but simulate the deployed origin.
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: {
      get pathname() { return original.pathname; },
      get search() { return original.search; },
      get hash() { return original.hash; },
      get href() { return original.href; },
      origin: "https://chessdrills.net", hostname: "chessdrills.net"
    } });
    sessionStorage.setItem("chessdrills.lichessPilot.active.v1", JSON.stringify({ uid: "pilot-member", gameId }));
    const screen = render(<App />);
    if (permitted) {
      expect(await screen.findByRole("heading", { name: "Free review workspace" })).toBeTruthy();
      expect(window.location.pathname).toBe("/my-games");
      expect(screen.queryByRole("heading", { name: "Online game workspace" })).toBeNull();
    } else {
      expect(await screen.findByRole("heading", { name: "Online game workspace" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Free review workspace" })).toBeNull();
    }
  } finally {
    unregister();
    cleanup();
    sessionStorage.clear();
    useAuth.mockRestore();
    Object.defineProperty(window, "location", location);
    process.env.NODE_ENV = env;
    if (flag === undefined) delete process.env.REACT_APP_LICHESS_PILOT;
    else process.env.REACT_APP_LICHESS_PILOT = flag;
  }
});

test.each([true, false])("fatal daily training crash requests automatic recovery (%s)", async (autoRetry) => {
  const error = new TypeError("Training board is not available");
  const previousRecovery = window.chessdrillsRecoverStartup;
  const report = jest.spyOn(console, "error").mockImplementation(() => {});
  window.__testTrainingFailure = error;
  window.chessdrillsRecoverStartup = jest.fn(() => autoRetry);
  const path = "/training?mode=vision&start=1";
  window.history.replaceState({}, "", path);
  try {
    const screen = render(<App />);
    expect(await screen.findByText(autoRetry ? "Reopening ChessDrills…" : "ChessDrills could not finish loading. Please try again.")).toBeTruthy();
    expect(window.chessdrillsRecoverStartup).toHaveBeenCalledWith(error, true);
    expect(window.location.pathname + window.location.search).toBe(path);
    if (autoRetry) expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    else expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  } finally {
    cleanup();
    delete window.__testTrainingFailure;
    if (previousRecovery === undefined) delete window.chessdrillsRecoverStartup;
    else window.chessdrillsRecoverStartup = previousRecovery;
    report.mockRestore();
  }
});

test("local signup preview bypasses the normal app Analytics installer", async () => {
  const analytics = require("./utils/trackEvent");
  analytics.trackDiscoveryEntry.mockClear();
  analytics.trackFirstVisit.mockClear();
  window.history.replaceState({}, "", "/admin/preview/signup-survey/");
  const screen = render(<App />);
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Where did you hear about ChessDrills?" })).toBeTruthy();
  expect(analytics.trackDiscoveryEntry).not.toHaveBeenCalled();
  expect(analytics.trackFirstVisit).not.toHaveBeenCalled();
});

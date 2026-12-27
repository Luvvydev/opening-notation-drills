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
jest.mock("./components/TrainingPage", () => () => <h1>Daily training page</h1>);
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

import React from "react";
import { act, cleanup, fireEvent, render, waitForElement } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { onSnapshot, runTransaction } from "firebase/firestore";
import { useAuth } from "../auth/AuthProvider";
import { clearProgressionDisplay, publishProgressionDisplay } from "../training/progressionPresentation";
import { readWeaknessAccounts, readWeaknessTrend } from "../review/weaknessInsights";
import Profile from "./Profile";

jest.mock("../auth/AuthProvider", () => ({ useAuth: jest.fn() }));
jest.mock("../firebase", () => ({ auth: {}, db: {}, functions: {}, serverTimestamp: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  doc: jest.fn((db, ...path) => path.join("/")),
  onSnapshot: jest.fn(),
  runTransaction: jest.fn(),
  getDoc: jest.fn(),
  setDoc: jest.fn()
}));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("./TopNav", () => () => null);
jest.mock("chessboardjsx", () => () => <div data-testid="board-preview" />);
jest.mock("../training/workspace", () => ({ loadMasteryProgress: jest.fn(async () => ({ mastered: 0 })) }));
jest.mock("../review/weaknessInsights", () => ({
  readWeaknessAccounts: jest.fn(),
  readWeaknessTrend: jest.fn()
}));

const uid = "profile-layout-player";
const user = { uid, email: "private@example.test" };
const userDoc = { username: "testplayer", displayName: "Test Player", trainingAccounts: { chesscom: "testplayer" }, activityDays: {} };
const snapshot = data => ({ exists: () => true, data: () => data });
const progression = { enabled: true, level: 4, xp: 310, levelXp: 10, levelTargetXp: 150 };

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  useAuth.mockReturnValue({ user, userDoc, membershipActive: true, membershipTier: "lifetime", hasPaidMembership: true, userDocLoading: false });
  runTransaction.mockResolvedValue(undefined);
  onSnapshot.mockImplementation((path, next) => {
    if (path === "users/" + uid) next(snapshot(userDoc));
    return () => {};
  });
  readWeaknessAccounts.mockReturnValue([]);
  readWeaknessTrend.mockReturnValue(null);
  clearProgressionDisplay(uid);
  publishProgressionDisplay(uid, progression);
});
afterEach(() => { act(() => cleanup()); });

function show(path = "/profile") {
  return render(<MemoryRouter initialEntries={[path]}><Profile /></MemoryRouter>);
}

test("private dashboard prioritizes identity, experience, achievements, objectives and activity", async () => {
  const view = show();
  await waitForElement(() => view.getByRole("heading", { name: "Test Player" }));
  expect(view.getByRole("region", { name: "Account overview" })).toBeTruthy();
  expect(view.getByText("Level 4")).toBeTruthy();
  expect(view.getByText("310")).toBeTruthy();
  expect(view.getByRole("progressbar", { name: "Experience toward next level" }).getAttribute("aria-valuenow")).toBe("10");
  expect(view.getByText("Daily objectives")).toBeTruthy();
  expect(view.getByRole("img", { name: "Activity heatmap" })).toBeTruthy();
  expect(view.container.querySelectorAll(".activity-grid .is-today")).toHaveLength(1);
  expect(view.queryByText("Current streak")).toBeNull();
  expect(view.queryByText("Lines learned")).toBeNull();
  expect(view.queryByText("Openings cleared")).toBeNull();
  expect(view.queryByText("Prestige")).toBeNull();
  expect(view.getByRole("link", { name: /View public profile/ }).getAttribute("href")).toMatch(/testplayer/);
  fireEvent.click(view.getByRole("button", { name: /Achievements/ }));
  expect(view.getByRole("dialog")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Close achievements" }));
});

test("profile settings stay accessible without exposing account details in the identity panel", async () => {
  const view = show();
  await waitForElement(() => view.getByRole("heading", { name: "Test Player" }));
  const accountDetails = document.getElementById("account-details");
  expect(accountDetails.open).toBe(false);
  fireEvent.click(view.getByRole("button", { name: /Account settings/ }));
  expect(accountDetails.open).toBe(true);
  expect(document.activeElement).toBe(accountDetails.querySelector("summary"));
  expect(view.getByText("private@example.test")).toBeTruthy();
  const fields = accountDetails.querySelectorAll(".profile-toprow > div");
  expect(Array.from(fields, field => field.querySelector(".profile-label").textContent)).toEqual(["Username", "Display name", "Email", "Membership Status"]);
  expect(view.getByLabelText(/Reward sounds/)).toBeTruthy();
  expect(document.getElementById("chess-accounts")).toBeTruthy();
  expect(document.getElementById("membership").parentElement).toBe(view.container.querySelector(".profile-dashboard"));
  expect(view.getByLabelText("Board Color")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Hide board preview" }));
  expect(view.queryByTestId("board-preview")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show board preview" }));
  expect(view.getByTestId("board-preview")).toBeTruthy();
});

test("chess account deep link opens the relocated account form", async () => {
  const view = show("/profile#chess-accounts");
  await waitForElement(() => view.getByRole("heading", { name: "Test Player" }));
  expect(document.getElementById("chess-accounts").open).toBe(true);
  expect(view.getByLabelText("My Chess.com username").value).toBe("testplayer");
});

test("recent progress explains the current recommendation rather than an unrelated improvement", async () => {
  const groupKey = "blitz:true";
  readWeaknessAccounts.mockReturnValue([{ key: "account", source: "chesscom", username: "testplayer", games: [{ speed: "blitz", rated: true, playedAt: 1 }] }]);
  readWeaknessTrend.mockReturnValue({
    accountKey: "account", source: "chesscom", username: "testplayer", groupKey,
    groups: [{ key: groupKey, rated: true, speed: "blitz" }],
    gameCount: 59, latestPlayedAt: 1798416000000,
    recommendation: { key: "conversion", title: "Convert winning positions", analyzed: 20, count: 9 },
    comparisons: [
      { key: "fork", label: "missed knight forks", earlier: 2, recent: 0, sampleSize: 10 },
      { key: "conversion", label: "lost winning advantages", earlier: 3, recent: 6, sampleSize: 10 }
    ]
  });
  const view = show();
  await waitForElement(() => view.getByRole("heading", { name: "Test Player" }));
  expect(view.getByRole("heading", { name: "Convert winning positions" })).toBeTruthy();
  expect(view.getByText("6 of 10")).toBeTruthy();
  expect(view.container.querySelector(".profile-recent-summary").textContent).toContain("gave up a winning advantage in 6 of 10 recent reviewed games, compared with 3 of the previous 10");
  expect(view.queryByRole("tooltip")).toBeNull();
  const dataHint = view.getByRole("button", { name: "Recent games data" });
  fireEvent.mouseEnter(dataHint.parentElement);
  expect(view.getByRole("tooltip").textContent).toContain("59 tracked games");
  expect(view.getByRole("tooltip").textContent).toContain("Latest game:");
  fireEvent.mouseLeave(dataHint.parentElement);
  expect(view.queryByRole("tooltip")).toBeNull();
  fireEvent.click(dataHint);
  expect(view.getByRole("tooltip").textContent).toContain("59 tracked games");
  fireEvent.pointerDown(document.body);
  expect(view.queryByRole("tooltip")).toBeNull();
  expect(view.queryByText("See all stats")).toBeNull();
  expect(view.getByRole("link", { name: /^Practice →$/ }).getAttribute("href")).toContain("category=conversion");
});


test("a free player without enabled XP or linked accounts keeps an honest setup and daily progress view", async () => {
  publishProgressionDisplay(uid, { enabled: false });
  useAuth.mockReturnValue({ user, userDoc: { username: "testplayer" }, membershipActive: false, membershipTier: "free", hasPaidMembership: false, userDocLoading: false, trialEligible: true });
  const view = show();
  await waitForElement(() => view.getByRole("heading", { name: "Test Player" }));
  expect(view.queryByRole("region", { name: "Training experience" })).toBeNull();
  expect(view.getByRole("heading", { name: "Find your weaknesses" })).toBeTruthy();
  expect(view.getByRole("link", { name: /Set accounts/ }).getAttribute("href")).toBe("/profile#chess-accounts");
  expect(view.getByRole("progressbar", { name: "Daily objectives" }).getAttribute("aria-valuemax")).toBe("2");
  expect(view.getByRole("button", { name: "Start Free Trial" })).toBeTruthy();
});

test("profile experience updates without reloading the page", async () => {
  const view = show();
  await waitForElement(() => view.getByRole("heading", { name: "Test Player" }));
  act(() => publishProgressionDisplay(uid, { ...progression, xp: 315, levelXp: 15 }));
  expect(view.getByText("315")).toBeTruthy();
  expect(view.getByRole("progressbar", { name: "Experience toward next level" }).getAttribute("aria-valuenow")).toBe("15");
});

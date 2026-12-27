import React from "react";
import { act, fireEvent, render, waitForElement } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { recordDailyObjective, recordDailyVisionPosition } from "../training/dailyObjectives";
import { ymdLocal } from "../utils/streak";
import DailyObjectives from "./DailyObjectives";
import { onSnapshot } from "firebase/firestore";
import { recordRecommendationActivity, readRecommendations } from "../training/recommendations";

jest.mock("../firebase", () => ({ db: {} }));
jest.mock("firebase/firestore", () => ({ doc: jest.fn(), onSnapshot: jest.fn(() => () => {}) }));

jest.mock("../auth/AuthProvider", () => ({ useAuth: jest.fn() }));

beforeEach(() => {
  localStorage.clear();
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: {}, membershipActive: false });
});

const show = (props = {}) => <MemoryRouter><DailyObjectives {...props} /></MemoryRouter>;

test("free daily plan contains only accessible objectives and routes to the next task", () => {
  const view = render(show());
  expect(view.getByRole("link", { name: "Start" }).getAttribute("href")).toBe("/training?mode=vision&daily=1");
  expect(view.queryByText("Pattern Recognition")).toBeNull();
  expect(view.getByRole("heading", { name: "Daily objectives" })).toBeTruthy();
  expect(view.queryByText("Free daily practice. Resets daily.")).toBeNull();
  expect(view.getByText("Up to 80 XP")).toBeTruthy();
  act(() => { recordDailyObjective("player", "vision"); });
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
  expect(view.getByRole("link", { name: "Continue" }).getAttribute("href")).toBe("/openings/library");
  act(() => { recordDailyObjective("player", "opening"); });
  expect(view.getByRole("heading", { name: "Daily objectives complete" })).toBeTruthy();
  expect(view.queryByRole("link", { name: "Continue" })).toBeNull();
  expect(view.queryByText("Resets tomorrow")).toBeNull();
  expect(view.queryByText("+50 XP")).toBeNull();
  act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2]({ metadata: { fromCache: false, hasPendingWrites: false }, data: () => ({ trainingDay: { day: ymdLocal(), dailyAwarded: true } }) }));
  expect(view.getByText("+50 XP")).toBeTruthy();
  expect(view.queryByRole("link", { name: /Board Vision/ })).toBeNull();
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");
  fireEvent.click(view.getByRole("button", { name: "View objectives" }));
  expect(view.getByRole("link", { name: /Board Vision/ }).getAttribute("href")).toBe("/training?mode=vision");
  fireEvent.click(view.getByRole("button", { name: "Hide objectives" }));
  expect(view.queryByRole("link", { name: /Board Vision/ })).toBeNull();
});

test("premium combines local and synced completions with the same homepage resume", () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: { trainingAccounts: { chesscom: "Player" }, dailyTraining: { [ymdLocal()]: { vision: true } } }, membershipActive: true });
  recordDailyObjective("player", "opening");
  const view = render(show({ compact: true }));
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");
  expect(view.getByText("Pattern Recognition")).toBeTruthy();
  expect(view.getByRole("link").getAttribute("href")).toBe("/training");
});

test("guest and account loading views do not show personal objectives", () => {
  useAuth.mockReturnValue({ user: null });
  const view = render(show());
  expect(view.queryByRole("progressbar")).toBeNull();
  useAuth.mockReturnValue({ user: { uid: "player" }, userDocLoading: true });
  view.rerender(show());
  expect(view.queryByRole("progressbar")).toBeNull();
});

test("partial vision progress appears without completing the whole objective", () => {
  const view = render(show());
  expect(view.getByText("0/5 positions")).toBeTruthy();
  act(() => { recordDailyVisionPosition("player", "one"); });
  expect(view.getByText("1/5 positions")).toBeTruthy();
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
});

test("home prompts for account setup without changing daily progress or access", () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: {}, membershipActive: true });
  const view = render(show({ compact: true }));
  expect(view.getByRole("link", { name: /Daily objectives/ }).getAttribute("href")).toBe("/training");
  const setup = view.getByRole("link", { name: "Set chess accounts to personalize training" });
  expect(setup.getAttribute("href")).toBe("/profile#chess-accounts");
  expect(setup.closest(".daily-objectives-resume-copy")).toBeTruthy();
  expect(view.getByText("Board Vision")).toBeTruthy();
  expect(view.getAllByRole("link")).toHaveLength(2);
  expect(view.getByRole("progressbar").getAttribute("aria-valuemax")).toBe("3");
  act(() => { recordDailyObjective("player", "vision"); });
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
  expect(view.getByRole("link", { name: /Daily objectives: Openings/ }).getAttribute("href")).toBe("/training");
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: { trainingAccounts: { lichess: "Player" } }, membershipActive: true });
  view.rerender(show({ compact: true }));
  expect(view.queryByRole("link", { name: "Set chess accounts to personalize training" })).toBeNull();
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: { trainingAccounts: { lichess: "" } }, membershipActive: true });
  view.rerender(show({ compact: true }));
  expect(view.getByRole("link", { name: "Set chess accounts to personalize training" })).toBeTruthy();
});

test("free homepage keeps its ordinary daily training entry", () => {
  const view = render(show({ compact: true }));
  expect(view.queryByRole("link", { name: "Set chess accounts to personalize training" })).toBeNull();
  expect(view.getByRole("link", { name: /Daily objectives/ }).getAttribute("href")).toBe("/training");
  expect(view.getByRole("progressbar").getAttribute("aria-valuemax")).toBe("2");
});

test("account setup remains available after all daily objectives are completed", () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: {}, membershipActive: true });
  ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("player", key));
  const view = render(show({ compact: true }));
  expect(view.getByText("Daily objectives complete")).toBeTruthy();
  expect(view.getByRole("link", { name: /All objectives completed/ }).getAttribute("href")).toBe("/training");
  expect(view.getByRole("link", { name: "Set chess accounts to personalize training" })).toBeTruthy();
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("3");
});


test("premium objectives explain the tactics requirement without marking personalized training complete", () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: {}, membershipActive: true });
  const view = render(show());
  expect(view.queryByText("Includes Premium training. Resets daily.")).toBeNull();
  expect(view.getByText("Up to 105 XP")).toBeTruthy();
  expect(view.getByText("5 puzzles today or 1 saved mistake (first try, no hints)")).toBeTruthy();
  expect(view.getByRole("link", { name: /Pattern Recognition/ }).getAttribute("href")).toBe("/training?mode=patterns");
  act(() => { ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("player", key)); });
  expect(view.getByRole("status").textContent).toContain("Daily objectives complete");
  expect(view.getByText("3/3 complete")).toBeTruthy();
  expect(view.queryByRole("link", { name: /Pattern Recognition/ })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "View objectives" }));
  expect(view.getByRole("link", { name: /Pattern Recognition/ })).toBeTruthy();
  expect(view.queryByText("Personalized training complete")).toBeNull();
});

test("recommendations appear only after all objectives, and not on compact home", () => {
  const view = render(show());
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
  act(() => { ["vision", "opening"].forEach(key => recordDailyObjective("player", key)); });
  const region = view.getByRole("region", { name: "Recommended for you" });
  expect(region.querySelectorAll("a")).toHaveLength(1);
  expect(view.queryByText("Choose one activity")).toBeNull();
  expect(view.getByRole("button", { name: "Skip today" }).closest(".recommendations-header")).toBeTruthy();
  expect(view.queryByRole("link", { name: /60 Second Rush/ })).toBeNull();
  const toggle = view.getByRole("button", { name: "Other options (2)" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(region.querySelectorAll("a")).toHaveLength(3);
  expect(region.querySelectorAll('li[data-access="free"]')).toHaveLength(3);
  expect(view.getByRole("link", { name: /60 Second Rush/ }).getAttribute("href")).toBe("/training?mode=vision&recommend=rush");
  view.rerender(show({ compact: true }));
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
});

test("selection is not completion and one completed option closes the list", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  fireEvent.click(view.getByRole("button", { name: "Other options (2)" }));
  fireEvent.click(view.getByRole("link", { name: /60 Second Rush/ }));
  expect(readRecommendations("player").status).toBe("selected");
  view.unmount();
  const resumed = render(show());
  expect(resumed.getByRole("link", { name: /60 Second Rush.*Continue/ }).closest(".recommendations-featured")).toBeTruthy();
  act(() => { recordRecommendationActivity("player", "rush", { qualified: false }); });
  expect(resumed.queryByText("Recommendation complete")).toBeNull();
  act(() => { recordRecommendationActivity("player", "rush"); });
  expect(resumed.getByText("Recommendation complete")).toBeTruthy();
  expect(resumed.queryByRole("region", { name: "Recommended for you" })).toBeNull();
});

test("dismissal survives a remount for the same account", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  fireEvent.click(view.getByRole("button", { name: "Skip today" }));
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
  view.unmount();
  expect(render(show()).queryByRole("region", { name: "Recommended for you" })).toBeNull();
});


test("recommendation colors distinguish free and Premium activities for members", async () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: { trainingAccounts: { chesscom: "Player" } }, membershipActive: true });
  ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("player", key));
  const view = render(show({ checkDue: () => Promise.resolve(true) }));
  const premium = await waitForElement(() => view.getByRole("link", { name: /Practice a missed tactic/ }));
  expect(premium.closest("li").getAttribute("data-access")).toBe("premium");
  expect(premium.closest(".recommendations-featured")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Other options (2)" }));
  expect(view.getByRole("link", { name: /60 Second Rush/ }).closest("li").getAttribute("data-access")).toBe("free");
});

test("other options can be collapsed without selecting or completing an activity", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  fireEvent.click(view.getByRole("button", { name: "Other options (2)" }));
  expect(view.getByRole("link", { name: /60 Second Rush/ })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Hide other options" }));
  expect(view.queryByRole("link", { name: /60 Second Rush/ })).toBeNull();
  expect(readRecommendations("player").status).toBe("");
});


test("completed free objectives collapse again on remount and remain hidden from guests", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  expect(view.getByText("2/2 complete")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "View objectives" }));
  expect(view.getByRole("link", { name: /Board Vision/ })).toBeTruthy();
  view.unmount();
  const refreshed = render(show());
  expect(refreshed.queryByRole("link", { name: /Board Vision/ })).toBeNull();
  expect(refreshed.getByRole("button", { name: "View objectives" }).getAttribute("aria-expanded")).toBe("false");
  useAuth.mockReturnValue({ user: null, membershipActive: false });
  refreshed.rerender(show());
  expect(refreshed.queryByRole("heading", { name: "Daily objectives complete" })).toBeNull();
  expect(refreshed.queryByRole("region", { name: "Recommended for you" })).toBeNull();
});

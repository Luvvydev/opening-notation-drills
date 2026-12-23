import React from "react";
import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { recordDailyObjective, recordDailyVisionPosition } from "../training/dailyObjectives";
import { ymdLocal } from "../utils/streak";
import DailyObjectives from "./DailyObjectives";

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
  expect(view.getByText("Free daily practice. Resets daily.")).toBeTruthy();
  act(() => { recordDailyObjective("player", "vision"); });
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
  expect(view.getByRole("link", { name: "Continue" }).getAttribute("href")).toBe("/openings/library");
  act(() => { recordDailyObjective("player", "opening"); });
  expect(view.getByText("✓ Complete")).toBeTruthy();
  expect(view.queryByRole("link", { name: "Continue" })).toBeNull();
  expect(view.getByText("Resets tomorrow")).toBeTruthy();
  expect(view.getByRole("link", { name: /Board Vision/ }).getAttribute("href")).toBe("/training?mode=vision");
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
  expect(view.getByText("Includes Premium training. Resets daily.")).toBeTruthy();
  expect(view.getByText("5 puzzles in one session or 1 saved mistake (first try, no hints)")).toBeTruthy();
  expect(view.getByRole("link", { name: /Pattern Recognition/ }).getAttribute("href")).toBe("/training?mode=patterns");
  act(() => { ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("player", key)); });
  expect(view.getByRole("status").textContent).toBe("✓ Complete");
  expect(view.queryByText("Personalized training complete")).toBeNull();
});

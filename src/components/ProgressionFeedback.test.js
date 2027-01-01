import { onSnapshot } from "firebase/firestore";
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import ProgressionFeedback from "./ProgressionFeedback";
import { useAuth } from "../auth/AuthProvider";
import { DAILY_OBJECTIVES_UPDATED } from "../training/dailyObjectives";
import { RECOMMENDATIONS_UPDATED } from "../training/recommendations";
import { trainingDate } from "../training/trainingClock";
import { trackEvent } from "../utils/trackEvent";
import { playProgressionSound } from "../training/progressionSound";
import { publishProgressionDisplay } from "../training/progressionPresentation";
import { SETTINGS_KEY } from "./openingTrainer/otStorage";

jest.mock("../firebase", () => ({ db: {} }));
jest.mock("firebase/firestore", () => ({ doc: jest.fn(), onSnapshot: jest.fn(() => () => {}) }));
jest.mock("../auth/AuthProvider", () => ({ useAuth: jest.fn() }));
jest.mock("../utils/trackEvent", () => ({ trackEvent: jest.fn() }));
jest.mock("../training/progressionSound", () => ({ playProgressionSound: jest.fn() }));
beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  window.matchMedia = () => ({ matches: false });
  jest.useFakeTimers();
});
afterEach(() => {
  act(() => cleanup());
  jest.useRealTimers();
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="feedback-route">{location.pathname}{location.search}</div>;
}
function renderFeedback(path = "/home") {
  return render(<MemoryRouter initialEntries={[path]}><ProgressionFeedback /><LocationProbe /></MemoryRouter>);
}

function emit(name, detail) {
  act(() => { window.dispatchEvent(new CustomEvent(name, { detail })); });
}
function daily(uid, key, completed) {
  emit(DAILY_OBJECTIVES_UPDATED, { uid, date: trainingDate(uid), key, completed });
}

test("natural training shows one notice; full daily overrides a recommendation and expires automatically", () => {
  useAuth.mockReturnValue({ user: { uid: "feedback" }, userDoc: {}, membershipActive: true });
  publishProgressionDisplay("feedback", { enabled: false });
  const view = renderFeedback();
  daily("feedback", "opening", { opening: true });
  expect(view.getByText("Openings complete")).toBeTruthy();
  daily("feedback", "tactics", { opening: true, vision: true, tactics: true });
  expect(view.getByText("Daily objectives complete")).toBeTruthy();
  expect(view.container.querySelectorAll(".progression-feedback-confetti i")).toHaveLength(14);
  emit(RECOMMENDATIONS_UPDATED, { uid: "feedback", event: "complete" });
  expect(view.getByText("Daily objectives complete")).toBeTruthy();
  expect(view.queryByText("Bonus practice complete")).toBeNull();
  act(() => jest.advanceTimersByTime(4399));
  expect(view.getByRole("status")).toBeTruthy();
  act(() => jest.advanceTimersByTime(1));
  expect(view.queryByRole("status")).toBeNull();
  daily("feedback", "tactics", { opening: true, vision: true, tactics: true });
  expect(view.queryByRole("status")).toBeNull();
});

test("reduced motion and confetti preferences are respected, and other accounts are ignored", () => {
  useAuth.mockReturnValue({ user: { uid: "quiet" }, userDoc: {}, membershipActive: false });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ showConfetti: false }));
  window.matchMedia = () => ({ matches: true });
  publishProgressionDisplay("quiet", { enabled: false });
  const view = renderFeedback();
  daily("another", "opening", { opening: true, vision: true });
  expect(view.queryByRole("status")).toBeNull();
  daily("quiet", "opening", { opening: true, vision: true });
  expect(view.getByText("Daily objectives complete")).toBeTruthy();
  expect(view.container.querySelector(".progression-feedback-confetti")).toBeNull();
  expect(view.container.querySelector(".has-motion")).toBeNull();
});

test("recommendation confirmation is nonmodal and repeated events stay silent after reload", () => {
  useAuth.mockReturnValue({ user: { uid: "recommend" }, userDoc: {}, membershipActive: false });
  const view = renderFeedback();
  emit(RECOMMENDATIONS_UPDATED, { uid: "recommend", event: "complete" });
  expect(view.getByText("Bonus practice complete")).toBeTruthy();
  expect(view.queryByRole("dialog")).toBeNull();
  view.unmount();
  const again = renderFeedback();
  emit(RECOMMENDATIONS_UPDATED, { uid: "recommend", event: "complete" });
  expect(again.queryByRole("status")).toBeNull();
});


test("daily completion analytics use receipts and never invent XP", () => {
  const user = { uid: "analytics-daily" };
  useAuth.mockReturnValue({ user, userDoc: {}, membershipActive: false });
  publishProgressionDisplay("analytics-daily", { enabled: false });
  const view = renderFeedback();
  daily(user.uid, "opening", { opening: true, vision: true });
  daily(user.uid, "opening", { opening: true, vision: true });
  expect(view.queryByText(/XP/)).toBeNull();
  expect(trackEvent.mock.calls.map(call => call[0])).toEqual(["daily_objective_complete", "daily_objectives_complete"]);
  expect(playProgressionSound).toHaveBeenCalledTimes(1);
});

test("only confirmed meaningful XP appears in the toast, duplicate and ordinary XP stay silent", () => {
  const user = { uid: "confirmed-xp" };
  useAuth.mockReturnValue({ user, userDoc: {}, membershipActive: true });
  const view = renderFeedback();
  const initial = { enabled: true, level: 2, xp: 90, levelXp: 15, levelTargetXp: 100 };
  act(() => publishProgressionDisplay(user.uid, initial));
  act(() => publishProgressionDisplay(user.uid, { ...initial, xp: 95, levelXp: 20, awarded: true, awardedXp: 5 }, true));
  expect(view.queryByRole("status")).toBeNull();
  daily(user.uid, "opening", { opening: true, vision: true, tactics: true });
  expect(view.getByText("Openings recorded")).toBeTruthy();
  expect(view.getByText("Verifying daily progress")).toBeTruthy();
  expect(view.queryByText(/XP/)).toBeNull();
  expect(playProgressionSound).not.toHaveBeenCalled();
  const confirm = trainingDay => act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2]({ metadata: { fromCache: false, hasPendingWrites: false }, data: () => ({ trainingDay }) }));
  confirm({ day: trainingDate(user.uid), vision: 5, opening: true, patternCount: 4, tactics: false, dailyAwarded: false });
  const bonus = { ...initial, xp: 150, levelXp: 75, awarded: true, awardedXp: 55, dailyAwarded: true };
  act(() => publishProgressionDisplay(user.uid, bonus, true));
  act(() => publishProgressionDisplay(user.uid, bonus, true));
  expect(view.getByText("+55 XP")).toBeTruthy();
  confirm({ day: trainingDate(user.uid), vision: 5, opening: true, patternCount: 5, tactics: true, dailyAwarded: true });
  expect(view.getByText("+55 XP")).toBeTruthy();
  expect(playProgressionSound).toHaveBeenCalledTimes(1);
  expect(trackEvent).toHaveBeenCalledTimes(4);
  expect(trackEvent).toHaveBeenNthCalledWith(1, "progression_reward", { reward_kind: "practice", xp: 5, level: 2 }, user, { persist: false });
  expect(trackEvent).toHaveBeenNthCalledWith(2, "progression_reward", { reward_kind: "daily", xp: 55, level: 2 }, user, { persist: false });
});

test("a standard objective remains visible for 3.5 seconds", () => {
  const uid = "objective-duration";
  useAuth.mockReturnValue({ user: { uid }, userDoc: {}, membershipActive: true });
  publishProgressionDisplay(uid, { enabled: false });
  const view = renderFeedback();
  daily(uid, "opening", { opening: true });
  act(() => jest.advanceTimersByTime(3499));
  expect(view.getByRole("status")).toBeTruthy();
  act(() => jest.advanceTimersByTime(1));
  expect(view.queryByRole("status")).toBeNull();
});

test.each(["/openings", "/training?mode=vision&daily=1"])("reward links return from %s to the Training hub", path => {
  const uid = "navigate-feedback-" + path;
  useAuth.mockReturnValue({ user: { uid }, userDoc: {}, membershipActive: false });
  publishProgressionDisplay(uid, { enabled: false });
  const view = renderFeedback(path);
  daily(uid, "opening", { opening: true });
  const link = view.getByRole("link", { name: /Openings complete.*Training/ });
  expect(link.getAttribute("href")).toBe("/training");
  fireEvent.click(link);
  expect(view.getByTestId("feedback-route").textContent).toBe("/training");
  expect(view.queryByRole("status")).toBeNull();
});

test.each(["/training", "/online-play"])("reward is informational on %s and cannot interrupt the current page", path => {
  const uid = "noninteractive-feedback-" + path;
  useAuth.mockReturnValue({ user: { uid }, userDoc: {}, membershipActive: false });
  publishProgressionDisplay(uid, { enabled: false });
  const view = renderFeedback(path);
  daily(uid, "opening", { opening: true });
  expect(view.getByRole("status")).toBeTruthy();
  expect(view.queryByRole("link")).toBeNull();
  fireEvent.click(view.getByRole("status"));
  expect(view.getByTestId("feedback-route").textContent).toBe(path);
});

test.each([
  ["bonus", 2, true, "Bonus practice complete", 3500],
  ["level", 3, false, "Level 3 reached", 4400]
])("confirmed %s reward shows its XP and uses the correct duration", (kind, level, recommendationAwarded, title, duration) => {
  const uid = "reward-duration-" + kind;
  useAuth.mockReturnValue({ user: { uid }, userDoc: {}, membershipActive: true });
  const view = renderFeedback();
  const initial = { enabled: true, level: 2, xp: 90, levelXp: 15, levelTargetXp: 100 };
  act(() => publishProgressionDisplay(uid, initial));
  act(() => publishProgressionDisplay(uid, { ...initial, level, xp: 120, levelXp: 45, awarded: true, awardedXp: 30, recommendationAwarded }, true));
  expect(view.getByText(title)).toBeTruthy();
  expect(view.getByText("+30 XP")).toBeTruthy();
  act(() => jest.advanceTimersByTime(duration - 1));
  expect(view.getByRole("status")).toBeTruthy();
  act(() => jest.advanceTimersByTime(1));
  expect(view.queryByRole("status")).toBeNull();
});


test("local completion is immediately clickable during a delayed verification without awarding XP", () => {
  const uid = "slow-verified-objective";
  useAuth.mockReturnValue({ user: { uid }, userDoc: {}, membershipActive: true });
  publishProgressionDisplay(uid, { enabled: true, level: 2, xp: 90, levelXp: 15, levelTargetXp: 100 });
  const view = renderFeedback("/training?mode=vision&daily=1&start=1");
  const confirm = trainingDay => act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2]({
    metadata: { fromCache: false, hasPendingWrites: false }, data: () => ({ trainingDay })
  }));
  confirm({ day: trainingDate(uid), vision: 4 });
  daily(uid, "vision", { vision: true });
  expect(view.getByText("Board Vision recorded")).toBeTruthy();
  expect(view.queryByText(/XP/)).toBeNull();
  expect(trackEvent).not.toHaveBeenCalled();
  expect(playProgressionSound).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("link", { name: /Board Vision recorded.*Training/ }));
  expect(view.getByTestId("feedback-route").textContent).toBe("/training");
  expect(view.queryByRole("status")).toBeNull();
  confirm({ day: trainingDate(uid), vision: 5 });
  expect(view.getByText("Board Vision complete")).toBeTruthy();
  expect(view.queryByRole("link")).toBeNull();
  expect(playProgressionSound).toHaveBeenCalledTimes(1);
  confirm({ day: trainingDate(uid), vision: 5 });
  expect(playProgressionSound).toHaveBeenCalledTimes(1);
});

import { onSnapshot } from "firebase/firestore";
import React from "react";
import { act, render } from "@testing-library/react";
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
afterEach(() => jest.useRealTimers());

function emit(name, detail) {
  act(() => { window.dispatchEvent(new CustomEvent(name, { detail })); });
}
function daily(uid, key, completed) {
  emit(DAILY_OBJECTIVES_UPDATED, { uid, date: trainingDate(uid), key, completed });
}

test("natural training shows one notice; full daily overrides a recommendation and expires automatically", () => {
  useAuth.mockReturnValue({ user: { uid: "feedback" }, userDoc: {}, membershipActive: true });
  publishProgressionDisplay("feedback", { enabled: false });
  const view = render(<ProgressionFeedback />);
  daily("feedback", "opening", { opening: true });
  expect(view.getByText("Openings complete")).toBeTruthy();
  daily("feedback", "tactics", { opening: true, vision: true, tactics: true });
  expect(view.getByText("Daily objectives complete")).toBeTruthy();
  expect(view.container.querySelectorAll(".progression-feedback-confetti i")).toHaveLength(14);
  emit(RECOMMENDATIONS_UPDATED, { uid: "feedback", event: "complete" });
  expect(view.getByText("Daily objectives complete")).toBeTruthy();
  expect(view.queryByText("Recommendation complete")).toBeNull();
  act(() => jest.advanceTimersByTime(3500));
  expect(view.queryByRole("status")).toBeNull();
  daily("feedback", "tactics", { opening: true, vision: true, tactics: true });
  expect(view.queryByRole("status")).toBeNull();
});

test("reduced motion and confetti preferences are respected, and other accounts are ignored", () => {
  useAuth.mockReturnValue({ user: { uid: "quiet" }, userDoc: {}, membershipActive: false });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ showConfetti: false }));
  window.matchMedia = () => ({ matches: true });
  publishProgressionDisplay("quiet", { enabled: false });
  const view = render(<ProgressionFeedback />);
  daily("another", "opening", { opening: true, vision: true });
  expect(view.queryByRole("status")).toBeNull();
  daily("quiet", "opening", { opening: true, vision: true });
  expect(view.getByText("Daily objectives complete")).toBeTruthy();
  expect(view.container.querySelector(".progression-feedback-confetti")).toBeNull();
  expect(view.container.querySelector(".has-motion")).toBeNull();
});

test("recommendation confirmation is nonmodal and repeated events stay silent after reload", () => {
  useAuth.mockReturnValue({ user: { uid: "recommend" }, userDoc: {}, membershipActive: false });
  const view = render(<ProgressionFeedback />);
  emit(RECOMMENDATIONS_UPDATED, { uid: "recommend", event: "complete" });
  expect(view.getByText("Recommendation complete")).toBeTruthy();
  expect(view.queryByRole("dialog")).toBeNull();
  view.unmount();
  const again = render(<ProgressionFeedback />);
  emit(RECOMMENDATIONS_UPDATED, { uid: "recommend", event: "complete" });
  expect(again.queryByRole("status")).toBeNull();
});


test("daily completion analytics use receipts and never invent XP", () => {
  const user = { uid: "analytics-daily" };
  useAuth.mockReturnValue({ user, userDoc: {}, membershipActive: false });
  publishProgressionDisplay("analytics-daily", { enabled: false });
  const view = render(<ProgressionFeedback />);
  daily(user.uid, "opening", { opening: true, vision: true });
  daily(user.uid, "opening", { opening: true, vision: true });
  expect(view.queryByText(/XP/)).toBeNull();
  expect(trackEvent.mock.calls.map(call => call[0])).toEqual(["daily_objective_complete", "daily_objectives_complete"]);
  expect(playProgressionSound).toHaveBeenCalledTimes(1);
});

test("only confirmed meaningful XP appears in the toast, duplicate and ordinary XP stay silent", () => {
  const user = { uid: "confirmed-xp" };
  useAuth.mockReturnValue({ user, userDoc: {}, membershipActive: true });
  const view = render(<ProgressionFeedback />);
  const initial = { enabled: true, level: 2, xp: 90, levelXp: 15, levelTargetXp: 100 };
  act(() => publishProgressionDisplay(user.uid, initial));
  act(() => publishProgressionDisplay(user.uid, { ...initial, xp: 95, levelXp: 20, awarded: true, awardedXp: 5 }, true));
  expect(view.queryByRole("status")).toBeNull();
  daily(user.uid, "opening", { opening: true, vision: true, tactics: true });
  expect(view.queryByRole("status")).toBeNull();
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

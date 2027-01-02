import React from "react";
import { act, fireEvent, render, waitForElement } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { recordDailyObjective, recordDailyVisionPosition } from "../training/dailyObjectives";
import { ymdLocal } from "../utils/streak";
import DailyObjectives from "./DailyObjectives";
import { onSnapshot } from "firebase/firestore";
import { recordRecommendationActivity, readRecommendations, selectRecommendation } from "../training/recommendations";
import { publishProgressionDisplay, clearProgressionDisplay } from "../training/progressionPresentation";
import { TRAINING_RANKS } from "./ProgressionDisplay";

let mockArtworkBoard;
jest.mock("chessboardjsx", () => props => { mockArtworkBoard = props; return <div>Decorative chessboard</div>; });
jest.mock("../firebase", () => ({ db: {} }));
jest.mock("firebase/firestore", () => ({ doc: jest.fn(), onSnapshot: jest.fn(() => () => {}) }));

jest.mock("../auth/AuthProvider", () => ({ useAuth: jest.fn() }));

beforeEach(() => {
  localStorage.clear();
  onSnapshot.mockClear();
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: {}, membershipActive: false });
});

const show = (props = {}) => <MemoryRouter><DailyObjectives {...props} /></MemoryRouter>;
const day = (overrides = {}) => ({ day: ymdLocal(), vision: 5, opening: true, tactics: true, patternCount: 5, dailyAwarded: true, ...overrides });
const snapshot = (trainingDay, metadata = { fromCache: false, hasPendingWrites: false }) => ({ metadata, data: () => ({ trainingDay }) });
const confirm = (overrides = {}) => act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2](snapshot(day(overrides))));


test("free daily plan contains only accessible objectives and routes to the next task", () => {
  const view = render(show());
  expect(view.getByRole("link", { name: "Start daily training" }).getAttribute("href")).toBe("/training?mode=vision&daily=1&start=1");
  expect(view.getByRole("link", { name: /Board Vision/ }).getAttribute("href")).toBe("/training?mode=vision&daily=1&start=1");
  expect(view.queryByText("Pattern Recognition")).toBeNull();
  expect(view.getByRole("heading", { name: "Daily objectives" })).toBeTruthy();
  expect(view.queryByText("Free daily practice. Resets daily.")).toBeNull();
  expect(view.getByText("Up to 80 XP")).toBeTruthy();
  act(() => { recordDailyObjective("player", "vision"); });
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
  expect(view.getByRole("link", { name: "Continue daily training" }).getAttribute("href")).toBe("/openings/library");
  act(() => { recordDailyObjective("player", "opening"); });
  expect(view.getByRole("heading", { name: "Checking daily progress" })).toBeTruthy();
  expect(view.queryByRole("link", { name: "Continue daily training" })).toBeNull();
  expect(view.queryByText("Resets tomorrow")).toBeNull();
  expect(view.queryByText("+50 XP")).toBeNull();
  confirm({ vision: 4, tactics: false, patternCount: 0, dailyAwarded: false });
  expect(view.getByText("4/5 positions")).toBeTruthy();
  expect(view.getByRole("link", { name: "Continue daily training" }).getAttribute("href")).toBe("/training?mode=vision&daily=1&start=1");
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
  confirm({ tactics: false, patternCount: 0 });
  expect(view.getByRole("heading", { name: "Daily objectives complete" })).toBeTruthy();
  expect(view.getByText("+50 XP")).toBeTruthy();
  expect(view.queryByRole("link", { name: /Board Vision/ })).toBeNull();
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");
  fireEvent.click(view.getByRole("button", { name: "View objectives" }));
  expect(view.getByRole("link", { name: /Board Vision/ }).getAttribute("href")).toBe("/training?mode=vision&start=1");
  fireEvent.click(view.getByRole("button", { name: "Hide objectives" }));
  expect(view.queryByRole("link", { name: /Board Vision/ })).toBeNull();
});

test("active and completed objectives use decorative board artwork without adding a readable or interactive element", () => {
  const view = render(show());
  const activeArt = view.container.querySelector(".daily-objectives-active-art");
  expect(activeArt.getAttribute("aria-hidden")).toBe("true");
  expect(activeArt.querySelector(".training-pattern-preview")).toBeTruthy();
  expect(mockArtworkBoard.arePiecesDraggable).toBe(false);
  expect(view.queryByRole("img")).toBeNull();
  expect(view.container.querySelector(".daily-objectives-finished-art")).toBeNull();
  act(() => { ["vision", "opening"].forEach(key => recordDailyObjective("player", key)); });
  confirm();
  expect(view.container.querySelector(".daily-objectives-active-art")).toBeNull();
  const icon = view.container.querySelector(".daily-objectives-finished-icon");
  expect(icon.getAttribute("aria-hidden")).toBe("true");
  expect(icon.querySelector("svg path")).toBeTruthy();
  const art = view.container.querySelector(".daily-objectives-finished-art");
  expect(art.getAttribute("aria-hidden")).toBe("true");
  expect(art.querySelector(".training-pattern-preview")).toBeTruthy();
  expect(mockArtworkBoard.id).toBe("daily-objectives-art-preview");
  expect(view.queryByRole("img")).toBeNull();
  view.rerender(show({ compact: true }));
  expect(view.container.querySelector(".daily-objectives-finished-art")).toBeNull();
  expect(view.container.querySelector(".daily-objectives-active-art")).toBeNull();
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
  confirm();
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
  expect(view.getByRole("link", { name: /Pattern Recognition/ }).getAttribute("href")).toBe("/training?mode=patterns&daily=1&start=1");
  act(() => { ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("player", key)); });
  confirm();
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
  confirm();
  const region = view.getByRole("region", { name: "Recommended for you" });
  expect(region.querySelectorAll("a")).toHaveLength(1);
  expect(view.queryByText("Choose one activity")).toBeNull();
  expect(view.getByRole("heading", { name: "Bonus practice" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Skip today" }).closest(".recommendations-footer")).toBeTruthy();
  expect(view.queryByRole("link", { name: /60 Second Rush/ })).toBeNull();
  const toggle = view.getByRole("button", { name: "Other options (2)" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(region.querySelectorAll("a")).toHaveLength(3);
  expect(region.querySelectorAll('li[data-access="free"]')).toHaveLength(3);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(toggle);
  fireEvent.click(toggle);
  fireEvent(document.body, new Event("pointerdown", { bubbles: true }));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(view.getByRole("link", { name: /60 Second Rush/ }).getAttribute("href")).toBe("/training?mode=vision&recommend=rush");
  view.rerender(show({ compact: true }));
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
});

test("selection is not completion and one completed option closes the list", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  confirm();
  fireEvent.click(view.getByRole("button", { name: "Other options (2)" }));
  fireEvent.click(view.getByRole("link", { name: /60 Second Rush/ }));
  expect(readRecommendations("player").status).toBe("selected");
  view.unmount();
  const resumed = render(show());
  confirm();
  expect(resumed.getByRole("link", { name: /60 Second Rush.*Continue/ }).closest(".recommendations-featured")).toBeTruthy();
  act(() => { recordRecommendationActivity("player", "rush", { qualified: false }); });
  expect(resumed.queryByRole("heading", { name: "Daily training complete" })).toBeNull();
  act(() => { recordRecommendationActivity("player", "rush"); });
  expect(resumed.getByRole("heading", { name: "Daily training complete" })).toBeTruthy();
  expect(resumed.queryByRole("region", { name: "Recommended for you" })).toBeNull();
});

test("dismissal survives a remount for the same account", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  confirm();
  fireEvent.click(view.getByRole("button", { name: "Skip today" }));
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
  expect(view.queryByRole("heading", { name: "Daily training complete" })).toBeNull();
  expect(view.container.querySelector(".daily-objectives-achievement")).toBeNull();
  view.unmount();
  const returned = render(show());
  confirm();
  expect(returned.queryByRole("region", { name: "Recommended for you" })).toBeNull();
});


test("recommendation colors distinguish free and Premium activities for members", async () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: { trainingAccounts: { chesscom: "Player" } }, membershipActive: true });
  ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("player", key));
  const view = render(show({ checkDue: () => Promise.resolve(true) }));
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
  confirm();
  const premium = await waitForElement(() => view.getByRole("link", { name: /Practice a missed tactic/ }));
  expect(premium.closest("li").getAttribute("data-access")).toBe("premium");
  expect(premium.closest(".recommendations-featured")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Other options (2)" }));
  expect(view.getByRole("link", { name: /60 Second Rush/ }).closest("li").getAttribute("data-access")).toBe("free");
});

test("other options can be collapsed without selecting or completing an activity", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  confirm();
  fireEvent.click(view.getByRole("button", { name: "Other options (2)" }));
  expect(view.getByRole("link", { name: /60 Second Rush/ })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Hide other options" }));
  expect(view.queryByRole("link", { name: /60 Second Rush/ })).toBeNull();
  expect(readRecommendations("player").status).toBe("");
});


test("completed free objectives collapse again on remount and remain hidden from guests", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  const view = render(show());
  confirm();
  expect(view.getByText("2/2 complete")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "View objectives" }));
  expect(view.getByRole("link", { name: /Board Vision/ })).toBeTruthy();
  view.unmount();
  const refreshed = render(show());
  confirm();
  expect(refreshed.queryByRole("link", { name: /Board Vision/ })).toBeNull();
  expect(refreshed.getByRole("button", { name: "View objectives" }).getAttribute("aria-expanded")).toBe("false");
  useAuth.mockReturnValue({ user: null, membershipActive: false });
  refreshed.rerender(show());
  expect(refreshed.queryByRole("heading", { name: "Daily objectives complete" })).toBeNull();
  expect(refreshed.queryByRole("region", { name: "Recommended for you" })).toBeNull();
});

test("featured reward is beside the bonus heading and tracks verified eligibility", async () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: { trainingAccounts: { chesscom: "Player" } }, membershipActive: true });
  ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("player", key));
  const view = render(show({ checkDue: () => Promise.resolve(true) }));
  expect(view.queryByRole("region", { name: "Recommended for you" })).toBeNull();
  confirm();
  const featured = await waitForElement(() => view.getByRole("link", { name: /Practice a missed tactic/ }));
  const panel = featured.querySelector(".recommendations-action-panel");
  const header = view.getByRole("heading", { name: "Bonus practice" }).closest(".recommendations-header");
  expect(header.textContent).toContain("+25 XP");
  expect(featured.getAttribute("aria-describedby")).toBe("bonus-practice-reward");
  expect(panel.textContent).toContain("Start practice");
  const update = onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2];
  act(() => update(snapshot(day())));
  expect(header.querySelector(".recommendations-item-reward").textContent).toBe("+25 XP");
  act(() => update(snapshot(day({ recommendationAwarded: true }))));
  expect(header.querySelector(".recommendations-item-reward")).toBeNull();
  expect(featured.getAttribute("aria-describedby")).toBeNull();
  expect(panel.textContent).toContain("Start practice");
});

test.each([false, true])("full completion shows earned achievement, theme and verified bonuses for membership %j", membershipActive => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: {}, membershipActive });
  ["vision", "opening", ...(membershipActive ? ["tactics"] : [])].forEach(key => recordDailyObjective("player", key));
  const settings = { boardTheme: "purpleblack", pieceTheme: "alpha" };
  const view = render(show({ boardSettings: settings }));
  expect(view.container.querySelector(".daily-objectives-achievement")).toBeNull();
  act(() => {
    selectRecommendation("player", "rush");
    recordRecommendationActivity("player", "rush");
  });
  expect(view.container.querySelector(".daily-objectives-achievement")).toBeNull();
  confirm();
  const card = view.container.querySelector(".daily-objectives-achievement");
  expect(card.classList.contains("is-celebrating")).toBe(true);
  expect(view.getByRole("heading", { name: "Daily training complete" })).toBeTruthy();
  expect(view.getByRole("list", { name: "Completed activities" }).querySelectorAll("li")).toHaveLength(membershipActive ? 4 : 3);
  expect(view.getByRole("link", { name: "Board Vision, completed" }).getAttribute("href")).toBe("/training?mode=vision&start=1");
  expect(view.getByText("Bonus practice")).toBeTruthy();
  expect(view.queryByText("+75 XP")).toBeNull();
  expect(view.getByText("+50 XP")).toBeTruthy();
  expect(mockArtworkBoard.id).toBe("daily-objectives-achievement-preview");
  expect(mockArtworkBoard.position).toBe("6k1/5pQ1/5K1p/8/8/8/8/8 b - - 0 1");
  expect(mockArtworkBoard.darkSquareStyle.backgroundColor).toBe("#3A2C6E");
  expect(mockArtworkBoard.pieceTheme).toContain("/alpha/");
  expect(mockArtworkBoard.arePiecesDraggable).toBe(false);
  expect(card.querySelector(".daily-achievement-art").getAttribute("aria-hidden")).toBe("true");
  expect(card.querySelector(".training-pattern-preview svg")).toBeNull();
  const update = onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2];
  const snapshot = (trainingDay, metadata = { fromCache: false, hasPendingWrites: false }) => ({ metadata, data: () => ({ trainingDay }) });
  act(() => update(snapshot({ day: "2000-01-01", dailyAwarded: true, recommendationAwarded: true })));
  expect(view.queryByText("+75 XP")).toBeNull();
  act(() => update(snapshot(day({ recommendationAwarded: true }), { fromCache: true, hasPendingWrites: false })));
  expect(view.queryByText("+75 XP")).toBeNull();
  act(() => update(snapshot(day({ recommendationAwarded: true }), { fromCache: false, hasPendingWrites: true })));
  expect(view.queryByText("+75 XP")).toBeNull();
  act(() => update(snapshot(day())));
  expect(view.getByText("+50 XP")).toBeTruthy();
  expect(view.queryByText("+75 XP")).toBeNull();
  act(() => update(snapshot(day({ recommendationAwarded: true }))));
  expect(view.getByText("+75 XP")).toBeTruthy();
  expect(view.getByText("Completion bonuses")).toBeTruthy();
  view.unmount();
  const returned = render(show({ boardSettings: settings }));
  confirm();
  expect(returned.container.querySelector(".daily-objectives-achievement").classList.contains("is-celebrating")).toBe(false);
  expect(returned.queryByText("+75 XP")).toBeNull();
  returned.rerender(show({ compact: true }));
  expect(returned.container.querySelector(".daily-objectives-achievement")).toBeNull();
});

test("verified reward survives cache snapshots and listener recovery without extra text", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  selectRecommendation("player", "rush");
  recordRecommendationActivity("player", "rush");
  const view = render(show());
  expect(view.container.querySelector(".daily-achievement-reward")).toBeNull();
  confirm();
  expect(view.getByText("+50 XP")).toBeTruthy();
  expect(view.container.querySelector(".daily-achievement-trophy svg linearGradient")).toBeTruthy();
  const initial = onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1];
  const snapshot = (trainingDay, metadata = { fromCache: false, hasPendingWrites: false }) => ({ metadata, data: () => ({ trainingDay }) });
  act(() => initial[2](snapshot(day())));
  expect(view.getByText("+50 XP")).toBeTruthy();
  act(() => initial[2](snapshot(day({ recommendationAwarded: true }), { fromCache: true, hasPendingWrites: false })));
  expect(view.getByText("+50 XP")).toBeTruthy();
  expect(view.queryByText("+75 XP")).toBeNull();
  act(() => initial[3](new Error("unavailable")));
  expect(view.getByText("+50 XP")).toBeTruthy();
  fireEvent(window, new Event("online"));
  const retry = onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1];
  expect(retry).not.toBe(initial);
  act(() => initial[2](snapshot(day({ recommendationAwarded: true }))));
  expect(view.queryByText("+75 XP")).toBeNull();
  act(() => retry[2](snapshot(day({ recommendationAwarded: true }))));
  expect(view.getByText("+75 XP")).toBeTruthy();
  act(() => retry[2](snapshot({ day: "2000-01-01", dailyAwarded: true, recommendationAwarded: true })));
  expect(view.queryByText("+75 XP")).toBeNull();
});

test("non-XP bonus practice still completes the day with only the confirmed daily bonus", () => {
  ["vision", "opening"].forEach(key => recordDailyObjective("player", key));
  selectRecommendation("player", "notation");
  for (let i = 0; i < 3; i++) recordRecommendationActivity("player", "notation");
  const view = render(show());
  act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2]({
    metadata: { fromCache: false, hasPendingWrites: false },
    data: () => ({ trainingDay: day({ recommendationAwarded: false }) })
  }));
  expect(view.getByText("+50 XP")).toBeTruthy();
  expect(view.queryByText("+75 XP")).toBeNull();
  expect(view.container.querySelector(".daily-achievement-reward").textContent).toBe("+50 XPDaily completion bonus");
});

test.each([false, true])("compact daily objectives follow the account rank without changing navigation (account setup %s)", needsAccounts => {
  const uid = "rank-compact-" + needsAccounts;
  const userDoc = needsAccounts ? {} : { trainingAccounts: { lichess: "Player" } };
  useAuth.mockReturnValue({ user: { uid }, userDoc, membershipActive: true });
  const view = render(show({ compact: true }));
  try {
    const card = view.container.querySelector(".daily-objectives-resume");
    expect(card.classList.contains("is-ranked")).toBe(false);
    const link = needsAccounts ? card.querySelector(".daily-objectives-resume-main") : card;
    expect(link.getAttribute("href")).toBe("/training");
    const progress = view.getByRole("progressbar");
    for (const [level, , rank] of TRAINING_RANKS) {
      act(() => publishProgressionDisplay(uid, { enabled: true, level, xp: level * 1000, levelXp: 10, levelTargetXp: 100 }));
      expect(card.classList.contains("is-ranked")).toBe(true);
      expect(card.classList.contains("progression-rank-" + rank)).toBe(true);
      expect(card.className.match(/progression-rank-/g)).toHaveLength(1);
      expect(progress.getAttribute("aria-valuenow")).toBe("0");
      expect(link.getAttribute("href")).toBe("/training");
    }
    act(() => {
      recordDailyObjective(uid, "vision");
      recordDailyObjective(uid, "opening");
      recordDailyObjective(uid, "tactics");
    });
    confirm();
    expect(card.classList.contains("progression-rank-challenger")).toBe(true);
    expect(card.classList.contains("is-complete")).toBe(true);
    expect(progress.classList.contains("is-complete")).toBe(true);
    expect(progress.getAttribute("aria-valuenow")).toBe("3");
    act(() => clearProgressionDisplay(uid));
    expect(card.classList.contains("is-ranked")).toBe(false);
    expect(card.classList.contains("is-complete")).toBe(true);
  } finally {
    act(() => clearProgressionDisplay(uid));
  }
});

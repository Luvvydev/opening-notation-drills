import { onSnapshot } from "firebase/firestore";
import { trainingDate } from "../training/trainingClock";
import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import * as ChessModule from "chess.js";
import BoardVision, { visionInstruction } from "./BoardVision";
import { readDailyVision, recordDailyVisionPosition, readDailyObjectives } from "../training/dailyObjectives";
import { selectRecommendation, readRecommendations } from "../training/recommendations";
import { visionTargets } from "../training/boardVision";

import { submitVisionProgression } from "../training/progressionClient";
jest.mock("../training/progressionClient", () => ({ submitVisionProgression: jest.fn(), startRushProgression: jest.fn().mockResolvedValue(null), finishRushProgression: jest.fn() }));

jest.mock("../firebase", () => ({ db: {} }));
jest.mock("firebase/firestore", () => ({ doc: jest.fn(), onSnapshot: jest.fn(() => () => {}) }));
const confirmVision = n => act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2]({ metadata: { fromCache: false, hasPendingWrites: false }, data: () => ({ trainingDay: { day: trainingDate("member"), vision: n } }) }));
let mockBoard;
jest.mock("chessboardjsx", () => props => { mockBoard = props; return <div>Chess board</div>; });
jest.mock("../data/patternPuzzles", () => ({
  500: [
    ["first", "7k/8/8/3n1p2/8/8/2BR4/K7 w - - 0 1"],
    ["second", "k7/3r4/8/8/3N4/8/8/7K b - - 0 1"]
  ]
}));

beforeEach(() => {
  window.localStorage.clear();
  submitVisionProgression.mockClear();
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(.999);
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

async function start(view) {
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start Board Vision" })); });
}

test("guests can select multiple pieces, receive immediate feedback and automatically advance", async () => {
  const view = render(<BoardVision />);
  await start(view);
  expect(mockBoard.orientation).toBe("white");
  expect(view.getByRole("heading", { name: "Click hanging black pieces" })).toBeTruthy();
  expect(view.getByText("White can win material.")).toBeTruthy();
  expect(mockBoard.arePiecesDraggable).toBe(false);
  expect(view.queryByText(/can be won in a direct exchange/)).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "a8, empty" }));
  expect(view.getByRole("status").textContent).toBe("Not a target");
  fireEvent.click(view.getByRole("button", { name: "a8, empty, wrong" }));
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  expect(view.getByRole("button", { name: "d5, black knight, correct" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(view.getByRole("button", { name: "d5, black knight, correct" }));
  expect(view.getByText("1 / 2 found")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "f5, black pawn" }));
  expect(view.getByRole("status").textContent).toContain("All targets found");
  expect(view.getByText("The black pawn on f5 can be won in a direct exchange.")).toBeTruthy();
  expect(view.getByText("67%")).toBeTruthy();
  act(() => { jest.advanceTimersByTime(220); });
  expect(mockBoard.orientation).toBe("black");
  expect(view.getByRole("heading", { name: "Click hanging white pieces" })).toBeTruthy();
  expect(view.getByText("Black can win material.")).toBeTruthy();
  expect(view.getByText("0 / 1 found")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Show targets" }));
  expect(view.getByRole("button", { name: "d4, white knight, revealed" }).getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(view.getByRole("button", { name: "Next position" }));
  expect(view.getByRole("heading", { name: "Session complete" })).toBeTruthy();
  expect(view.getByText("50%")).toBeTruthy();
  expect(JSON.parse(window.localStorage.getItem("chessdrills.boardVision.v1.guest"))["hanging.practice"].recent).toEqual(["second", "first"]);
});

test("a rush uses a real deadline and persists records only after completion", async () => {
  let now = 100000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  const view = render(<BoardVision uid="member" />);
  fireEvent.click(view.getByRole("radio", { name: "60 second rush" }));
  await start(view);
  expect(view.getByRole("progressbar", { name: "Time remaining" }).getAttribute("aria-valuenow")).toBe("60");
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  now += 60000;
  act(() => { jest.advanceTimersByTime(100); });
  expect(view.getByRole("heading", { name: "Time is up" })).toBeTruthy();
  expect(JSON.parse(window.localStorage.getItem("chessdrills.boardVision.v1.member"))["hanging.rush"].best).toBe(1);
  expect(window.localStorage.getItem("chessdrills.boardVision.v1.guest")).toBeNull();
});

test("keyboard board navigation, recommendations and theme settings are preserved", async () => {
  window.localStorage.setItem("notation_trainer_opening_settings_v1", JSON.stringify({ boardTheme: "darkblue", pieceTheme: "alpha" }));
  const view = render(<BoardVision uid="member" recommendedMode="threats" />);
  expect(view.getByRole("radio", { name: /Threat recognition/ }).checked).toBe(true);
  expect(view.getByText(/Recommended:/)).toBeTruthy();
  fireEvent.click(view.getByRole("radio", { name: /Hanging pieces/ }));
  await start(view);
  expect(mockBoard.darkSquareStyle.backgroundColor).toBe("#3a6ea5");
  expect(mockBoard.pieceTheme).toContain("alpha");
  const first = view.getByRole("button", { name: "a8, empty" });
  expect(first.tabIndex).toBe(0);
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(document.activeElement.getAttribute("aria-label")).toBe("b8, empty");
});

// Independently compare the local exchange model with the site's chess.js
// legal move generator, including checks caused by a capture and absolute pins.
test("exchange targets agree with legal chess.js captures and recaptures", () => {
  const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
  const values = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  function gain(game, square) {
    let best = 0;
    for (const move of game.moves({ verbose: true })) {
      if (move.to !== square || !move.captured || move.flags.includes("e") || (move.promotion && move.promotion !== "q")) continue;
      const material = values[move.captured] + (move.promotion ? 8 : 0);
      game.move({ from: move.from, to: move.to, promotion: move.promotion });
      best = Math.max(best, material - gain(game, square));
      game.undo();
    }
    return best;
  }
  const fixtures = [
    "7k/8/8/3n1p2/8/8/2BR4/K7 w - - 0 1",
    "k7/3r4/8/8/3N4/8/8/7K b - - 0 1",
    "4r2k/8/8/8/8/3p4/4B3/4K3 w - - 0 1",
    "4k3/8/4p3/3n4/8/8/3R4/K3R3 w - - 0 1",
    "3r3k/8/8/3r4/8/8/3R4/K2R4 w - - 0 1",
    "1r5k/P7/8/8/8/8/8/7K w - - 0 1"
  ];
  for (const fen of fixtures) {
    for (const mode of ["hanging", "threats"]) {
      const parts = fen.split(" ");
      if (mode === "threats") { parts[1] = parts[1] === "w" ? "b" : "w"; parts[3] = "-"; }
      const game = new Chess(parts.join(" "));
      const targets = [...new Set(game.moves({ verbose: true }).filter(move => move.captured && !move.flags.includes("e")).map(move => move.to))]
        .filter(square => gain(game, square) > 0).sort();
      expect(visionTargets(fen, mode).slice().sort()).toEqual(targets);
    }
  }
});

// The piece to click is not always the side opposite the actual turn.
test.each([
  ["hanging", "w", "Click hanging black pieces", "White can win material."],
  ["hanging", "b", "Click hanging white pieces", "Black can win material."],
  ["threats", "w", "Click threatened white pieces", "Black could win material."],
  ["threats", "b", "Click threatened black pieces", "White could win material."],
  ["undefended", "w", "Click undefended black pieces", "Pieces with no defender."],
  ["undefended", "b", "Click undefended white pieces", "Pieces with no defender."]
])("%s with turn %s identifies the correct target color", (mode, turn, title, hint) => {
  expect(visionInstruction(mode, turn)).toEqual({ title, hint });
});

test("setup exposes all exercise and session choices", () => {
  const view = render(<BoardVision />);
  expect(view.getByRole("radio", { name: /Hanging pieces/ }).checked).toBe(true);
  const undefended = view.getByRole("radio", { name: /Undefended pieces/ });
  fireEvent.click(undefended);
  expect(undefended.checked).toBe(true);
  expect(view.getByRole("radio", { name: "20 positions" }).checked).toBe(true);
  const rush = view.getByRole("radio", { name: "60 second rush" });
  fireEvent.click(rush);
  expect(rush.checked).toBe(true);
  expect(view.getByRole("radio", { name: "20 positions" }).checked).toBe(false);
});

test("daily Board Vision resumes verified remaining positions and does not credit revealed answers", async () => {
  ["a", "b", "c"].forEach(id => recordDailyVisionPosition("member", id));
  const view = render(<MemoryRouter><BoardVision uid="member" daily /></MemoryRouter>);
  confirmVision(3);
  expect(view.getByText(/3\/5 positions/)).toBeTruthy();
  expect(view.queryByRole("radio", { name: "20 positions" })).toBeNull();
  await start(view);
  expect(view.getByText("Position 1")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "a8, empty" }));
  expect(readDailyVision("member").count).toBe(3);
  fireEvent.click(view.getByRole("button", { name: "Show targets" }));
  expect(readDailyVision("member").count).toBe(3);
  expect(view.getByText("Daily 3/5")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Next position" }));
  fireEvent.click(view.getByRole("button", { name: "d4, white knight" }));
  expect(readDailyObjectives("member").vision).not.toBe(true);
  confirmVision(4);
  expect(view.getByText("Daily 4/5")).toBeTruthy();
  act(() => { jest.advanceTimersByTime(220); });
  expect(view.queryByText(/Daily objective complete/)).toBeNull();
});

test("normal practice defaults to five positions for an unfinished signed-in daily objective and saves before leaving", async () => {
  const view = render(<BoardVision uid="member" />);
  expect(view.getByRole("radio", { name: "5 positions" }).checked).toBe(true);
  expect(view.getByRole("radio", { name: "20 positions" })).toBeTruthy();
  await start(view);
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  fireEvent.click(view.getByRole("button", { name: "f5, black pawn" }));
  view.unmount();
  expect(readDailyVision("member").count).toBe(1);
});

test("Rush recommendation preselects one minute and credits an actual completed session", async () => {
  let now = Date.now();
  jest.spyOn(Date, "now").mockImplementation(() => now);
  selectRecommendation("member", "rush");
  const view = render(<MemoryRouter><BoardVision uid="member" recommendation="rush" /></MemoryRouter>);
  expect(view.getByRole("radio", { name: "60 second rush" }).checked).toBe(true);
  await start(view);
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  fireEvent.click(view.getByRole("button", { name: "f5, black pawn" }));
  expect(readRecommendations("member").status).toBe("selected");
  act(() => { jest.advanceTimersByTime(220); });
  now += 60000;
  act(() => { jest.advanceTimersByTime(100); });
  expect(readRecommendations("member").status).toBe("complete");
});

test("only solved positions submit progression evidence, never a skip", async () => {
  const view = render(<BoardVision uid="member" />);
  await start(view);
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  fireEvent.click(view.getByRole("button", { name: "f5, black pawn" }));
  expect(submitVisionProgression).toHaveBeenCalledWith("member", "first", "hanging", ["d5", "f5"]);
  act(() => { jest.advanceTimersByTime(220); });
  fireEvent.click(view.getByRole("button", { name: "Show targets" }));
  expect(submitVisionProgression).toHaveBeenCalledTimes(1);
});

test("ordinary direct entry opens the board and session settings persist across visits", async () => {
  const view = render(<BoardVision directStart />);
  await act(async () => {});
  expect(view.getByRole("heading", { name: "Click hanging black pieces" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Start Board Vision" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Session settings" }));
  expect(view.getByRole("radio", { name: /Hanging pieces/ }).checked).toBe(true);
  expect(view.getByRole("radio", { name: /Undefended pieces/ })).toBeTruthy();
  expect(view.getByRole("radio", { name: /Threat recognition/ })).toBeTruthy();
  fireEvent.click(view.getByRole("radio", { name: "60 second rush" }));
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start new session" })); });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByRole("progressbar", { name: "Time remaining" }).getAttribute("aria-valuenow")).toBe("60");
  view.unmount();
  const again = render(<BoardVision directStart />);
  await act(async () => {});
  expect(again.getByRole("progressbar", { name: "Time remaining" }).getAttribute("aria-valuenow")).toBe("60");
});

test("a queued rush timer cannot update or end an unmounted or replaced Board Vision session", async () => {
  let now = 100000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  const intervals = jest.spyOn(window, "setInterval");
  const clearInterval = jest.spyOn(window, "clearInterval");
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const view = render(<BoardVision directStart />);
    await act(async () => {});
    fireEvent.click(view.getByRole("button", { name: "Session settings" }));
    fireEvent.click(view.getByRole("radio", { name: "60 second rush" }));
    await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start new session" })); });
    const timerIndex = intervals.mock.calls.findIndex(([, delay]) => delay === 100);
    expect(timerIndex).toBeGreaterThanOrEqual(0);
    const tick = intervals.mock.calls[timerIndex][0];
    const timer = intervals.mock.results[timerIndex].value;

    now += 1000;
    fireEvent.click(view.getByRole("button", { name: "Session settings" }));
    await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start new session" })); });
    expect(clearInterval).toHaveBeenCalledWith(timer);
    expect(view.getByRole("progressbar", { name: "Time remaining" }).getAttribute("aria-valuenow")).toBe("60");
    now += 1000;
    act(() => tick());
    expect(view.getByRole("progressbar", { name: "Time remaining" }).getAttribute("aria-valuenow")).toBe("60");

    const replacementIndex = intervals.mock.calls.map(([, delay]) => delay).lastIndexOf(100);
    expect(replacementIndex).toBeGreaterThan(timerIndex);
    const replacementTick = intervals.mock.calls[replacementIndex][0];
    const replacementTimer = intervals.mock.results[replacementIndex].value;
    view.unmount();
    expect(clearInterval).toHaveBeenCalledWith(replacementTimer);

    // Even a callback already queued by the browser must do nothing.
    now += 1000;
    act(() => replacementTick());
    expect(errors.mock.calls.map(args => args.join(" ")).join("\n")).not.toMatch(/state update on an unmounted component/);
  } finally {
    errors.mockRestore();
  }
});

test("daily direct entry opens the remaining positions and ignores ordinary direct-start preferences", async () => {
  localStorage.setItem("chessdrills.training.session.v1.member.vision", JSON.stringify({ mode: "undefended", timed: true }));
  ["a", "b", "c"].forEach(id => recordDailyVisionPosition("member", id));
  const view = render(<MemoryRouter><BoardVision uid="member" directStart daily /></MemoryRouter>);
  await act(async () => {});
  expect(view.getByRole("heading", { name: "Click hanging black pieces" })).toBeTruthy();
  expect(view.getByText("Position 1")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Start Board Vision" })).toBeNull();
  expect(view.queryByRole("progressbar", { name: "Time remaining" })).toBeNull();
});

test.each([false, true])("finishing incomplete direct Board Vision saves results without forcing navigation (daily %j)", async daily => {
  function RouteView() {
    const location = useLocation();
    return location.search ? <BoardVision uid={daily ? "member" : undefined} directStart daily={daily} /> : <h1>Training hub</h1>;
  }
  const view = render(<MemoryRouter initialEntries={[daily ? "/training?mode=vision&daily=1&start=1" : "/training?mode=vision&start=1"]}><RouteView /></MemoryRouter>);
  await act(async () => {});
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  fireEvent.click(view.getByRole("button", { name: "f5, black pawn" }));
  fireEvent.click(view.getByRole("button", { name: "Finish session" }));
  expect(view.queryByRole("heading", { name: "Training hub" })).toBeNull();
  expect(view.getByRole("heading", { name: "Session finished" })).toBeTruthy();
  expect(view.getByRole("link", { name: /Back to Training/ })).toBeTruthy();
  expect(window.localStorage.getItem("chessdrills.boardVision.v1." + (daily ? "member" : "guest"))).toBeTruthy();
});

test("daily entry continues after a reveal at 4/5 and returns only after server confirms 5/5", async () => {
  ["a", "b", "c", "d"].forEach(id => recordDailyVisionPosition("member", id));
  function RouteView() {
    return useLocation().search ? <BoardVision uid="member" directStart daily /> : <h1>Training hub</h1>;
  }
  const view = render(<MemoryRouter initialEntries={["/training?mode=vision&daily=1&start=1"]}><RouteView /></MemoryRouter>);
  await act(async () => {});
  confirmVision(4);
  fireEvent.click(view.getByRole("button", { name: "Show targets" }));
  fireEvent.click(view.getByRole("button", { name: "Next position" }));
  expect(view.getByRole("heading", { name: "Click hanging white pieces" })).toBeTruthy();
  expect(view.getByRole("progressbar", { name: "Daily objective progress" }).getAttribute("aria-valuenow")).toBe("4");
  expect(submitVisionProgression).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "d4, white knight" }));
  expect(submitVisionProgression).toHaveBeenCalledTimes(1);
  expect(view.queryByRole("heading", { name: "Training hub" })).toBeNull();
  confirmVision(5);
  act(() => { jest.advanceTimersByTime(220); });
  expect(view.getByRole("heading", { name: "Training hub" })).toBeTruthy();
});

test("verified final hanging-pieces solve returns to Training through an unbatched finish timer", async () => {
  ["a", "b", "c", "d"].forEach(id => recordDailyVisionPosition("member", id));
  function RouteView() {
    return useLocation().search ? <BoardVision uid="member" directStart daily /> : <h1>Training hub</h1>;
  }
  const view = render(<MemoryRouter initialEntries={["/training?mode=vision&daily=1&start=1"]}><RouteView /></MemoryRouter>);
  confirmVision(4);
  await act(async () => {});
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  fireEvent.click(view.getByRole("button", { name: "f5, black pawn" }));
  expect(submitVisionProgression).toHaveBeenCalledTimes(1);
  expect(view.queryByRole("heading", { name: "Training hub" })).toBeNull();
  confirmVision(5);
  expect(view.getByRole("link", { name: /Daily objective complete.*Back to Training/ })).toBeTruthy();

  // React 16 does not batch timer updates in production. Yield before advancing
  // the timer so the transient render after clearing the active ref is exercised.
  await act(async () => {
    await Promise.resolve();
    jest.advanceTimersByTime(220);
  });

  expect(view.getByRole("heading", { name: "Training hub" })).toBeTruthy();
  expect(window.localStorage.getItem("chessdrills.boardVision.v1.member")).toBeTruthy();
  act(() => { jest.advanceTimersByTime(1200); });
  expect(view.getByRole("heading", { name: "Training hub" })).toBeTruthy();
  expect(submitVisionProgression).toHaveBeenCalledTimes(1);
});

test("verified daily completion never navigates away from ordinary direct practice", async () => {
  function RouteView() {
    return useLocation().search ? <BoardVision uid="member" directStart /> : <h1>Training hub</h1>;
  }
  const view = render(<MemoryRouter initialEntries={["/training?mode=vision&start=1"]}><RouteView /></MemoryRouter>);
  await act(async () => {});
  confirmVision(4);
  fireEvent.click(view.getByRole("button", { name: "d5, black knight" }));
  fireEvent.click(view.getByRole("button", { name: "f5, black pawn" }));
  confirmVision(5);
  act(() => { jest.advanceTimersByTime(220); });
  expect(view.getByRole("heading", { name: "Click hanging white pieces" })).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Training hub" })).toBeNull();
});

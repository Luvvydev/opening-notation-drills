import { onSnapshot } from "firebase/firestore";
import { trainingDate } from "../training/trainingClock";
import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import PatternTraining from "./PatternTraining";
import { recordDailyPatternPosition, readDailyPatterns, readDailyObjectives } from "../training/dailyObjectives";
import { submitPracticeProgression } from "../training/progressionClient";
jest.mock("../training/progressionClient", () => ({ submitPracticeProgression: jest.fn() }));

jest.mock("../firebase", () => ({ db: {} }));
jest.mock("firebase/firestore", () => ({ doc: jest.fn(), onSnapshot: jest.fn(() => () => {}) }));
let mockBoard;
jest.mock("chessboardjsx", () => (props) => { mockBoard = props; return <div>Pattern board</div>; });
jest.mock("./EvaluationBar", () => ({
  LiveEvaluationBar: ({ orientation }) => <div role="progressbar" aria-label="White position evaluation" data-orientation={orientation} />
}));
jest.mock("../data/patternPuzzleIndex", () => ({ PATTERN_LEVEL_THEMES: { 500: ["fork"] } }));
jest.mock("../data/patternPuzzles", () => ({
  500: [["fixture", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e2e4 e7e5 g1f3 b8c6", 530, ["fork"]]]
}));

beforeEach(() => {
  window.localStorage.clear();
  submitPracticeProgression.mockClear();
  jest.spyOn(HTMLMediaElement.prototype, "play").mockClear().mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockClear().mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("a live pattern session applies the setup and opponent moves, saves clean accuracy, and flips the view", async () => {
  const view = render(<MemoryRouter><PatternTraining uid="player" /></MemoryRouter>);
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start practice" })); });
  expect(view.getByText("Black to move")).toBeTruthy();
  expect(mockBoard.position.split(" ")[1]).toBe("b");
  expect(mockBoard.orientation).toBe("black");
  expect(view.getByRole("button", { name: "Skip puzzle" })).toBeTruthy();
  const options = view.getByText("Options").closest("details");
  expect(options.open).toBe(false);
  expect(view.getByText("Find the best move.")).toBeTruthy();
  expect(view.queryByText(/Solution e5/)).toBeNull();
  options.open = true;
  fireEvent.click(view.getByRole("button", { name: "Auto next: On" }));
  fireEvent.click(view.getByRole("button", { name: "Flip board" }));
  expect(mockBoard.orientation).toBe("white");
  act(() => mockBoard.onDrop({ sourceSquare: "e7", targetSquare: "e5" }));
  expect(mockBoard.arePiecesDraggable).toBe(false);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
  expect(mockBoard.position.split(" ")[1]).toBe("b");
  expect(mockBoard.arePiecesDraggable).toBe(true);
  act(() => mockBoard.onDrop({ sourceSquare: "b8", targetSquare: "c6" }));
  expect(submitPracticeProgression).toHaveBeenCalledWith("player", expect.objectContaining({ category: "pattern", id: "fixture", moves: ["e7e5", "b8c6"], recommendation: null }));
  expect(view.getByText("Correct")).toBeTruthy();
  expect(view.container.querySelector(".training-celebration")).toBeTruthy();
  expect(HTMLMediaElement.prototype.play.mock.instances.map((audio) => audio.getAttribute("src"))).toEqual([
    "/sounds/move-self.mp3", "/sounds/move-opponent.mp3", "/sounds/move-self.mp3"
  ]);
  expect(view.getByRole("button", { name: "Next puzzle (arrow)" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Next puzzle" }));
  expect(view.getByText("1 of 1 solved on the first try without a hint")).toBeTruthy();
  expect(JSON.parse(window.localStorage.getItem("chessdrills.pattern.player")).days).toBe(1);
});

test("a reveal stays assisted even when the player finishes on a replay", async () => {
  const view = render(<MemoryRouter><PatternTraining uid="player" /></MemoryRouter>);
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start practice" })); });
  fireEvent.click(view.getByRole("button", { name: "Hint" }));
  expect(Object.keys(mockBoard.squareStyles)).toEqual(["e7"]);
  fireEvent.click(view.getByRole("button", { name: "Show answer" }));
  expect(view.getByText("Solution e5 Nf3 Nc6")).toBeTruthy();
  expect(view.container.querySelector(".training-celebration")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(mockBoard.arePiecesDraggable).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Finish session" }));
  expect(view.getByText("0 of 1 solved on the first try without a hint")).toBeTruthy();
  expect(submitPracticeProgression).not.toHaveBeenCalled();
});

test("Stockfish is optional, left of the board, and remembers the choice", async () => {
  const view = render(<MemoryRouter><PatternTraining uid="player" /></MemoryRouter>);
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start practice" })); });
  view.getByText("Options").closest("details").open = true;
  const toggle = view.getByRole("button", { name: "Stockfish bar" });
  expect(view.queryByRole("progressbar", { name: "White position evaluation" })).toBeNull();
  fireEvent.click(toggle);
  const rail = view.getByRole("progressbar", { name: "White position evaluation" });
  expect(rail.nextElementSibling.className).toBe("training-board-frame");
  expect(rail.getAttribute("data-orientation")).toBe("black");
  fireEvent.click(view.getByRole("button", { name: "Flip board" }));
  expect(rail.getAttribute("data-orientation")).toBe("white");
  fireEvent.click(view.getByRole("button", { name: "Finish session" }));
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start practice" })); });
  view.getByText("Options").closest("details").open = true;
  expect(view.getByRole("button", { name: "Stockfish bar" }).getAttribute("aria-pressed")).toBe("true");
});

test("the guide is visible on setup without autoplay or an animated preview", async () => {
  const view = render(<MemoryRouter><PatternTraining uid="player" /></MemoryRouter>);
  const video = view.getByLabelText("How to train pattern recognition");
  expect(video.querySelector("source").src).toContain("pattern-recognition-guide.mp4");
  expect(video.controls).toBe(true);
  expect(video.autoplay).toBe(false);
  expect(video.getAttribute("preload")).toBe("none");
  expect(video.getAttribute("poster")).toContain("pattern-recognition-guide-poster.jpg");
  expect(view.container.querySelector(".pattern-guide img")).toBeNull();
  expect(view.queryByRole("button", { name: "Watch the guide" })).toBeNull();
  expect(view.queryByText("All training lessons")).toBeNull();
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start practice" })); });
  expect(view.queryByLabelText("How to train pattern recognition")).toBeNull();
});


test("the fifth distinct daily puzzle is credited immediately without finishing the session", async () => {
  ["a", "b", "c", "d"].forEach(id => recordDailyPatternPosition("player", id));
  const view = render(<MemoryRouter><PatternTraining uid="player" /></MemoryRouter>);
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start practice" })); });
  act(() => mockBoard.onDrop({ sourceSquare: "e7", targetSquare: "e5" }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  act(() => mockBoard.onDrop({ sourceSquare: "b8", targetSquare: "c6" }));
  expect(readDailyPatterns("player").count).toBe(5);
  expect(readDailyObjectives("player").tactics).toBe(true);
  expect(view.getByRole("link", { name: /Daily progress recorded.*Back to Training/ })).toBeTruthy();
  view.unmount();
  expect(readDailyPatterns("player").count).toBe(5);
});

test("ordinary direct entry loads a puzzle, allows new session settings and remembers them", async () => {
  const view = render(<MemoryRouter><PatternTraining uid="player" directStart /></MemoryRouter>);
  await act(async () => {});
  expect(view.getByText("Black to move")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Start practice" })).toBeNull();
  expect(view.getByRole("timer").textContent).toBe("20:00");
  expect(view.getByText("Options").closest("details").open).toBe(false);
  fireEvent.click(view.getByRole("button", { name: "Session settings" }));
  fireEvent.change(view.getByLabelText("Session length"), { target: { value: "5" } });
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Start new session" })); });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByRole("timer").textContent).toBe("5:00");
  view.unmount();
  const again = render(<MemoryRouter><PatternTraining uid="player" directStart /></MemoryRouter>);
  await act(async () => {});
  expect(again.getByRole("timer").textContent).toBe("5:00");
});

test("finishing ordinary direct Pattern Recognition shows results without forcing navigation", async () => {
  function RouteView() {
    const location = useLocation();
    return location.search ? <PatternTraining uid="player" directStart /> : <h1>Training hub</h1>;
  }
  const view = render(<MemoryRouter initialEntries={["/training?mode=patterns&start=1"]}><RouteView /></MemoryRouter>);
  await act(async () => {});
  fireEvent.click(view.getByRole("button", { name: "Show answer" }));
  fireEvent.click(view.getByRole("button", { name: "Finish session" }));
  expect(view.queryByRole("heading", { name: "Training hub" })).toBeNull();
  expect(view.getByText("Session complete")).toBeTruthy();
  expect(view.getByRole("link", { name: /Back to Training/ })).toBeTruthy();
});

test("daily Pattern Recognition has no timer and returns only after verified completion", async () => {
  function RouteView() {
    return useLocation().search ? <PatternTraining uid="player" directStart daily /> : <h1>Training hub</h1>;
  }
  const view = render(<MemoryRouter initialEntries={["/training?mode=patterns&daily=1&start=1"]}><RouteView /></MemoryRouter>);
  await act(async () => {});
  const confirm = (n) => act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2]({
    metadata: { fromCache: false, hasPendingWrites: false },
    data: () => ({ trainingDay: { day: trainingDate("player"), patternCount: n, tactics: n === 5 } })
  }));
  confirm(4);
  expect(view.getByRole("progressbar", { name: "Daily objective progress" }).getAttribute("aria-valuenow")).toBe("4");
  expect(view.queryByRole("timer")).toBeNull();
  expect(view.queryByRole("heading", { name: "Training hub" })).toBeNull();
  confirm(5);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)); });
  expect(view.getByRole("heading", { name: "Training hub" })).toBeTruthy();
});


test("a queued board resize after returning to Training cannot read a detached board", async () => {
  const originalObserver = window.ResizeObserver;
  let resizeBoard;
  window.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(element) {
      if (element.classList.contains("training-board-frame")) resizeBoard = this.callback;
    }
    disconnect() {}
  };
  try {
    const view = render(<MemoryRouter><PatternTraining uid="player" directStart /></MemoryRouter>);
    await act(async () => {});
    expect(typeof resizeBoard).toBe("function");
    view.unmount();
    expect(() => act(() => resizeBoard([]))).not.toThrow();
  } finally {
    window.ResizeObserver = originalObserver;
  }
});

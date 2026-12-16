import React from "react";
import { OpeningTrainer } from "./OpeningTrainer";
import { OPENING_SETS } from "../openings/openingCatalog";
jest.mock("../firebase", () => ({ db: {} }));
jest.mock("../utils/trackEvent", () => ({ trackEvent: jest.fn() }));
function trainer(opening, member = false, mockReset = true) {
  const history = { replace: jest.fn() };
  const instance = new OpeningTrainer({ location: { search: "?opening=" + opening }, history,
    membershipActive: member, isMember: member, user: member ? { uid: "member" } : null });
  instance.setState = (change, done) => {
    instance.state = { ...instance.state, ...(typeof change === "function" ? change(instance.state) : change) };
    if (done) done();
  };
  if (mockReset) instance.resetLine = jest.fn();
  return instance;
}
beforeEach(() => localStorage.clear());
test("an old completion counter cannot block free Learn or any catalog opening", () => {
  localStorage.setItem("chessdrills_free_drills_v1", JSON.stringify({ london: 99 }));
  const value = trainer("london");
  expect(value.enforceLearnGate()).toBe(false);
  Object.keys(OPENING_SETS).forEach((key) => expect(value.isOpeningLocked(key)).toBe(false));
  expect(value.props.history.replace).not.toHaveBeenCalled();
});
test.each(["london", "sicilian"])("%s samples remain the same five lines on repeated practice", (opening) => {
  const value = trainer(opening);
  value.setGameMode("practice");
  const allowed = value.getLines().map((line) => line.id);
  expect(allowed.length).toBe(5);
  for (let i = 0; i < 20; i += 1) {
    value.startPracticeLine({ reason: "next_button" });
    expect(allowed).toContain(value.state.lineId);
  }
  value.setGameMode("drill");
  expect(value.getLines().map((line) => line.id)).toEqual(allowed);
  expect(allowed).toContain(value.state.lineId);
});
test("other courses keep free Learn and show a dismissible paid-mode gate", () => {
  const value = trainer("english");
  expect(value.getLines().length).toBeGreaterThan(0);
  value.setGameMode("practice");
  expect(value.state.gameMode).toBe("learn");
  expect(value.state.memberGateOpen).toBe(true);
  expect(value.props.history.replace).not.toHaveBeenCalled();
});
test("Premium and trial effective access gets every line", () => {
  const value = trainer("london", true);
  value.setGameMode("practice");
  expect(value.getLines().length).toBe(OPENING_SETS.london.lines.length);
});


test.each(Object.keys(OPENING_SETS))("%s initializes each line on the player's turn without animating the first move", (opening) => {
  const value = trainer(opening, true, false);
  value.bumpSeenForMode = jest.fn();
  value.animateOpeningMove = jest.fn();
  value.onCompletedLine = jest.fn();
  const lines = value.getLines();
  expect(lines.length).toBeGreaterThan(0);
  lines.forEach((line) => {
    value.state.lineId = line.id;
    value.resetLine(false);
    expect(value.state.fen).toBe(value.game.fen());
    expect(value.state.viewFen).toBe(value.state.fen);
    expect(value.state.viewIndex).toBe(value.state.stepIndex);
    expect(value.game.turn() === value.getPlayerColor() || value.state.completed).toBe(true);
  });
  expect(value.animateOpeningMove).not.toHaveBeenCalled();
});

function puzzleElements(element) {
  if (!React.isValidElement(element)) return [];
  return [element, ...React.Children.toArray(element.props.children).flatMap(puzzleElements)];
}

test("desktop opening puzzles use the same board measurement, grid, and sidebar height as Learn", () => {
  const value = trainer("london");
  value.state = { ...value.state, isMobile: false, gameMode: "puzzles", boardSize: 700, trainingBoardMaxSize: 620, puzzleBoardMaxSize: 900, puzzlePackSize: 80 };
  const elements = puzzleElements(value.renderPuzzleMode());
  const grid = elements.find(element => element.props.className === "ot-main ot-puzzle-workspace");
  const board = elements.find(element => element.props.id === "opening-puzzle-board");
  const side = elements.find(element => element.props.className === "ot-side");
  expect(grid.props.style["--ot-preferred-board-width"]).toBe("700px");
  expect(grid.props.children[0].ref).toBe(value.setTrainingBoardElement);
  expect(board.props.width).toBe(value.getTrainingBoardWidth());
  expect(board.props.width).toBe(592);
  expect(side.props.style["--ot-rendered-board-size"]).toBe("592px");
  expect(elements.some(element => element.props.className === "ot-board-head")).toBe(true);
  expect(elements.some(element => element.props.className === "ot-top-line")).toBe(true);
});

test.each([false, true])("puzzle loading and empty states show no developer setup instructions (mobile: %s)", (isMobile) => {
  const value = trainer("london");
  value.state = { ...value.state, isMobile, gameMode: "puzzles", puzzlePackSize: 0, puzzleDataState: "loading" };
  let elements = puzzleElements(value.renderPuzzleMode());
  let empty = elements.find(element => element.props.className === "ot-puzzle-empty-title");
  expect(empty.props.children).toBe("Loading puzzles…");
  expect(elements.some(element => element.type === "code")).toBe(false);
  value.state.puzzleDataState = "";
  elements = puzzleElements(value.renderPuzzleMode());
  empty = elements.find(element => element.props.className === "ot-puzzle-empty-title");
  expect(empty.props.children).toBe("No puzzles available for this opening.");
  expect(elements.find(element => element.props.className === "ot-puzzle-empty-copy").props.children).toBe("Choose another opening or try again later.");
});

test("desktop puzzles share the opening coach panel, mode cards and control dock", () => {
  const value = trainer("london", true);
  value.state = { ...value.state, isMobile: false, gameMode: "puzzles", puzzlePackSize: 80, puzzleIndex: 3, puzzleRating: 1259, puzzleMistakes: 2, userHasPlayedThisLine: true };
  const elements = puzzleElements(value.renderPuzzleMode());
  const body = elements.find(element => element.props.className === "ot-panel-body");
  expect(body.props.children.map(child => child.props.className)).toEqual(["ot-coach", "ot-mode-panel", "ot-dock"]);
  expect(elements.find(element => element.props.className === "ot-mini-count").props.children.join("")).toBe("4/80");
  expect(elements.filter(element => element.props.className === "ot-drill-value").map(element => element.props.children)).toEqual([1259, 2]);
  const modes = elements.find(element => element.props.className === "ot-mode-panel");
  expect(modes.props.children).toHaveLength(4);
  expect(modes.props.children[3].props.className).toBe("ot-mode-card active");
  const buttons = elements.filter(element => element.type === "button");
  expect(buttons.find(button => button.props["aria-label"] === "Hint").props.onClick).toBe(value.onPuzzleHintOrSolve);
  expect(buttons.find(button => button.props["aria-label"] === "Retry").props.onClick).toBe(value.retryPuzzle);
  expect(buttons.find(button => button.props["aria-label"] === "Previous puzzle").props.onClick).toBe(value.prevPuzzle);
  expect(buttons.find(button => button.props["aria-label"] === "Next puzzle").props.onClick).toBe(value.nextPuzzle);
  expect(buttons.find(button => button.props.children === "Reset progress").props.onClick).toBe(value.resetPuzzleProgress);
});

const startPuzzleFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
function puzzleTrainer(solution = ["e2e4", "e7e5", "g1f3"]) {
  const value = trainer("london", true);
  value.state = {
    ...value.state, gameMode: "puzzles", puzzlePackSize: 80, puzzleFen: startPuzzleFen,
    puzzlePlayerColor: "w", puzzleSolution: solution, puzzleMoveIndex: 0,
    settings: { ...value.state.settings, showConfetti: true }
  };
  value.playSfx = jest.fn();
  value.nextPuzzle = jest.fn();
  return value;
}

test("wrong puzzle attempts can be repeated immediately without resetting the position or mistake count", () => {
  jest.useFakeTimers();
  const value = puzzleTrainer();
  try {
    value.onPuzzleDrop({ sourceSquare: "d2", targetSquare: "d4", piece: "wP" });
    expect(value.state.puzzleWrongAttempt.to).toBe("d4");
    expect(value.state.puzzleFen).toBe(startPuzzleFen);
    expect(value.state.puzzleMoveIndex).toBe(0);
    const board = puzzleElements(value.renderPuzzleMode()).find(element => element.props.id === "opening-puzzle-board");
    expect(board.props.allowDrag({ piece: "wP" })).toBe(true);
    value.onPuzzleDrop({ sourceSquare: "c2", targetSquare: "c4", piece: "wP" });
    expect(value.state.puzzleMistakes).toBe(2);
    expect(value.state.puzzleWrongAttempt.to).toBe("c4");
    jest.advanceTimersByTime(550);
    expect(value.state.puzzleWrongAttempt).toBeNull();
    expect(value.state.puzzleFen).toBe(startPuzzleFen);
    expect(value.state.puzzleMistakes).toBe(2);
    value.onPuzzleDrop({ sourceSquare: "d2", targetSquare: "d4", piece: "wP" });
    value.onPuzzleHintOrSolve();
    expect(value.state.puzzleHintArmed).toBe(true);
    expect(value.state.puzzleWrongAttempt).toBeNull();
  } finally { value.cancelPuzzlePlayback(); jest.useRealTimers(); }
});

test("correct click moves and opponent replies glide with separate sounds; solved puzzle celebrates and advances", () => {
  jest.useFakeTimers();
  const value = puzzleTrainer();
  value.animateOpeningMove = jest.fn((move, onLand) => onLand());
  try {
    value.onPuzzleSquareClick("e2");
    value.onPuzzleSquareClick("e4");
    expect(value.animateOpeningMove.mock.calls[0][0]).toMatchObject({ from: "e2", to: "e4" });
    expect(value.state.puzzleMovePending).toBe(true);
    value.onPuzzleDrop({ sourceSquare: "g1", targetSquare: "f3", piece: "wN" });
    expect(value.state.puzzleSolved).toBe(false);
    jest.advanceTimersByTime(70);
    expect(value.animateOpeningMove.mock.calls[1][0]).toMatchObject({ from: "e7", to: "e5" });
    expect(value.state.puzzleMoveIndex).toBe(2);
    expect(value.state.puzzleMovePending).toBe(false);
    expect(value.state.puzzleLastMove).toEqual({ from: "e7", to: "e5" });
    expect(value.playSfx.mock.calls).toEqual([["moveSelf"], ["moveOpponent"]]);
    const afterReply = value.state.puzzleFen;
    value.onPuzzleDrop({ sourceSquare: "d2", targetSquare: "d4", piece: "wP" });
    expect(value.state.puzzleFen).toBe(afterReply);
    expect(value.state.puzzleMoveIndex).toBe(2);
    value.onPuzzleDrop({ sourceSquare: "g1", targetSquare: "f3", piece: "wN" });
    expect(value.animateOpeningMove).toHaveBeenCalledTimes(2); // dragged piece already landed
    expect(value.state.puzzleSolved).toBe(true);
    expect(value.state.puzzleMistakes).toBe(1);
    expect(value.state.confettiActive).toBe(true);
    expect(value.playSfx.mock.calls.slice(-1)[0]).toEqual(["moveSelf"]);
    jest.advanceTimersByTime(1199);
    expect(value.nextPuzzle).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(value.nextPuzzle).toHaveBeenCalledTimes(1);
  } finally { value.cancelPuzzlePlayback(); jest.useRealTimers(); }
});

test.each([false, true])("puzzles mount the existing animated board ref and celebration (mobile: %s)", isMobile => {
  const value = puzzleTrainer();
  value.state = { ...value.state, isMobile, puzzleSolved: true, confettiActive: true };
  const elements = puzzleElements(value.renderPuzzleMode());
  const inner = elements.find(element => element.props.className && element.props.className.includes("hint-motion-board"));
  expect(inner.ref).toBe(value._openingBoardRef);
  expect(elements.some(element => element.props.active === true && element.type.name === "OpeningTrainerConfetti")).toBe(true);
});

test("puzzle navigation cancels a pending reply and stale celebration", () => {
  jest.useFakeTimers();
  const value = puzzleTrainer();
  value._openingPuzzleCatalog = { getOpeningPuzzlePack: () => [] };
  try {
    value.onPuzzleDrop({ sourceSquare: "e2", targetSquare: "e4", piece: "wP" });
    expect(value.state.puzzleMovePending).toBe(true);
    value.loadPuzzleForOpening("london");
    jest.runOnlyPendingTimers();
    expect(value.state.puzzleMovePending).toBe(false);
    expect(value.state.puzzleFen).toBe("start");
    expect(value.playSfx.mock.calls).toEqual([["moveSelf"]]);
    expect(value.nextPuzzle).not.toHaveBeenCalled();
  } finally { value.cancelPuzzlePlayback(); jest.useRealTimers(); }
});

test("solved puzzles respect the saved confetti preference", () => {
  jest.useFakeTimers();
  const value = puzzleTrainer(["e2e4"]);
  value.state.settings.showConfetti = false;
  try {
    value.onPuzzleDrop({ sourceSquare: "e2", targetSquare: "e4", piece: "wP" });
    expect(value.state.puzzleSolved).toBe(true);
    expect(value.state.confettiActive).toBe(false);
    jest.advanceTimersByTime(450);
    expect(value.nextPuzzle).toHaveBeenCalledTimes(1);
  } finally { value.cancelPuzzlePlayback(); jest.useRealTimers(); }
});

test("leaving a solved puzzle cancels automatic advancement", () => {
  jest.useFakeTimers();
  const value = puzzleTrainer(["e2e4"]);
  try {
    value.onPuzzleDrop({ sourceSquare: "e2", targetSquare: "e4", piece: "wP" });
    const previous = { ...value.state };
    expect(previous.confettiActive).toBe(true);
    value.state = { ...value.state, gameMode: "learn" };
    value.componentDidUpdate(value.props, previous);
    jest.advanceTimersByTime(1500);
    expect(value.state.confettiActive).toBe(false);
    expect(value.nextPuzzle).not.toHaveBeenCalled();
  } finally { value.cancelPuzzlePlayback(); jest.useRealTimers(); }
});

test("reduced motion keeps solved feedback without confetti", () => {
  jest.useFakeTimers();
  const value = puzzleTrainer(["e2e4"]);
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = jest.fn(() => ({ matches: true }));
  try {
    value.onPuzzleDrop({ sourceSquare: "e2", targetSquare: "e4", piece: "wP" });
    expect(value.state.puzzleSolved).toBe(true);
    expect(value.state.confettiActive).toBe(false);
    expect(value.state.puzzleStatus).toBe("Solved.");
  } finally {
    window.matchMedia = originalMatchMedia;
    value.cancelPuzzlePlayback();
    jest.useRealTimers();
  }
});

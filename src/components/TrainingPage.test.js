import { onSnapshot } from "firebase/firestore";
import { trainingDate } from "../training/trainingClock";
import React from "react";
import { act, fireEvent, render, waitForElement, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { hasDueTraining, loadDueTraining, loadTrainingHistory, TRAINING_POSITIONS_ADDED, trainingRequest } from "../training/workspace";
import { createReviewWorkerHandle, disposeReviewWorkerHandle, sendCommandsToWorker } from "../review/stockfishWorker";
import TrainingPage from "./TrainingPage";
import { submitPracticeProgression } from "../training/progressionClient";
jest.mock("../training/progressionClient", () => ({ submitPracticeProgression: jest.fn(), submitVisionProgression: jest.fn(), startRushProgression: jest.fn(), finishRushProgression: jest.fn() }));
import { readRecommendations, selectRecommendation } from "../training/recommendations";
import { readDailyObjectives, readDailyMistakes, recordDailyObjective } from "../training/dailyObjectives";
jest.mock("../auth/AuthProvider", () => ({ useAuth: jest.fn() }));
jest.mock("../utils/trackEvent", () => ({ trackEvent: jest.fn() }));
jest.mock("../training/workspace", () => {
  const actual = jest.requireActual("../training/workspace");
  return { ...actual, hasDueTraining: jest.fn(), loadDueTraining: jest.fn(), loadTrainingHistory: jest.fn(), trainingRequest: jest.fn() };
});
jest.mock("../firebase", () => ({ functions: {}, db: {} }));
jest.mock("firebase/firestore", () => ({
  ...jest.requireActual("firebase/firestore"),
  doc: jest.fn(),
  onSnapshot: jest.fn(() => () => {})
}));
jest.mock("../review/stockfishWorker", () => ({
  ...jest.requireActual("../review/stockfishWorker"),
  createReviewWorkerHandle: jest.fn(),
  disposeReviewWorkerHandle: jest.fn(),
  sendCommandsToWorker: jest.fn()
}));
let mockBoard;
let mockMistakesPreview;
const mockPreviews = {};
jest.mock("chessboardjsx", () => (props) => { mockBoard = props; if (props.id) mockPreviews[props.id] = props; if (props.id === "mistakes-hub-preview") mockMistakesPreview = props; return <div>Saved board</div>; });
const confirmDaily = () => act(() => onSnapshot.mock.calls[onSnapshot.mock.calls.length - 1][2]({ metadata: { fromCache: false, hasPendingWrites: false }, data: () => ({ trainingDay: { day: trainingDate("member"), vision: 5, opening: true, tactics: true, patternCount: 5, dailyAwarded: true } }) }));
const item = { id: "a".repeat(64), fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  bestMove: "e2e4", theme: "Missed stronger move", attempts: 0, successes: 0, dueAtMs: 1 };
beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  jest.spyOn(HTMLMediaElement.prototype, "play").mockClear().mockImplementation(() => Promise.resolve());
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockClear().mockImplementation(() => {});
  trainingRequest.mockReset();
  createReviewWorkerHandle.mockResolvedValue({ worker: { postMessage: jest.fn() } });
  sendCommandsToWorker.mockReset().mockResolvedValue(["info depth 12 score cp 120 pv e2e4", "bestmove e2e4"]);
  hasDueTraining.mockReset().mockResolvedValue(true);
  loadDueTraining.mockReset();
  loadTrainingHistory.mockReset();
  useAuth.mockReturnValue({ user: { uid: "member" }, userDoc: {}, membershipActive: true });
  loadDueTraining.mockResolvedValue([item]);
  loadTrainingHistory.mockResolvedValue([]);
  trainingRequest.mockResolvedValue({ ok: true });
});
test("guests see the paid offer while review stays available without signup", () => {
  useAuth.mockReturnValue({ user: null, membershipActive: false });
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  expect(screen.getByRole("heading", { name: "Pattern Recognition" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Personalized Training" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Watch the guide" }).getAttribute("href")).toBe("/training?mode=patterns");
  expect(screen.getByRole("link", { name: "Review a game free" }).getAttribute("href")).toBe("/my-games");
  expect(screen.queryByRole("button", { name: "Try a puzzle" })).toBeNull();
  expect(screen.getByRole("link", { name: "See Premium plans" }).getAttribute("href")).toBe("/about");
  expect(screen.container.querySelector('.training-track-patterns .training-pattern-preview')).toBeTruthy();
  expect(screen.getByRole("img", { name: "Example Game Review position with the missed move marked." })).toBeTruthy();
  expect(mockMistakesPreview.lightSquareStyle.backgroundColor).toBe("#EEEED2");
  expect(mockMistakesPreview.darkSquareStyle.backgroundColor).toBe("#769656");
  expect(mockMistakesPreview.arePiecesDraggable).toBe(false);
  expect(loadDueTraining).not.toHaveBeenCalled();
  expect(loadTrainingHistory).not.toHaveBeenCalled();
  expect(trainingRequest).not.toHaveBeenCalled();
});
test.each([false, true])("all training previews follow saved appearance and account sync (premium %j)", async membershipActive => {
  useAuth.mockReturnValue({ user: { uid: "member" }, userDoc: {}, membershipActive });
  localStorage.setItem("notation_trainer_opening_settings_v1", JSON.stringify({ boardTheme: "purpleblack", pieceTheme: "alpha" }));
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.container.querySelector(".vision-hub-preview .vision-preview"));
  const ids = ["vision-hub-preview", "pattern-hub-preview", "mistakes-hub-preview", "daily-objectives-art-preview"];
  ids.forEach(id => {
    expect(mockPreviews[id].darkSquareStyle.backgroundColor).toBe("#3A2C6E");
    expect(mockPreviews[id].pieceTheme).toContain("alpha");
  });
  act(() => {
    localStorage.setItem("notation_trainer_opening_settings_v1", JSON.stringify({ boardTheme: "darkblue", pieceTheme: "default" }));
    window.dispatchEvent(new Event("account:synced"));
  });
  ids.forEach(id => {
    expect(mockPreviews[id].darkSquareStyle.backgroundColor).toBe("#3a6ea5");
    expect(mockPreviews[id].pieceTheme).toBeUndefined();
  });
});

test.each([null, { uid: "free" }])("visitors without Premium can watch the guide but cannot start practice (%j)", async (user) => {
  useAuth.mockReturnValue({ user, membershipActive: false });
  const screen = render(<MemoryRouter initialEntries={["/training?mode=patterns"]}><TrainingPage /></MemoryRouter>);
  const video = await waitForElement(() => screen.getByLabelText("How to train pattern recognition"));
  expect(screen.queryByRole("button", { name: "Start practice" })).toBeNull();
  expect(screen.getByLabelText("Difficulty").disabled).toBe(true);
  expect(screen.getByRole("link", { name: "Unlock practice with Premium" }).getAttribute("href")).toBe("/about");
  expect(video.querySelector("source").src).toContain("pattern-recognition-guide.mp4");
  expect(video.controls).toBe(true);
  expect(video.autoplay).toBe(false);
  expect(trainingRequest).not.toHaveBeenCalled();
});
test("a correct saved move records an attempt and updates progress", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByRole("heading", { name: "White to move" }));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(screen.getByText("Correct")).toBeTruthy();
  const saved = trainingRequest.mock.calls.find(([data]) => data.action === "attempt")[0];
  expect(saved).toMatchObject({ correct: true, move: "e2e4" });
  expect(submitPracticeProgression).toHaveBeenCalledWith("member", {
    category: "saved_mistake", id: item.id, moves: ["e2e4"], attemptId: saved.attemptId, recommendation: null
  });
  expect(screen.getByRole("progressbar", { name: "Session progress" }).getAttribute("aria-valuenow")).toBe("1");
  expect(readDailyObjectives("member").tactics).toBe(true);
  expect(readDailyMistakes("member").count).toBe(1);
});
test("revealing a move records a failed attempt", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByRole("heading", { name: "White to move" }));
  await act(async () => { fireEvent.click(screen.getByText("Show answer")); });
  expect(trainingRequest.mock.calls.find(([data]) => data.action === "attempt")[0].correct).toBe(false);
  expect(submitPracticeProgression).not.toHaveBeenCalled();
  expect(readDailyObjectives("member").tactics).toBeUndefined();
  expect(readDailyMistakes("member").count).toBe(1);
});
test("expired accounts cannot enable saved puzzle writes", async () => {
  useAuth.mockReturnValue({ user: { uid: "expired" }, userDoc: {}, membershipActive: false });
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  expect(screen.getByRole("link", { name: "Unlock Premium training" }).getAttribute("href")).toBe("/about");
  expect(screen.queryByRole("button", { name: "Try a puzzle" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show answer" })).toBeNull();
  expect(screen.queryByText("Review history & weaknesses")).toBeNull();
  expect(loadTrainingHistory).not.toHaveBeenCalled();
  expect(loadDueTraining).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Next puzzle" })).toBeNull();
  expect(trainingRequest).not.toHaveBeenCalled();
});

test("new members see one useful starter panel instead of empty statistics and history", async () => {
  loadDueTraining.mockResolvedValue([]);
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByRole("heading", { name: "No puzzles due" }));
  expect(screen.queryByLabelText("Training progress")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Recurring weaknesses" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Review history & weaknesses" })).toBeNull();
  expect(screen.queryByText(/Stored limits:/)).toBeNull();
  expect(screen.getAllByRole("link", { name: /Review a game/ }).length).toBeGreaterThan(0);
});


test("revealed solutions keep an arrow and remove every reveal action", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  await act(async () => { fireEvent.click(screen.getByText("Show answer")); });
  expect(screen.getByRole("img", { name: "Solution move e2e4" })).toBeTruthy();
  expect(screen.queryByText("Show answer")).toBeNull();
  expect(screen.queryByText("Show solution")).toBeNull();
  expect(screen.container.querySelector(".training-celebration")).toBeNull();
  expect(mockBoard.arePiecesDraggable).toBe(false);
});

test("a wrong move can reveal the solution without recording another attempt", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "d2", targetSquare: "d4" }); });
  expect(screen.getByRole("img", { name: "Your move d2d4" })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByText("Show solution")); });
  expect(screen.getByRole("img", { name: "Solution move e2e4" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "Your move d2d4" })).toBeTruthy();
  expect(screen.queryByText("Show solution")).toBeNull();
  expect(trainingRequest.mock.calls.filter(([data]) => data.action === "attempt")).toHaveLength(1);
});

test("board, pieces, sounds and confetti respect existing preferences", async () => {
  window.localStorage.setItem("notation_trainer_opening_settings_v1", JSON.stringify({ boardTheme: "darkblue", pieceTheme: "alpha", playSounds: false, showConfetti: false }));
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  expect(mockBoard.darkSquareStyle.backgroundColor).toBe("#3a6ea5");
  expect(mockBoard.pieceTheme).toContain("alpha");
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  expect(screen.container.querySelector(".training-celebration")).toBeNull();
  expect(screen.getByRole("progressbar", { name: "Session progress" }).getAttribute("aria-valuenow")).toBe("1");
});

test("a clean saved session celebrates once and plays move feedback", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  expect(screen.container.querySelector(".training-celebration")).toBeTruthy();
  fireEvent.click(screen.getByText("Finish session"));
  expect(screen.getByRole("heading", { name: "Session complete" })).toBeTruthy();
  expect(screen.getByText("1 of 1 correct on the first try")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Done" }).getAttribute("href")).toBe("/training");
  expect(screen.getByRole("link", { name: "View my progress" }).getAttribute("href")).toBe("/profile");
});

test("duplicate saves finish the card without inflating success or celebrating", async () => {
  trainingRequest.mockResolvedValue({ duplicate: true });
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(screen.getByText("Already recorded")).toBeTruthy();
  expect(screen.queryByText(/Success ·/)).toBeNull();
  expect(screen.getByRole("progressbar", { name: "Session progress" }).getAttribute("aria-valuenow")).toBe("1");
  expect(screen.container.querySelector(".training-celebration")).toBeNull();
});

test("a failed save retries the same attempt and completes progress only after success", async () => {
  let attempts = 0;
  trainingRequest.mockImplementation(() => ++attempts === 1 ? Promise.reject(new Error("offline")) : Promise.resolve({ ok: true }));
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  await act(async () => { fireEvent.click(screen.getByText("Show answer")); });
  expect(screen.getByRole("progressbar", { name: "Session progress" }).getAttribute("aria-valuenow")).toBe("0");
  await act(async () => { fireEvent.click(screen.getByText("Retry saving attempt")); });
  const requests = trainingRequest.mock.calls.filter(([data]) => data.action === "attempt");
  expect(requests[0][0].attemptId).toBe(requests[1][0].attemptId);
  expect(screen.getByRole("progressbar", { name: "Session progress" }).getAttribute("aria-valuenow")).toBe("1");
});


test("black solution arrows use the flipped board coordinates", async () => {
  const blackItem = { ...item, fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", bestMove: "e7e5" };
  loadDueTraining.mockResolvedValue([blackItem]);
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  await act(async () => { fireEvent.click(screen.getByText("Show answer")); });
  expect(mockBoard.orientation).toBe("black");
  const arrow = screen.getByRole("img", { name: "Solution move e7e5" });
  expect(arrow.querySelector(":scope > path").getAttribute("d")).toBe("M3.5,6.5 L3.5,4.5");
});

test("rapid repeated input submits only one attempt", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  const drop = mockBoard.onDrop;
  await act(async () => {
    drop({ sourceSquare: "e2", targetSquare: "e4" });
    drop({ sourceSquare: "e2", targetSquare: "e4" });
  });
  expect(trainingRequest.mock.calls.filter(([data]) => data.action === "attempt")).toHaveLength(1);
});

test("reduced motion suppresses confetti after a clean session", async () => {
  const previous = window.matchMedia;
  window.matchMedia = jest.fn(() => ({ matches: true }));
  try {
    const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
    await waitForElement(() => screen.getByText("Show answer"));
    await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
    expect(screen.container.querySelector(".training-celebration")).toBeNull();
    fireEvent.click(screen.getByText("Finish session"));
    expect(screen.getByRole("heading", { name: "Session complete" })).toBeTruthy();
    expect(screen.getByText("1 of 1 correct on the first try")).toBeTruthy();
  } finally { window.matchMedia = previous; }
});


test("piece selection highlights legal destinations and clears them on deselection or completion", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  act(() => { mockBoard.onSquareClick("e2"); });
  expect(Object.keys(mockBoard.squareStyles).sort()).toEqual(["e2", "e3", "e4"]);
  expect(mockBoard.squareStyles.e4.boxShadow).toContain("inset");
  act(() => { mockBoard.onSquareClick("e2"); });
  expect(mockBoard.squareStyles).toEqual({});
  act(() => { mockBoard.onSquareClick("g1"); });
  expect(Object.keys(mockBoard.squareStyles).sort()).toEqual(["f3", "g1", "h3"]);
  act(() => { mockBoard.onSquareRightClick(); });
  expect(mockBoard.squareStyles).toEqual({});
  act(() => { mockBoard.onSquareClick("e2"); });
  await act(async () => { mockBoard.onSquareClick("e4"); });
  expect(mockBoard.squareStyles.e3).toBeUndefined();
  expect(mockBoard.arePiecesDraggable).toBe(false);
});

test("legal highlights exclude pinned moves and include captures", async () => {
  const pinned = { ...item, fen: "k3r3/8/8/8/8/8/4R3/4K3 w - - 0 1", bestMove: "e2e8" };
  loadDueTraining.mockResolvedValue([pinned]);
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  act(() => { mockBoard.onSquareClick("e2"); });
  expect(mockBoard.squareStyles.d2).toBeUndefined();
  expect(mockBoard.squareStyles.f2).toBeUndefined();
  expect(mockBoard.squareStyles.e8.boxShadow).toContain("inset");
});

test("the first board loads during account sync and the next puzzle replaces it", async () => {
  useAuth.mockReturnValue({ user: { uid: "member" }, membershipActive: true, syncing: true });
  loadDueTraining.mockResolvedValue([item, { ...item, id: "b".repeat(64), bestMove: "d2d4" }]);
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Puzzle 1 of 2"));
  expect(screen.getAllByText("Saved board")).toHaveLength(1);
  expect(loadTrainingHistory).not.toHaveBeenCalled();
  expect(loadDueTraining).toHaveBeenCalledTimes(1);

  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  fireEvent.click(screen.getByText("Next puzzle"));
  expect(screen.getByText("Puzzle 2 of 2")).toBeTruthy();
  expect(screen.getAllByText("Saved board")).toHaveLength(1);
  expect(mockBoard.position).toBe(item.fen);
  expect(mockBoard.arePiecesDraggable).toBe(true);
  expect(loadDueTraining).toHaveBeenCalledTimes(1);
});

test.each(["wrong move", "reveal", "wrong move followed by the solution"])("a %s can be replayed without changing the saved result", async (action) => {
  let finishSave;
  trainingRequest.mockImplementation(() => new Promise((resolve) => { finishSave = resolve; }));
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("Show answer"));
  if (action === "reveal") fireEvent.click(screen.getByText("Show answer"));
  else {
    act(() => { mockBoard.onDrop({ sourceSquare: "d2", targetSquare: "d4" }); });
    if (action !== "wrong move") fireEvent.click(screen.getByText("Show solution"));
  }

  expect(mockBoard.position).not.toBe(item.fen);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(mockBoard.position).toBe(item.fen);
  expect(mockBoard.squareStyles).toEqual({});
  expect(mockBoard.arePiecesDraggable).toBe(true);
  expect(screen.queryByRole("img", { name: /Your move|Solution move/ })).toBeNull();
  expect(screen.queryByText(/Best move/)).toBeNull();
  act(() => { mockBoard.onSquareClick("e2"); });
  act(() => { mockBoard.onSquareClick("e4"); });

  expect(screen.getByText("Correct")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Finish session" })).toBeNull();
  expect(trainingRequest).toHaveBeenCalledTimes(1);
  expect(trainingRequest.mock.calls[0][0].correct).toBe(false);
  await act(async () => { finishSave({ ok: true }); });
  fireEvent.click(screen.getByRole("button", { name: "Finish session" }));
  expect(screen.getByText("0 of 1 correct on the first try")).toBeTruthy();
  expect(screen.container.querySelector(".training-celebration")).toBeNull();
});


test("an empty session refreshes when this account adds positions and keeps any active board", async () => {
  loadDueTraining.mockResolvedValueOnce([]);
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByText("No puzzles due"));
  const notify = (uid) => act(() => {
    window.dispatchEvent(new CustomEvent(TRAINING_POSITIONS_ADDED, { detail: uid }));
  });
  notify("another-account");
  expect(loadDueTraining).toHaveBeenCalledTimes(1);
  notify("member");
  await waitForElement(() => screen.getByText("Puzzle 1 of 1"));
  act(() => { mockBoard.onSquareClick("e2"); });
  notify("member");
  expect(loadDueTraining).toHaveBeenCalledTimes(2);
  expect(mockBoard.squareStyles.e4).toBeTruthy();
});

test("hint highlights only the starting square and does not submit an attempt", async () => {
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  const hint = await waitForElement(() => screen.getByRole("button", { name: "Hint" }));
  fireEvent.click(hint);
  expect(hint.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("Try the piece on e2.")).toBeTruthy();
  expect(Object.keys(mockBoard.squareStyles)).toEqual(["e2"]);
  expect(mockBoard.position).toBe(item.fen);
  expect(mockBoard.arePiecesDraggable).toBe(true);
  expect(trainingRequest).not.toHaveBeenCalled();

  fireEvent.click(hint);
  expect(mockBoard.squareStyles).toEqual({});
  fireEvent.click(hint);
  await act(async () => { mockBoard.onDrop({ sourceSquare: "d2", targetSquare: "d4" }); });
  const retryHint = screen.getByRole("button", { name: "Hint" });
  expect(retryHint.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(retryHint);
  expect(mockBoard.position).toBe(item.fen);
  expect(Object.keys(mockBoard.squareStyles)).toEqual(["e2"]);
  expect(screen.queryByRole("img", { name: "Your move d2d4" })).toBeNull();
  expect(trainingRequest).toHaveBeenCalledTimes(1);

  await act(async () => { mockBoard.onDrop({ sourceSquare: "d2", targetSquare: "d4" }); });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByRole("button", { name: "Hint" }).getAttribute("aria-pressed")).toBe("false");
  expect(mockBoard.squareStyles).toEqual({});
});

test("the left evaluation bar updates on a move and uses the board orientation", async () => {
  const blackItem = { ...item, fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", bestMove: "e7e5" };
  loadDueTraining.mockResolvedValue([blackItem]);
  sendCommandsToWorker.mockResolvedValueOnce(["info depth 12 score cp 120 pv e7e5", "bestmove e7e5"]);
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes"]}><TrainingPage /></MemoryRouter>);
  const bar = await waitForElement(() => screen.getByRole("progressbar", { name: "White position evaluation" }));
  expect(bar.classList.contains("is-flipped")).toBe(true);
  expect(bar.nextElementSibling.className).toBe("training-board-frame");
  expect(mockBoard.arePiecesDraggable).toBe(true);
  await waitForElement(() => screen.getByText("-1.2"));

  await act(async () => { mockBoard.onDrop({ sourceSquare: "e7", targetSquare: "e5" }); });
  await waitForElement(() => screen.getByText("+1.2"));
  expect(sendCommandsToWorker.mock.calls[1][1][0]).toBe("position fen " + mockBoard.position);
  expect(createReviewWorkerHandle).toHaveBeenCalledTimes(1);
  screen.unmount();
  expect(disposeReviewWorkerHandle).toHaveBeenCalledWith(expect.objectContaining({ worker: expect.any(Object) }));
});


test("Premium Daily Training opens with both tracks before loading saved positions", () => {
  useAuth.mockReturnValue({ user: { uid: "member" }, userDoc: { trainingAccounts: { chesscom: "Player" } }, membershipActive: true });
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  expect(screen.getByRole("link", { name: /Start Pattern Recognition/ }).getAttribute("href")).toBe("/training?mode=patterns&start=1");
  expect(screen.getByRole("link", { name: /Start Personalized Training/ }).getAttribute("href")).toBe("/training?mode=mistakes");
  expect(screen.queryByRole("link", { name: "Set chess accounts" })).toBeNull();
  expect(loadDueTraining).not.toHaveBeenCalled();
});


test.each([
  ["Board Vision", false, false, ".vision-position"],
  ["Start daily training", true, false, ".vision-position"],
  ["Pattern Recognition", true, false, ".training-position-pattern"],
  ["Continue daily training", true, true, ".training-position-pattern"]
])("daily objective %s opens its practice board directly", async (label, membershipActive, earlierDone, boardSelector) => {
  useAuth.mockReturnValue({ user: { uid: "member" }, userDoc: {}, membershipActive });
  if (earlierDone) ["vision", "opening"].forEach(key => recordDailyObjective("member", key));
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  const objectives = within(screen.getByRole("region", { name: "Daily objectives" }));
  fireEvent.click(objectives.getByRole("link", { name: new RegExp(label) }));
  await waitForElement(() => screen.container.querySelector(boardSelector));
  expect(screen.container.querySelector(".vision-setup, .pattern-setup")).toBeNull();
  expect(screen.getByRole("button", { name: "Finish session" })).toBeTruthy();
});


test("Daily Training does not duplicate Profile weakness statistics", () => {
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  expect(screen.queryByText("Review history & weaknesses")).toBeNull();
  expect(loadTrainingHistory).not.toHaveBeenCalled();
});


test.each([null, { uid: "free" }])("Board Vision is discoverable and playable without Premium (%j)", async (user) => {
  useAuth.mockReturnValue({ user, membershipActive: false });
  const hub = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  expect(hub.getByRole("link", { name: "Start Board Vision" }).getAttribute("href")).toBe("/training?mode=vision&start=1");
  hub.unmount();
  const view = render(<MemoryRouter initialEntries={["/training?mode=vision"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => view.getByRole("button", { name: "Start Board Vision" }));
  expect(view.getByRole("link", { name: "Board Vision" }).getAttribute("aria-current")).toBe("page");
  expect(view.getByRole("radio", { name: /Hanging pieces/ }).disabled).toBe(false);
  expect(view.queryByText(/Recommended:/)).toBeNull();
  expect(trainingRequest).not.toHaveBeenCalled();
});

test("unconfigured Premium training prompts for setup and leaves saved and general practice available", () => {
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  expect(screen.getByRole("link", { name: "Set chess accounts" }).getAttribute("href")).toBe("/profile#chess-accounts");
  expect(screen.getByRole("link", { name: "Practice saved mistakes" }).getAttribute("href")).toBe("/training?mode=mistakes");
  expect(screen.getByRole("link", { name: /Start Pattern Recognition/ }).getAttribute("href")).toBe("/training?mode=patterns&start=1");
  expect(screen.getByRole("link", { name: "Start Board Vision" }).getAttribute("href")).toBe("/training?mode=vision&start=1");
  expect(loadDueTraining).not.toHaveBeenCalled();
  useAuth.mockReturnValue({ user: { uid: "member" }, userDoc: { trainingAccounts: { lichess: "Player" } }, membershipActive: true });
  screen.rerender(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  expect(screen.queryByRole("link", { name: "Set chess accounts" })).toBeNull();
  expect(screen.getByRole("link", { name: /Start Personalized Training/ })).toBeTruthy();
});

test.each([null, { uid: "free" }])("the training hub separates free practice and Premium access (%j)", (user) => {
  useAuth.mockReturnValue({ user, userDoc: {}, membershipActive: false });
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  const free = within(screen.getByRole("region", { name: "Free practice" }));
  const premium = within(screen.getByRole("region", { name: "Premium training" }));
  expect(free.getByRole("link", { name: "Start Board Vision" }).getAttribute("href")).toBe("/training?mode=vision&start=1");
  expect(free.getByRole("link", { name: "Opening library" }).getAttribute("href")).toBe("/openings/library");
  expect(premium.getByText("Requires Premium")).toBeTruthy();
  expect(premium.getByRole("heading", { name: "Pattern Recognition" })).toBeTruthy();
  expect(premium.getByRole("link", { name: "Unlock personalized training" }).getAttribute("href")).toBe("/about");
  expect(premium.queryByRole("link", { name: "Start Personalized Training" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Daily objectives" })).toBeTruthy();
  if (user) {
    expect(screen.getByRole("progressbar", { name: "Daily objectives" }).getAttribute("aria-valuemax")).toBe("2");
    expect(screen.queryByRole("link", { name: "Create free account" })).toBeNull();
  } else {
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByRole("link", { name: "Create free account" }).getAttribute("href")).toBe("/signup?from=%2Ftraining");
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/login");
  }
  expect(loadDueTraining).not.toHaveBeenCalled();
});

test("Premium members can access both training tracks after daily objective completion", async () => {
  ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("member", key));
  useAuth.mockReturnValue({ user: { uid: "member" }, userDoc: { trainingAccounts: { chesscom: "Player" } }, membershipActive: true });
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  confirmDaily();
  const premium = within(screen.getByRole("region", { name: "Premium training" }));
  expect(premium.getByText("Included with your membership")).toBeTruthy();
  expect(premium.getByRole("link", { name: "Start Pattern Recognition" }).getAttribute("href")).toBe("/training?mode=patterns&start=1");
  expect(premium.getByRole("link", { name: "Start Personalized Training" }).getAttribute("href")).toBe("/training?mode=mistakes");
  expect(screen.getByRole("progressbar", { name: "Daily objectives" }).getAttribute("aria-valuenow")).toBe("3");
  expect(screen.getByRole("progressbar", { name: "Daily objectives" }).getAttribute("aria-valuemax")).toBe("3");
  expect(premium.queryByText("Requires Premium")).toBeNull();
  await waitForElement(() => screen.getByRole("region", { name: "Recommended for you" }));
  expect(screen.getByRole("link", { name: /Practice a missed tactic/ }).getAttribute("href")).toBe("/training?mode=mistakes&recommend=mistakes");
  expect(hasDueTraining).toHaveBeenCalledWith("member");
});


test("a hinted solve explains why the recommendation is incomplete rather than claiming completion", async () => {
  selectRecommendation("member", "mistakes");
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes&recommend=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByRole("heading", { name: "White to move" }));
  expect(screen.getByText("First try, no hints")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(readRecommendations("member").status).toBe("selected");
  expect(readDailyObjectives("member").tactics).not.toBe(true);
  expect(screen.getByText("Hint used · Practice only")).toBeTruthy();
  expect(submitPracticeProgression).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Finish session" })).toBeNull();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)); });
  expect(screen.getByRole("heading", { name: "White to move" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Session complete" })).toBeNull();
});

test("an incorrect first attempt explains that a retry does not qualify", async () => {
  selectRecommendation("member", "mistakes");
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes&recommend=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByRole("heading", { name: "White to move" }));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e3" }); });
  expect(readRecommendations("member").status).toBe("selected");
  expect(screen.getByText("First attempt incorrect · Practice only")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(readRecommendations("member").status).toBe("selected");
  expect(readDailyObjectives("member").tactics).not.toBe(true);
  expect(trainingRequest.mock.calls.filter(([data]) => data.action === "attempt")).toHaveLength(1);
});

test("leaving while a correct saved mistake is saving preserves the objective and recommendation", async () => {
  selectRecommendation("member", "mistakes");
  let resolve;
  trainingRequest.mockImplementation(() => new Promise(r => { resolve = r; }));
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes&recommend=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByRole("heading", { name: "White to move" }));
  act(() => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  screen.unmount();
  await act(async () => { resolve({ ok: true }); });
  expect(readDailyObjectives("member").tactics).toBe(true);
  expect(readRecommendations("member").status).toBe("complete");
});

test("short recommendation can try another due puzzle and returns to the hub with completion", async () => {
  ["vision", "opening", "tactics"].forEach(key => recordDailyObjective("member", key));
  useAuth.mockReturnValue({ user: { uid: "member" }, userDoc: { trainingAccounts: { chesscom: "Player" } }, membershipActive: true });
  loadDueTraining.mockResolvedValue([item, { ...item, id: "b".repeat(64) }]);
  const screen = render(<MemoryRouter initialEntries={["/training"]}><TrainingPage /></MemoryRouter>);
  confirmDaily();
  const link = await waitForElement(() => screen.getByRole("link", { name: /Practice a missed tactic/ }));
  fireEvent.click(link);
  await waitForElement(() => screen.getByRole("heading", { name: "White to move" }));
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(readRecommendations("member").status).toBe("selected");
  fireEvent.click(screen.getByRole("button", { name: "Try another puzzle" }));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(readRecommendations("member").status).toBe("complete");
  fireEvent.click(screen.getByRole("link", { name: /Recommendation complete.*Back to Training/ }));
  confirmDaily();
  expect(screen.getByRole("heading", { name: "Daily training complete" })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Completed activities" })).toBeTruthy();
});


test("short recommendation auto advances after a hinted solve but stays after a qualifying solve", async () => {
  selectRecommendation("member", "mistakes");
  loadDueTraining.mockResolvedValue([item, { ...item, id: "b".repeat(64) }, { ...item, id: "c".repeat(64) }]);
  const screen = render(<MemoryRouter initialEntries={["/training?mode=mistakes&recommend=mistakes"]}><TrainingPage /></MemoryRouter>);
  await waitForElement(() => screen.getByRole("heading", { name: "White to move" }));
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(screen.getByText("Hint used · Practice only")).toBeTruthy();
  expect(screen.getByLabelText("Puzzle 1")).toBeTruthy();
  expect(readRecommendations("member").status).toBe("selected");
  expect(readDailyObjectives("member").tactics).not.toBe(true);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)); });
  expect(screen.getByLabelText("Puzzle 2")).toBeTruthy();
  expect(screen.queryByText("Hint used · Practice only")).toBeNull();
  await act(async () => { mockBoard.onDrop({ sourceSquare: "e2", targetSquare: "e4" }); });
  expect(readRecommendations("member").status).toBe("complete");
  expect(readDailyObjectives("member").tactics).toBe(true);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)); });
  expect(screen.getByLabelText("Puzzle 2")).toBeTruthy();
  expect(screen.queryByLabelText("Puzzle 3")).toBeNull();
  expect(screen.getByRole("link", { name: /Recommendation complete.*Back to Training/ })).toBeTruthy();
  expect(trainingRequest.mock.calls.filter(([data]) => data.action === "attempt")).toHaveLength(2);
});

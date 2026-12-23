import { dailyWeaknessPriorities, summarizeMastery, personalizeDueQueue, dueTrainingItems, loadDueTraining, summarizeTraining, weakOpeningLines, buildSavedReview, buildWeaknessScanReview } from "./workspace";
import { getDocsFromServer, where } from "firebase/firestore";
import { saveWeaknessHistory } from "../review/weaknessInsights";

jest.mock("../firebase", () => ({ db: {}, functions: {} }));
jest.mock("firebase/firestore", () => ({
  collection: jest.fn(),
  where: jest.fn(),
  orderBy: (...args) => args,
  limit: (count) => count,
  query: (...args) => args,
  getDocsFromServer: jest.fn()
}));
test("due queue prioritizes failed positions and excludes future positions", () => {
  expect(dueTrainingItems([{ id: "a", dueAtMs: 2 }, { id: "b", dueAtMs: 1, lastCorrect: false }, { id: "c", dueAtMs: 20 }], 10).map((item) => item.id)).toEqual(["b", "a"]);
});
test("theme counts use games containing a theme, not repeated positions", () => {
  const result = summarizeTraining([{ themes: ["Capture", "Capture"] }, { themes: ["Capture"] }], [{ attempts: 3, successes: 2 }]);
  expect(result.themes).toEqual([["Capture", 2]]);
  expect(result.attempts).toBe(3);
});
test("opening plan selects practiced lines with recorded mistakes", () => {
  const catalog = [{ key: "london", title: "London", lines: [{ id: "a" }, { id: "b" }] }];
  expect(weakOpeningLines(catalog, { lines: { london: { a: { timesSeen: 1, timesFailed: 2 } } } })[0].lineId).toBe("a");
});
test("saved review has bounded positions and retains side and analysis settings", () => {
  const result = buildSavedReview({ moves: [{ uci: "e2e4" }], orientation: "black" }, [], 12, 3);
  expect(result.orientation).toBe("black");
  expect(result.gameKey).toBe("e2e4");
  expect(result.items).toEqual([]);
});


test.each([
  ["mixes recent new positions with older due ones without exceeding five", ["old1", "new2", "old2", "new1", "old3"]],
  ["fills with older due positions when recent results overlap", ["old1", "old3", "old2", "old4", "old5"]]
])("%s", async (_, expected) => {
  const makeSnapshot = (docs) => ({ docs: docs.map(([id, attempts]) => ({ id, data: () => ({ attempts }) })) });
  getDocsFromServer.mockClear();
  getDocsFromServer.mockResolvedValueOnce(makeSnapshot([["old1", 2], ["old2", 1], ["old3", 0], ["old4", 0], ["old5", 0]]));
  getDocsFromServer.mockResolvedValueOnce(makeSnapshot(expected.includes("new1")
    ? [["recentlyAttempted", 1], ["new2", 0], ["new1", 0]]
    : [["old2", 1], ["old3", 0], ["old1", 2]]));
  expect((await loadDueTraining("uid", 123)).map((item) => item.id)).toEqual(expected);
  expect(where).toHaveBeenCalledWith("dueAtMs", "<=", 123);
  expect(getDocsFromServer.mock.calls.map(([request]) => request.slice(2))).toEqual([
    [["dueAtMs"], 5], [["dueAtMs", "desc"], 5], [["dueAtMs"], 50]
  ]);
});


test("saved reviews use the same hanging-piece detector as Weakness Training", () => {
  const move = { ply: 1, color: "w", uci: "b1c3", classification: "blunder",
    beforeFen: "r3k3/8/8/8/8/8/8/RN2K3 w - - 0 1",
    evaluationBefore: { lines: [{ cp: 0 }] },
    evaluationAfter: { lines: [{ cp: -400, firstMove: "a8a1" }] } };
  const puzzle = { ply: 1, beforeFen: move.beforeFen, bestMove: "a1a8", classification: "blunder" };
  expect(buildSavedReview({ moves: [move] }, [puzzle], 12, 3).items[0].theme).toBe("Hanging pieces");
});

test("generic mistakes do not appear as recurring weaknesses", () => {
  expect(summarizeTraining([{ themes: ["Missed stronger move", "Forcing move", "Other mistakes", "Hanging pieces", "Hanging pieces"] }], []).themes).toEqual([["Hanging pieces", 1]]);
});

test("personalized queue retains scheduled positions and prioritizes recurring themes", () => {
  const base = [1, 2, 3, 4, 5].map(id => ({ id: String(id), theme: "Other mistakes" }));
  const candidates = [...base, { id: "6", theme: "Hanging pieces" }, { id: "7", theme: "Missing knight forks" }];
  expect(personalizeDueQueue(base, candidates, [{ key: "fork" }, { key: "hanging" }]).map(item => item.id))
    .toEqual(["1", "2", "7", "6", "3"]);
  expect(personalizeDueQueue(base, candidates, []).map(item => item.id)).toEqual(["1", "2", "3", "4", "5"]);
});


test("weakness scan saves the player's legal corrective move rather than opponent capture", () => {
  const fen = "r3k3/8/8/8/8/8/8/RN2K3 w - - 0 1";
  const move = { ply: 1, color: "w", uci: "b1c3", beforeFen: fen, classification: "blunder",
    evaluationBefore: { lines: [{ firstMove: "a1a8" }] } };
  const game = { orientation: "white", moves: [move] };
  const puzzle = { id: "threat-game-1", threat: { capture: "a8a1" } };
  const result = buildWeaknessScanReview(game, { puzzles: [puzzle, puzzle] }, 12, 3);
  expect(result.items).toEqual([{ fen, bestMove: "a1a8", severity: "blunder", theme: "Hanging pieces", opening: "" }]);
  expect(buildWeaknessScanReview({ ...game, orientation: "black" }, { puzzles: [puzzle] }, 12, 3).items).toEqual([]);
  expect(buildWeaknessScanReview({ ...game, moves: [{ ...move, evaluationBefore: { lines: [{ firstMove: "a1b2" }] } }] }, { puzzles: [puzzle] }, 12, 3).items).toEqual([]);
  expect(buildWeaknessScanReview(game, { puzzles: [{ ...puzzle, conversionPosition: {} }] }, 12, 3).items[0].theme).toBe("Lost winning advantages");
});

test("mastery uses known latest attempts and excludes legacy hint-unknown records", () => {
  expect(summarizeMastery([
    { attempts: 5, cleanStreak: 5, dueAtMs: 20, lastCorrect: true, lastAssisted: false },
    { attempts: 1, cleanStreak: 0, dueAtMs: 10, lastCorrect: true, lastAssisted: true },
    { attempts: 2, dueAtMs: 5, lastCorrect: true },
    { attempts: 1, dueAtMs: 30, lastCorrect: false, lastAssisted: false },
    { dueAtMs: 1 }
  ], 10)).toEqual({ total: 5, practiced: 4, mastered: 1, due: 3, independent: 1, sample: 3 });
  expect(summarizeMastery([], 10)).toEqual({ total: 0, practiced: 0, mastered: 0, due: 0, independent: 0, sample: 0 });
});

test("personalization still prioritizes failed or assisted positions without recurring themes", () => {
  const base = [1, 2, 3, 4, 5].map(id => ({ id: String(id), theme: "Other mistakes" }));
  const candidates = [...base, { id: "6", theme: "Hanging pieces", lastCorrect: false },
    { id: "7", theme: "Missing knight forks", lastAssisted: true }];
  expect(personalizeDueQueue(base, candidates, []).map(item => item.id)).toEqual(["1", "2", "6", "7", "3"]);
  expect(personalizeDueQueue(base.slice(0, 2), [...base, base[0]], []).map(item => item.id)).toEqual(["1", "2", "3", "4", "5"]);
});

test("daily training excludes other accounts even when their scanned games are newer", () => {
  localStorage.clear();
  const games = (offset, flag) => Array.from({ length: 6 }, (_, i) => ({
    id: String(i), playedAt: offset + i, rated: true, speed: "blitz",
    hanging: flag === "hanging", fork: flag === "fork"
  }));
  saveWeaknessHistory(localStorage, "member", "chesscom", "ChaosTempo", games(100, "hanging"));
  saveWeaknessHistory(localStorage, "member", "chesscom", "Other", games(200, "fork"));
  saveWeaknessHistory(localStorage, "member", "lichess", "ChaosTempo", games(300, "fork"));
  expect(dailyWeaknessPriorities(localStorage, "member", { chesscom: "chaostempo" }).map(item => item.key)).toEqual(["hanging"]);
  expect(dailyWeaknessPriorities(localStorage, "member", {}).length).toBe(0);
  expect(dailyWeaknessPriorities(localStorage, "member", { lichess: "chaostempo" }).map(item => item.key)).toEqual(["fork"]);
  expect(dailyWeaknessPriorities(localStorage, "different-user", { chesscom: "chaostempo" }).length).toBe(0);
  localStorage.clear();
});

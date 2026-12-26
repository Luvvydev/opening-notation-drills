import { replayPosition, playerColor, legalMoveChoices, displayedClock, gameIsLive, premoveChoices } from "./lichessPosition";

test("replays streamed moves, en passant and king-to-rook castling notation", () => {
  const pos = replayPosition("startpos", "e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1h1");
  expect(pos.chess.get("g1").type).toBe("k");
  expect(pos.chess.get("f1").type).toBe("r");
  expect(pos.lastMove.to).toBe("g1");
  expect(pos.ply).toBe(7);
  const ep = replayPosition("startpos", "e2e4 a7a6 e4e5 d7d5 e5d6");
  expect(ep.chess.get("d5")).toBeNull();
  expect(ep.lastMove.captured).toBe("p");
});

test("rejects invalid streams and returns all four promotion choices", () => {
  expect(() => replayPosition("startpos", "e2e5")).toThrow();
  const pos = replayPosition("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "");
  expect(legalMoveChoices(pos.chess, "a7", "a8").sort()).toEqual(["a7a8b", "a7a8n", "a7a8q", "a7a8r"]);
  expect(legalMoveChoices(pos.chess, "a7", "a6")).toEqual([]);
});

test("player identity and clocks come from the server and only the active clock ticks", () => {
  const game = { white: { id: "own" }, black: { id: "other" } };
  expect(playerColor(game, "OWN")).toBe("white");
  expect(playerColor(game, "stranger")).toBeNull();
  const state = { status: "started", moves: "e2e4 e7e5", wtime: 20000, btime: 15000 };
  expect(displayedClock(state, "white", "white", 1000, 3000, true)).toBe(18000);
  expect(displayedClock(state, "black", "white", 1000, 3000, true)).toBe(15000);
  expect(displayedClock(state, "white", "white", 1000, 3000, false)).toBe(20000);
  expect(gameIsLive({ status: "resign" })).toBe(false);
});

test("opponent-turn targets are geometric and do not require the actual turn", () => {
  const pos = replayPosition("startpos", "e2e4");
  expect(premoveChoices(pos.chess, "w", "g1", "f3")).toEqual(["g1f3"]);
  expect(premoveChoices(pos.chess, "w", "e4", "d5")).toEqual(["e4d5"]);
  expect(premoveChoices(pos.chess, "w", "a1", "a4")).toEqual([]);
  expect(premoveChoices(pos.chess, "w", "g8", "f6")).toEqual([]);
  expect(premoveChoices(pos.chess, "w", "e4", "e5")).toEqual(["e4e5"]);
});

test.each([
  ["d2d4 e7e5 e2e3", "w", "e3", "d4", "e5d4"],
  ["d2d4 d7d5 e2e4 e7e6", "b", "e6", "d5", "e4d5"],
  ["e2e4 e7e5 g1f3 b8c6 d2d4", "w", "f3", "d4", "e5d4"]
])("allows a conditional recapture on a friendly occupied square (%s)", (moves, color, from, to, capture) => {
  const before = replayPosition("startpos", moves).chess;
  expect(before.get(to).color).toBe(color);
  expect(premoveChoices(before, color, from, to)).toEqual([from + to]);
  const after = replayPosition("startpos", moves + " " + capture).chess;
  expect(legalMoveChoices(after, from, to)).toEqual([from + to]);
});

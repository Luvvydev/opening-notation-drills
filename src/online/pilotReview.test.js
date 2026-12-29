import * as ChessModule from "chess.js";
import { completedPilotReview, saveCompletedPilotReview, readCompletedPilotReview } from "./pilotReview";
import { savePilotActivity, clearPilotActivity } from "./lichessPilot";
const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const account = { id: "own", username: "Own" };
const game = { id: "abcd1234", rated: true, speed: "rapid", initialFen: "startpos",
  white: { id: "other", name: "Other", rating: 1200 }, black: { id: "own", name: "Own", rating: 1100 },
  clock: { initial: 300000, increment: 5000 },
  state: { moves: "e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1h1", status: "resign", winner: "white" } };
const view = { phase: "finished", game, color: "black", clockHistory: { 1: 304000, 2: 303000 } };

test("finished review preserves the exact transcript, side, ratings, result and observed clocks", () => {
  const review = completedPilotReview("uid", account, view);
  expect(review.id).toBe(game.id);
  expect(review.color).toBe("black");
  expect(review.ply).toBe(7);
  const parsed = new Chess();
  expect(parsed.load_pgn(review.pgn)).toBe(true);
  expect(parsed.history()).toEqual(["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "O-O"]);
  expect(parsed.header().Result).toBe("1-0");
  expect(parsed.header().BlackElo).toBe("1100");
  expect(parsed.header().Site).toBe("https://lichess.org/abcd1234");
  expect(review.pgn.match(/\[%clk/g)).toHaveLength(2);
});

test("live, aborted, nonparticipant and zero-move games cannot hand off to review", () => {
  expect(completedPilotReview("uid", account, { ...view, phase: "playing" })).toBeNull();
  expect(completedPilotReview("uid", account, { ...view, game: { ...game, state: { ...game.state, status: "started" } } })).toBeNull();
  expect(completedPilotReview("uid", account, { ...view, game: { ...game, state: { ...game.state, status: "aborted" } } })).toBeNull();
  expect(completedPilotReview("uid", { id: "stranger" }, view)).toBeNull();
  expect(completedPilotReview("uid", account, { ...view, game: { ...game, state: { ...game.state, moves: "" } } })).toBeNull();
});

test("handoff is account, game and local-pilot scoped, and blocked during active play", () => {
  const originalEnv = process.env.NODE_ENV;
  const flag = process.env.REACT_APP_LICHESS_PILOT;
  process.env.NODE_ENV = "development";
  process.env.REACT_APP_LICHESS_PILOT = "true";
  try {
    expect(saveCompletedPilotReview(completedPilotReview("uid", account, view))).toBe(true);
    expect(readCompletedPilotReview("uid", game.id)?.pgn).toContain("O-O");
    expect(readCompletedPilotReview("different", game.id)).toBeNull();
    expect(readCompletedPilotReview("uid", "other123")).toBeNull();
    savePilotActivity("uid", game.id);
    expect(readCompletedPilotReview("uid", game.id)).toBeNull();
    clearPilotActivity("uid");
    process.env.NODE_ENV = "production";
    expect(readCompletedPilotReview("uid", game.id)).toBeNull();
  } finally {
    process.env.NODE_ENV = originalEnv;
    if (flag === undefined) delete process.env.REACT_APP_LICHESS_PILOT;
    else process.env.REACT_APP_LICHESS_PILOT = flag;
    sessionStorage.clear();
  }
});

test("timeout without a winner is a draw and can enter the completed review", () => {
  const result = completedPilotReview("uid", account, { ...view, game: { ...game, state: { ...game.state, status: "outoftime", winner: undefined } } });
  expect(result.pgn).toContain('[Result "1/2-1/2"]');
  expect(completedPilotReview("uid", account, { ...view, game: { ...game, state: { ...game.state, status: "noStart", winner: undefined } } })).toBeNull();
});

test("finished handoff retains actual provider metadata only when available", () => {
  const datedGame = { ...game, createdAt: 1798416000000 };
  expect(completedPilotReview("uid", account, { ...view, game: datedGame }).weaknessGame).toEqual({
    id: game.id, sourceType: "lichess", playedAt: datedGame.createdAt, speedClass: "rapid", isRated: true,
    white: { name: "Other", rating: 1200 }, black: { name: "Own", rating: 1100 }
  });
  expect(completedPilotReview("uid", account, view).weaknessGame).toBeUndefined();
});

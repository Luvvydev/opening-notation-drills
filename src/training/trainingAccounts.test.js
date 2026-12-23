import { hasTrainingAccounts, isTrainingAccount, isPersonalTrainingReview, normalizeTrainingAccounts, trainingReviewUrl } from "./trainingAccounts";

const accounts = { chesscom: "ChaosTempo", lichess: "ChaosTempo101" };

test("matches exact username and platform only, ignoring case and whitespace", () => {
  expect(isTrainingAccount(accounts, "chesscom", " chaostempo ")).toBe(true);
  expect(isTrainingAccount(accounts, "lichess", "ChaosTempo101")).toBe(true);
  expect(isTrainingAccount(accounts, "lichess", "ChaosTempo")).toBe(false);
  expect(isTrainingAccount(accounts, "chesscom", "ChaosTempo101")).toBe(false);
  expect(isTrainingAccount({}, "chesscom", "")).toBe(false);
  expect(isTrainingAccount(undefined, "chesscom", "ChaosTempo")).toBe(false);
  expect(isTrainingAccount(accounts, "pgn", "ChaosTempo")).toBe(false);
});

test("normalization and removal do not infer a training identity", () => {
  expect(normalizeTrainingAccounts({ chesscom: "  ChaosTempo ", lichess: null })).toEqual({ chesscom: "ChaosTempo", lichess: "" });
  expect(hasTrainingAccounts({ chesscom: "", lichess: "" })).toBe(false);
  expect(isTrainingAccount({ chesscom: "", lichess: "ChaosTempo101" }, "chesscom", "ChaosTempo")).toBe(false);
});

test("remote review must be for the designated account on the searched side", () => {
  const game = { orientation: "black", trainingAccount: { source: "chesscom", username: "ChaosTempo", side: "black" } };
  expect(isPersonalTrainingReview(accounts, game)).toBe(true);
  expect(isPersonalTrainingReview(accounts, { ...game, orientation: "white" })).toBe(false);
  expect(isPersonalTrainingReview(accounts, { ...game, trainingAccount: { ...game.trainingAccount, username: "OtherPlayer" } })).toBe(false);
  expect(isPersonalTrainingReview({}, game)).toBe(false);
});

test("PGN must identify a matching platform and player to save automatically", () => {
  const game = { orientation: "white", headers: { Site: "Chess.com", White: "ChaosTempo", Black: "Opponent" } };
  expect(isPersonalTrainingReview(accounts, game)).toBe(true);
  expect(isPersonalTrainingReview(accounts, { ...game, orientation: "black" })).toBe(false);
  expect(isPersonalTrainingReview(accounts, { ...game, headers: { ...game.headers, Site: "https://chess.com.example.org" } })).toBe(false);
  expect(isPersonalTrainingReview(accounts, { ...game, headers: { ...game.headers, Site: "?" } })).toBe(false);
});

test("practice shortcut includes the intended account and training category", () => {
  expect(trainingReviewUrl("lichess", "ChaosTempo101", "hanging")).toBe("/my-games?focus=weakness&category=hanging&platform=lichess&username=ChaosTempo101");
});

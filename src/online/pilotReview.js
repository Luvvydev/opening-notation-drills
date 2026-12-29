import { validGameId, readPilotActivity, lichessPilotEnabled, COMPLETED_REVIEW } from "./lichessPilot";
import { gameIsLive, replayPosition, playerColor, terminalGameResult } from "./lichessPosition";

const KEY = COMPLETED_REVIEW;
const safeTag = value => String(value ?? "").replace(/["\\\r\n]/g, "").slice(0, 120);
const name = player => player?.name || player?.id || (player?.aiLevel ? "Stockfish" : "Player");

function clockComment(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.floor(ms / 1000);
  return " {[%clk " + Math.floor(seconds / 3600) + ":" + String(Math.floor(seconds / 60) % 60).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0") + "]}";
}

// Build the exact game from the terminal, authoritative stream. Missing historical
// clocks are omitted rather than estimated. No live game can enter review.
export function completedPilotReview(uid, account, view) {
  const { game, phase, color, clockHistory = {} } = view;
  if (!uid || phase !== "finished" || !validGameId(game?.id) || !game.state || gameIsLive(game.state) ||
      playerColor(game, account?.id) !== color || game.state.status === "aborted" ||
      (game.initialFen && game.initialFen !== "startpos")) return null;
  const result = terminalGameResult(game.state);
  if (!result) return null;
  const pos = replayPosition(game.initialFen, game.state.moves);
  if (!pos.ply) return null;
  const tags = {
    Event: (game.rated ? "Rated" : "Casual") + " " + (game.perf?.name || game.speed || "standard") + " game",
    Site: "https://lichess.org/" + game.id,
    White: name(game.white), Black: name(game.black), Result: result,
    WhiteElo: game.white.rating || "", BlackElo: game.black.rating || "",
    TimeControl: game.clock ? Math.round(game.clock.initial / 1000) + "+" + Math.round(game.clock.increment / 1000) : "",
    Termination: game.state.status
  };
  const moves = pos.chess.history({ verbose: true }).map((move, i) =>
    (i % 2 === 0 ? (Math.floor(i / 2) + 1) + ". " : "") + move.san + clockComment(clockHistory[i + 1]));
  const pgn = Object.entries(tags).filter(([, value]) => value !== "").map(([key, value]) => '[' + key + ' "' + safeTag(value) + '"]').join("\n") +
    "\n\n" + moves.join(" ") + " " + result;
  // Preserve actual provider metadata for the postgame weakness history.
  // Older handoffs and streams without timestamps still support normal review.
  const playedAt = game.lastMoveAt || game.createdAt;
  const weaknessGame = Number.isFinite(playedAt) && playedAt > 0 && typeof game.speed === "string" && game.speed &&
    typeof game.rated === "boolean" ? {
      id: game.id, sourceType: "lichess", playedAt, speedClass: game.speed, isRated: game.rated,
      white: { name: name(game.white), rating: game.white.rating },
      black: { name: name(game.black), rating: game.black.rating }
    } : undefined;
  return { uid, id: game.id, username: account.username, color, rated: Boolean(game.rated), pgn, ply: pos.ply, weaknessGame };
}

export function saveCompletedPilotReview(review) {
  if (!review) return false;
  try { sessionStorage.setItem(KEY, JSON.stringify(review)); return true; } catch (_) { return false; }
}

export function readCompletedPilotReview(uid, id) {
  if (!lichessPilotEnabled() || !uid || !validGameId(id) || readPilotActivity(uid)) return null;
  try {
    const review = JSON.parse(sessionStorage.getItem(KEY) || "null");
    return review?.uid === uid && review.id === id && ["white", "black"].includes(review.color) &&
      typeof review.username === "string" && review.username.length <= 40 && typeof review.pgn === "string" && review.pgn.length < 200000 && Number.isInteger(review.ply) && review.ply > 0 ? review : null;
  } catch (_) { return null; }
}

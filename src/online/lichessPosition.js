import * as ChessModule from "chess.js";
const Chess = ChessModule.Chess || ChessModule.default || ChessModule;

export function replayPosition(initialFen, moves) {
  const chess = new Chess();
  if (initialFen && initialFen !== "startpos" && !chess.load(initialFen)) throw new Error("Unsupported game position.");
  const transcript = typeof moves === "string" ? moves.trim().split(/\s+/).filter(Boolean) : [];
  let lastMove = null;
  for (const uci of transcript) {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error("Invalid game move.");
    const from = uci.slice(0, 2);
    let to = uci.slice(2, 4);
    // Lichess can send standard castling as king-to-rook UCI.
    if (chess.get(from)?.type === "k" && (from === "e1" || from === "e8")) {
      if (to === "h" + from[1]) to = "g" + from[1];
      if (to === "a" + from[1]) to = "c" + from[1];
    }
    lastMove = chess.move({ from, to, ...(uci[4] ? { promotion: uci[4] } : {}) });
    if (!lastMove) throw new Error("Could not synchronize this game position.");
  }
  return { chess, lastMove, ply: transcript.length };
}

export function playerColor(game, accountId) {
  const id = String(accountId || "").toLowerCase();
  if (!id) return null;
  if (String(game?.white?.id || "").toLowerCase() === id) return "white";
  if (String(game?.black?.id || "").toLowerCase() === id) return "black";
  return null;
}

export function legalMoveChoices(chess, from, to) {
  if (!chess || !/^[a-h][1-8]$/.test(from || "") || !/^[a-h][1-8]$/.test(to || "")) return [];
  return chess.moves({ square: from, verbose: true }).filter(move => move.to === to)
    .map(move => from + to + (move.promotion || ""));
}

export function gameIsLive(state) {
  return state?.status === "started" || state?.status === "created";
}

export function terminalGameResult(state) {
  if (!state || gameIsLive(state) || state.status === "aborted") return null;
  if (state.winner === "white") return "1-0";
  if (state.winner === "black") return "0-1";
  // Lichess can flag a player on time without awarding a win (no mating material).
  if (["draw", "stalemate", "outoftime"].includes(state.status)) return "1/2-1/2";
  return null;
}

export function displayedClock(state, side, turn, receivedAt, now, connected) {
  const value = state?.[side === "white" ? "wtime" : "btime"];
  if (!Number.isFinite(value)) return null;
  const running = connected && state.status === "started" && turn === side && state.moves?.trim().split(/\s+/).length >= 2;
  return Math.max(0, value - (running ? Math.max(0, now - receivedAt) : 0));
}

// During the opponent's turn these are possible destinations, not guaranteed legal
// moves. No evaluation or search is performed; the actual move is revalidated later.
export function premoveChoices(chess, color, from, to) {
  if (!chess || !/^[a-h][1-8]$/.test(from || "") || !/^[a-h][1-8]$/.test(to || "") || from === to) return [];
  const piece = chess.get(from);
  // A friendly piece on the destination may be captured on the next turn.
  // The controller still checks the actual legal move after the opponent moves.
  if (piece?.color !== color) return [];
  const x = from.charCodeAt(0), y = Number(from[1]);
  const dx = to.charCodeAt(0) - x, dy = Number(to[1]) - y;
  const ax = Math.abs(dx), ay = Math.abs(dy);
  const empty = !chess.get(to);
  const square = (file, rank) => String.fromCharCode(file) + rank;
  let possible = false;
  if (piece.type === "p") {
    const dir = color === "w" ? 1 : -1;
    possible = (ax === 1 && dy === dir) || (dx === 0 && empty &&
      (dy === dir || (y === (color === "w" ? 2 : 7) && dy === 2 * dir && !chess.get(square(x, y + dir)))));
  } else if (piece.type === "n") possible = ax * ay === 2;
  else if (piece.type === "k") {
    possible = Math.max(ax, ay) === 1;
    const rank = color === "w" ? 1 : 8;
    const rights = chess.fen().split(" ")[2];
    if (from === "e" + rank && dy === 0 && ax === 2) {
      const kingSide = dx > 0;
      const right = color === "w" ? (kingSide ? "K" : "Q") : (kingSide ? "k" : "q");
      possible = rights.includes(right) && (kingSide ? ["f", "g"] : ["d", "c", "b"]).every(file => !chess.get(file + rank));
    }
  } else {
    const diagonal = ax === ay;
    const straight = dx === 0 || dy === 0;
    possible = piece.type === "b" ? diagonal : piece.type === "r" ? straight : diagonal || straight;
    if (possible) for (let step = 1; step < Math.max(ax, ay); step += 1) {
      if (chess.get(square(x + Math.sign(dx) * step, y + Math.sign(dy) * step))) { possible = false; break; }
    }
  }
  if (!possible) return [];
  const prefix = from + to;
  return piece.type === "p" && /[18]$/.test(to) ? ["q", "r", "b", "n"].map(piece => prefix + piece) : [prefix];
}

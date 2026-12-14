// Board Vision uses real positions from the existing CC0 Lichess puzzle pack.
// This is a local exchange drill, not a Stockfish evaluation of the whole position.
export const VISION_MODES = {
  hanging: { label: "Hanging pieces", prompt: "Find enemy pieces you can capture for a material gain.", detail: "Count direct captures and recaptures on the target square. Ignore equal or losing trades and en passant." },
  undefended: { label: "Undefended pieces", prompt: "Find every enemy piece with no defender.", detail: "A defender is a friendly piece that attacks the square geometrically, even if pinned. Kings are not targets." },
  threats: { label: "Threat recognition", prompt: "Find your pieces the opponent could capture for a material gain.", detail: "Imagine the opponent moves next. Count direct captures and recaptures on the target square, excluding en passant." }
};
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const other = color => color === "w" ? "b" : "w";
const colorOf = piece => piece === piece.toUpperCase() ? "w" : "b";
const typeOf = piece => piece.toLowerCase();
const squareName = i => "abcdefgh"[i % 8] + (8 - Math.floor(i / 8));

function parseFen(fen) {
  const fields = String(fen || "").split(" ");
  const ranks = fields[0].split("/");
  if (ranks.length !== 8 || !["w", "b"].includes(fields[1])) return null;
  const board = [];
  for (const rank of ranks) {
    const row = [];
    for (const char of rank) {
      if (/^[1-8]$/.test(char)) row.push(...Array(Number(char)).fill(null));
      else if (/^[prnbqkPRNBQK]$/.test(char)) row.push(char);
      else return null;
    }
    if (row.length !== 8) return null;
    board.push(...row);
  }
  if (board.filter(p => p === "K").length !== 1 || board.filter(p => p === "k").length !== 1) return null;
  return { board, turn: fields[1] };
}

// Attack geometry deliberately includes pinned pieces (important for king safety).
function attacks(board, from, to) {
  const piece = board[from];
  if (!piece || from === to) return false;
  const dr = Math.floor(to / 8) - Math.floor(from / 8);
  const dc = to % 8 - from % 8;
  const ar = Math.abs(dr), ac = Math.abs(dc);
  switch (typeOf(piece)) {
    case "p": return ac === 1 && dr === (colorOf(piece) === "w" ? -1 : 1);
    case "n": return ar * ac === 2;
    case "k": return Math.max(ar, ac) === 1;
    case "b": if (ar !== ac) return false; break;
    case "r": if (dr !== 0 && dc !== 0) return false; break;
    case "q": if (dr !== 0 && dc !== 0 && ar !== ac) return false; break;
    default: return false;
  }
  const step = Math.sign(dr) * 8 + Math.sign(dc);
  for (let i = from + step; i !== to; i += step) if (board[i]) return false;
  return true;
}
function attackers(board, target, color) {
  const result = [];
  for (let i = 0; i < 64; i += 1) {
    if (board[i] && colorOf(board[i]) === color && attacks(board, i, target)) result.push(i);
  }
  return result;
}
function inCheck(board, color) {
  const king = board.indexOf(color === "w" ? "K" : "k");
  return king < 0 || attackers(board, king, other(color)).length > 0;
}
function capture(board, from, to) {
  const piece = board[from], victim = board[to];
  if (!piece || !victim || colorOf(piece) === colorOf(victim) || typeOf(victim) === "k") return null;
  const next = board.slice();
  const promotion = typeOf(piece) === "p" && (to < 8 || to >= 56);
  next[from] = null;
  next[to] = promotion ? (colorOf(piece) === "w" ? "Q" : "q") : piece;
  if (inCheck(next, colorOf(piece))) return null;
  return { board: next, gain: VALUES[typeOf(victim)] + (promotion ? 8 : 0) };
}

// Both sides may decline an exchange. Explore legal recaptures, not just the
// cheapest attacker: removing a piece can uncover an x-ray or expose its king.
function bestExchange(board, target, color, memo) {
  const victim = board[target];
  if (!victim || colorOf(victim) === color || typeOf(victim) === "k") return 0;
  const key = color + board.map(p => p || ".").join("");
  if (memo.has(key)) return memo.get(key);
  let best = 0;
  for (const from of attackers(board, target, color)) {
    const next = capture(board, from, target);
    if (!next) continue;
    const gain = next.gain - bestExchange(next.board, target, other(color), memo);
    best = Math.max(best, gain);
  }
  memo.set(key, best);
  return best;
}

export function visionTargets(fen, mode) {
  const position = parseFen(fen);
  if (!position || !Object.prototype.hasOwnProperty.call(VISION_MODES, mode)) return [];
  const { board, turn } = position;
  // Avoid positions with a forcing check, including hypothetical turn swaps.
  if (inCheck(board, "w") || inCheck(board, "b")) return [];
  const victimColor = mode === "threats" ? turn : other(turn);
  const result = [];
  for (let target = 0; target < 64; target += 1) {
    const piece = board[target];
    if (!piece || colorOf(piece) !== victimColor || typeOf(piece) === "k") continue;
    if (mode === "undefended" ? !attackers(board, target, victimColor).length :
      bestExchange(board, target, other(victimColor), new Map()) > 0) result.push(squareName(target));
  }
  return result;
}

export function visionBoardSquares(fen, orientation) {
  const position = parseFen(fen);
  if (!position) return [];
  const names = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
  const squares = position.board.map((piece, i) => ({
    square: squareName(i),
    label: squareName(i) + (piece ? `, ${colorOf(piece) === "w" ? "white" : "black"} ${names[typeOf(piece)]}` : ", empty")
  }));
  return orientation === "black" ? squares.reverse() : squares;
}

export function createVisionQueue(pack, mode, limit = 60, random = Math.random, recent = []) {
  const seen = new Set(Array.isArray(recent) ? recent : []);
  const unique = new Map();
  Object.values(pack || {}).forEach(rows => rows.forEach(([id, fen]) => {
    // Castling, en passant and clocks do not affect these direct exchanges.
    const key = fen.split(" ").slice(0, 2).join(" ");
    if (!unique.has(key)) unique.set(key, { id, fen });
  }));
  const candidates = Array.from(unique.values());
  for (let i = candidates.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const ordered = [...candidates.filter(p => !seen.has(p.id)), ...candidates.filter(p => seen.has(p.id))];
  const queue = [];
  for (const entry of ordered) {
    if (queue.length >= limit) break;
    const targets = visionTargets(entry.fen, mode);
    if (targets.length) queue.push({ ...entry, targets, turn: entry.fen.split(" ")[1] });
  }
  return queue;
}

export function recommendedVisionMode(priorities) {
  // Only recommend a category the review history actually measures.
  return (priorities || []).some(item => item.key === "hanging" || item.key === "opponent") ? "threats" : null;
}

export function newVisionScore() {
  return { correct: 0, wrong: 0, missed: 0, solved: 0, skipped: 0, streak: 0, bestStreak: 0 };
}
export function visionAccuracy(score) {
  const total = score.correct + score.wrong + score.missed;
  return total ? Math.round(score.correct / total * 100) : 0;
}
export function visionRushScore(score) {
  return Math.max(0, score.correct - score.wrong - score.missed);
}
export function recordVisionSelection(score, correct, complete) {
  if (!correct) return { ...score, wrong: score.wrong + 1, streak: 0 };
  const streak = score.streak + 1;
  return { ...score, correct: score.correct + 1, solved: score.solved + Number(complete), streak, bestStreak: Math.max(score.bestStreak, streak) };
}
export function recordVisionSkip(score, remaining) {
  return { ...score, missed: score.missed + remaining, skipped: score.skipped + 1, streak: 0 };
}
const storageKey = uid => "chessdrills.boardVision.v1." + (uid || "guest");
export function readVisionProgress(uid, storage) {
  try { const value = JSON.parse((storage || window.localStorage).getItem(storageKey(uid))); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch (_) { return {}; }
}
export function saveVisionProgress(uid, mode, timed, score, recent, storage, eligible = true) {
  try {
    const target = storage || window.localStorage;
    const progress = readVisionProgress(uid, target);
    const key = mode + (timed ? ".rush" : ".practice");
    const previous = progress[key] || {};
    const best = timed ? Math.max(Number(previous.best) || 0, eligible ? visionRushScore(score) : 0) : 0;
    progress[key] = { best, bestStreak: Math.max(Number(previous.bestStreak) || 0, score.bestStreak), recent: [...new Set([...recent, ...(Array.isArray(previous.recent) ? previous.recent : [])])].slice(0, 300) };
    target.setItem(storageKey(uid), JSON.stringify(progress));
    return { saved: true, best, personalBestStreak: progress[key].bestStreak };
  } catch (_) { return { saved: false, best: timed && eligible ? visionRushScore(score) : 0, personalBestStreak: score.bestStreak }; }
}

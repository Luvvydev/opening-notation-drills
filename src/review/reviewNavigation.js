import * as ChessModule from 'chess.js';
import { getPositionWinPercentage } from './positionEvaluation';
import { getDisplayClassification } from './trickyClassification';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;

// Slightly longer than the existing 185 ms review piece motion so every
// intermediate position has time to land before the next one starts.
export const GUIDED_REVIEW_STEP_MS = 210;

const keyClassifications = new Set(['brilliant', 'critical', 'tricky', 'blunder', 'mistake', 'miss']);

// Use the existing full-game analysis only. A large evaluation swing can also
// be worth discussing when a move received a less significant classification.
export function getKeyReviewPlies(moves = []) {
  if (!moves.length || moves.some(move => !move?.classification)) return [];
  return moves.reduce((plies, move, index) => {
    const classification = getDisplayClassification(move);
    const before = move.evaluationBefore;
    const after = move.evaluationAfter;
    const hasScore = position => Number.isFinite(position?.lines?.[0]?.cp) || Number.isFinite(position?.lines?.[0]?.mate);
    const turningPoint = classification !== 'book' && classification !== 'forced' &&
      hasScore(before) && hasScore(after) && Math.abs(getPositionWinPercentage(after) - getPositionWinPercentage(before)) >= 20;
    if (keyClassifications.has(classification) || turningPoint) plies.push(index + 1);
    return plies;
  }, []);
}

// The full move list and first/final position are always available.
export function stepReviewPly(ply, direction, total, keyPlies = null) {
  if (!keyPlies?.length) return Math.max(0, Math.min(total, ply + direction));
  if (direction > 0) return keyPlies.find(candidate => candidate > ply) ?? total;
  for (let index = keyPlies.length - 1; index >= 0; index -= 1) {
    if (keyPlies[index] < ply) return keyPlies[index];
  }
  return 0;
}


// The saved principal variation is SAN, not UCI. Replay it on a fresh board
// and stop on the first unavailable or illegal move. Never invent a line.
export function getReviewContinuation(fen, evaluation, limit = 4) {
  if (!fen || !evaluation?.lines?.[0]?.pv?.length) return [];
  try {
    const game = new Chess(fen);
    const moves = [];
    for (const san of evaluation.lines[0].pv.slice(0, limit)) {
      const applied = game.move(san);
      if (!applied) break;
      moves.push(applied.san);
    }
    return moves;
  } catch (_) { return []; }
}

// Open the engine's actual alternative on the position BEFORE the recorded
// move. Keep the original game and its selected move entirely unchanged.
export function getReviewAlternative(move, originPly) {
  const fen = move?.beforeFen;
  const bestUci = move?.bestMove || move?.evaluationBefore?.bestMove || move?.evaluationBefore?.lines?.[0]?.firstMove;
  const bestSan = move?.evaluationBefore?.lines?.[0]?.pv?.[0];
  if (!fen || !Number.isInteger(originPly) || originPly < 0 || (!bestUci && !bestSan)) return null;
  try {
    const game = new Chess(fen);
    const uci = m => m.from + m.to + (m.promotion || '');
    const legal = game.moves({ verbose: true }).find(candidate => bestUci ? uci(candidate) === bestUci : candidate.san === bestSan);
    if (!legal || uci(legal) === (move.uci || (move.from && move.to ? uci(move) : '')) || legal.san === move.san) return null;
    if (!game.move({ from: legal.from, to: legal.to, promotion: legal.promotion })) return null;
    return { originPly, fens: [fen, game.fen()], moves: [legal.san], cursor: 1 };
  } catch (_) { return null; }
}

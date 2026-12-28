import { getPositionWinPercentage } from './positionEvaluation';
import { getDisplayClassification } from './trickyClassification';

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

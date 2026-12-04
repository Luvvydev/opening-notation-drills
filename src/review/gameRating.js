import { clamp, getPositionWinPercentage } from './positionEvaluation';

// V1 heuristic, not a calibrated Elo model. Loss is in win-percentage points.
// Keep these assumptions local so they can be replaced by empirical calibration.
const REFERENCE_RATING = 1200;
const REFERENCE_LOSS = 6;
const RATING_SCALE = 650;
const PRIOR_MOVES = 8;
const MIN_MOVES = 5;

function validRating(value) {
  const rating = Number(value);
  return Number.isFinite(rating) && rating >= 100 && rating <= 4000 ? rating : null;
}

function validLine(line) {
  return Boolean(line && (Number.isFinite(line.cp) || Number.isFinite(line.mate)));
}

function chance(line, sign) {
  const white = getPositionWinPercentage({ lines: [line] });
  return sign === 1 ? white : 100 - white;
}

function estimateSide(moves, positions, players, side) {
  const own = validRating(players?.[side]?.rating);
  const opponent = validRating(players?.[side === 'white' ? 'black' : 'white']?.rating);
  const color = side === 'white' ? 'w' : 'b';
  const sign = color === 'w' ? 1 : -1;
  // The opponent is a small contextual adjustment, not a result-based rating.
  const baseline = own || REFERENCE_RATING;
  const context = opponent ? clamp((opponent - baseline) * 0.1, -100, 100) : 0;
  const expectedLoss = REFERENCE_LOSS * Math.exp((REFERENCE_RATING - baseline) / RATING_SCALE);
  let totalWeight = 0;
  let totalLoss = 0;
  let count = 0;

  moves.forEach((move, index) => {
    if (!move || move.color !== color || move.inBook || ['book', 'forced'].includes(move.classification)) return;
    const before = positions[index];
    const after = positions[index + 1];
    const best = before?.lines?.[0];
    const next = after?.lines?.[0];
    if (!validLine(best) || !validLine(next)) return;
    const bestChance = chance(best, sign);
    const nextChance = chance(next, sign);
    const matched = Boolean(move.uci && (before.bestMove || best.firstMove) === move.uci);
    const loss = matched ? 0 : Math.max(0, bestChance - nextChance);
    const alternative = before.lines[1];
    // MultiPV gaps are only a proxy for decision difficulty. Never infer a forced
    // move from missing alternatives (the review may have been run at MultiPV 1).
    const gap = validLine(alternative) && best.depth === alternative.depth
      ? Math.max(0, bestChance - chance(alternative, sign)) : 0;
    const previous = moves[index - 1];
    const recapture = Boolean(previous?.captured && move.captured && move.to === previous.to && matched);
    // Easy correct moves carry less evidence; actual mistakes are not discounted.
    let weight = 1;
    if (loss < 2) {
      if (recapture) weight *= 0.5;
      else weight *= 1 + Math.min(gap / 20, 0.5);
      if (bestChance >= 95 || bestChance <= 5) weight *= 0.5;
    }
    totalWeight += weight;
    totalLoss += weight * loss;
    count += 1;
  });

  if (count < MIN_MOVES || totalWeight < 3) return null;
  // Shrink short-game evidence toward the player's known rating (or a neutral
  // reference for unrated PGNs). Prevent perfect short games from exploding.
  const observedLoss = (totalLoss + PRIOR_MOVES * expectedLoss) / (totalWeight + PRIOR_MOVES);
  const adjustment = clamp(RATING_SCALE * Math.log(expectedLoss / Math.max(0.2, observedLoss)), -900, 900);
  const rating = clamp(Math.round((baseline + adjustment + context * totalWeight / (totalWeight + PRIOR_MOVES)) / 50) * 50, 100, 3200);
  return { rating, meaningfulMoves: count, lowConfidence: count < 12 || totalWeight < 10 || !own };
}

export function estimateGameRatings(moves, positions, players = {}) {
  if (!Array.isArray(moves) || !Array.isArray(positions) || positions.length !== moves.length + 1) {
    return { white: null, black: null };
  }
  return {
    white: estimateSide(moves, positions, players, 'white'),
    black: estimateSide(moves, positions, players, 'black'),
  };
}

import * as ChessModule from 'chess.js';
import { getPositionWinPercentage } from './positionEvaluation';
import { getCoachTeaching } from './reviewCoach';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
export const reviewColors = { book: '#b89b77', brilliant: '#22bba5', critical: '#79a9d6', tricky: '#a77ce5', best: '#81b64c', excellent: '#91b96b', good: '#91a96d', forced: '#a0a6ad', inaccuracy: '#e8c04c', mistake: '#ef9949', miss: '#ef6969', blunder: '#ed5555' };
function legalMove(game, uci, san) {
  return game.moves({ verbose: true }).find(m => uci ? m.from + m.to + (m.promotion || '') === uci : m.san === san);
}

// The coach and board share the same legally verified teaching evidence.
export const getReviewTeaching = getCoachTeaching;

// Independent, descriptive samples; these are not population-calibrated skill Elo ratings.
export function getReviewSkills(moves = []) {
  const result = { white: {}, black: {} };
  const categories = ['Opening', 'Tactics', 'Strategy', 'Endgame'];
  for (const side of ['white', 'black']) {
    const buckets = Object.fromEntries(categories.map(c => [c, []]));
    for (const move of moves || []) {
      if (move.color !== side[0] || !move.beforeFen || !move.classification || move.classification === 'forced' || !move.evaluationBefore?.lines?.length || !move.evaluationAfter?.lines?.length) continue;
      try {
        const game = new Chess(move.beforeFen);
        const pieces = game.board().flat().filter(Boolean);
        const nonPawn = pieces.reduce((n,p) => n + ({q:9,r:5,b:3,n:3}[p.type] || 0), 0);
        const best = legalMove(game, move.bestMove, move.evaluationBefore.lines[0].pv?.[0]);
        const tactical = best && (best.captured || /[+#]$/.test(best.san));
        const endgame = nonPawn <= 18;
        const opening = !endgame && (move.inBook || Number(move.beforeFen.split(' ')[5]) <= 10);
        const loss = Math.max(0, (getPositionWinPercentage(move.evaluationBefore) - getPositionWinPercentage(move.evaluationAfter)) * (side === 'white' ? 1 : -1));
        const quality = move.classification === 'book' ? 100 : Math.max(0, 100 - loss * 3);
        if (opening) buckets.Opening.push(quality);
        if (endgame) buckets.Endgame.push(quality);
        if (tactical && move.classification !== 'book') buckets.Tactics.push(quality);
        if (!opening && !endgame && best && !tactical && !move.isCapture && !/[+#]$/.test(move.san || '')) buckets.Strategy.push(quality);
      } catch (_) { /* Invalid or unavailable position: skip. */ }
    }
    categories.forEach(category => {
      const values = buckets[category];
      const score = values.length >= 3 ? Math.round(values.reduce((a,b) => a+b,0) / values.length) : null;
      result[side][category] = { count: values.length, score, grade: score === null ? 'none' : score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 55 ? 'needs' : 'poor' };
    });
  }
  return result;
}

import * as ChessModule from 'chess.js';
import { getPositionWinPercentage } from './positionEvaluation';
import { getDisplayClassification } from './trickyClassification';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
export const reviewColors = { book: '#b89b77', brilliant: '#22bba5', critical: '#79a9d6', tricky: '#a77ce5', best: '#81b64c', excellent: '#91b96b', good: '#91a96d', forced: '#a0a6ad', inaccuracy: '#e8c04c', mistake: '#ef9949', miss: '#ef6969', blunder: '#ed5555' };
const errors = ['inaccuracy', 'mistake', 'miss', 'blunder'];
const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

function legalMove(game, uci, san) {
  return game.moves({ verbose: true }).find(m => uci ? m.from + m.to + (m.promotion || '') === uci : m.san === san);
}

// Only show a continuation that is legal on the displayed, post-move board.
export function getReviewTeaching(move) {
  if (!move?.afterFen || !move.beforeFen || !move.classification) return null;
  try {
    const game = new Chess(move.afterFen);
    // The Tricky coach uses a verified conditional continuation, not a generic
    // error explanation or arrows for a future (not yet legal) tactic.
    if (getDisplayClassification(move) === 'tricky') return null;
    const after = move.evaluationAfter;
    const reply = legalMove(game, after?.bestMove || after?.lines?.[0]?.firstMove, after?.lines?.[0]?.pv?.[0]);
    if (errors.includes(move.classification) && reply && (reply.captured || /[+#]$/.test(reply.san))) {
      return { action: reply.san.endsWith('#') ? 'checkmate' : reply.captured ? 'capture' : 'idea', arrows: [{ from: reply.from, to: reply.to, tone: 'danger' }], text: `The engine suggests ${reply.san}${reply.captured ? `, capturing the ${names[reply.captured]}` : ''}${reply.san.endsWith('#') ? ' for checkmate' : reply.san.endsWith('+') ? ' with check' : ''}. Red shows the opponent's reply.` };
    }
    // A direct attack is a geometric relationship, not a claim that a capture wins material.
    if (errors.includes(move.classification) || move.classification === 'book') return null;
    const piece = game.get(move.to);
    if (!piece || piece.color !== move.color) return null;
    const from = move.to;
    const fx = from.charCodeAt(0), fy = Number(from[1]);
    const targets = [];
    game.board().forEach((row, r) => row.forEach((target, c) => {
      if (!target || target.color === piece.color || !['q', 'r', 'k'].includes(target.type)) return;
      const tx = 97 + c, ty = 8 - r, dx = tx - fx, dy = ty - fy;
      const diagonal = Math.abs(dx) === Math.abs(dy), straight = dx === 0 || dy === 0;
      let attacks = piece.type === 'n' ? Math.abs(dx * dy) === 2 : piece.type === 'p' ? Math.abs(dx) === 1 && dy === (piece.color === 'w' ? 1 : -1) : piece.type === 'k' ? Math.max(Math.abs(dx), Math.abs(dy)) === 1 : (piece.type === 'q' && (straight || diagonal)) || (piece.type === 'r' && straight) || (piece.type === 'b' && diagonal);
      if (attacks && ['q', 'r', 'b'].includes(piece.type)) {
        for (let x = fx + Math.sign(dx), y = fy + Math.sign(dy); x !== tx || y !== ty; x += Math.sign(dx), y += Math.sign(dy)) {
          if (game.get(String.fromCharCode(x) + y)) { attacks = false; break; }
        }
      }
      if (attacks) targets.push({ from, to: String.fromCharCode(tx) + ty, tone: 'pressure', type: target.type });
    }));
    targets.sort((a,b) => ['k','q','r'].indexOf(a.type) - ['k','q','r'].indexOf(b.type));
    const arrows = targets.slice(0, 2);
    return arrows.length ? { action: arrows.length === 2 ? 'double attack' : 'idea', arrows, text: `Orange shows direct pressure on ${arrows.map(a => `the ${names[a.type]} on ${a.to}`).join(' and ')}.` } : null;
  } catch (_) { return null; }
}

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

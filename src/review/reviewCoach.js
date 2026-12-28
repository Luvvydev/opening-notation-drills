import * as ChessModule from 'chess.js';
import { getPositionWinPercentage } from './positionEvaluation';
import { getDisplayClassification, trickyMotifLabels } from './trickyClassification';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const values = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const errors = ['inaccuracy', 'mistake', 'miss', 'blunder'];
const center = ['d4', 'e4', 'd5', 'e5'];
const sideName = color => color === 'w' ? 'White' : 'Black';
const opposite = color => color === 'w' ? 'b' : 'w';
const squareAt = (x, y) => x >= 0 && x < 8 && y >= 1 && y <= 8 ? String.fromCharCode(97 + x) + y : null;
const xy = square => [square.charCodeAt(0) - 97, Number(square[1])];
const fenPosition = fen => String(fen || '').split(' ').slice(0, 4).join(' ');
const uci = move => move.from + move.to + (move.promotion || '');
const list = items => items.length < 2 ? items.join('') : items.length === 2 ? items.join(' and ') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
const sentence = text => text ? text[0].toUpperCase() + text.slice(1) + '.' : '';

function boardMap(game) {
  const board = {};
  game.board().forEach((row, r) => row.forEach((piece, c) => {
    if (piece) board[squareAt(c, 8 - r)] = piece;
  }));
  return board;
}

// Geometric attacks, including pinned pieces. Never infer a legal capture or
// a material win from these alone. Legal continuations are replayed separately.
function attacks(board, from, to) {
  if (!from || !to || from === to || !board[from]) return false;
  const { type, color } = board[from];
  const [fx, fy] = xy(from), [tx, ty] = xy(to);
  const dx = tx - fx, dy = ty - fy;
  if (type === 'p') return Math.abs(dx) === 1 && dy === (color === 'w' ? 1 : -1);
  if (type === 'n') return Math.abs(dx * dy) === 2;
  if (type === 'k') return Math.max(Math.abs(dx), Math.abs(dy)) === 1;
  const diagonal = Math.abs(dx) === Math.abs(dy), straight = dx === 0 || dy === 0;
  if (!((type === 'q' && (straight || diagonal)) || (type === 'r' && straight) || (type === 'b' && diagonal))) return false;
  for (let x = fx + Math.sign(dx), y = fy + Math.sign(dy); x !== tx || y !== ty; x += Math.sign(dx), y += Math.sign(dy)) {
    if (board[squareAt(x, y)]) return false;
  }
  return true;
}

function legalChoice(game, evaluation, explicit) {
  const key = explicit || evaluation?.bestMove || evaluation?.lines?.[0]?.firstMove;
  const san = evaluation?.lines?.[0]?.pv?.[0];
  return game.moves({ verbose: true }).find(m => key ? uci(m) === key : san && m.san === san) || null;
}

function replay(fen, move) {
  if (!fen || !move) return null;
  const game = new Chess(fen);
  if (fenPosition(game.fen()) !== fenPosition(fen)) return null;
  const before = boardMap(game);
  const played = game.move(move.from && move.to
    ? { from: move.from, to: move.to, promotion: move.promotion }
    : move.san);
  if (!played || (move.color && played.color !== move.color)) return null;
  return { played, before, after: boardMap(game), game, beforeFen: fen };
}

function positionFor(move) {
  if (!move?.beforeFen || !move.afterFen) return null;
  try {
    const position = replay(move.beforeFen, move);
    return position && fenPosition(position.game.fen()) === fenPosition(move.afterFen) ? position : null;
  } catch (_) { return null; }
}

function targetsOf(position) {
  const { after, played } = position;
  return Object.keys(after).filter(to => after[to].color !== played.color && attacks(after, played.to, to))
    .sort((a, b) => (after[b].type === 'k' ? 100 : values[after[b].type]) - (after[a].type === 'k' ? 100 : values[after[a].type]));
}

function pinTarget(position) {
  const { after, played } = position;
  if (!['b', 'r', 'q'].includes(after[played.to]?.type)) return null;
  const king = Object.keys(after).find(s => after[s].type === 'k' && after[s].color !== played.color);
  if (!king) return null;
  return targetsOf(position).find(target => {
    if (after[target].type === 'k') return false;
    const [fx, fy] = xy(played.to), [tx, ty] = xy(target), [kx, ky] = xy(king);
    if (Math.sign(tx - fx) !== Math.sign(kx - tx) || Math.sign(ty - fy) !== Math.sign(ky - ty)) return false;
    const clear = { ...after };
    delete clear[target];
    return attacks(clear, played.to, king);
  }) || null;
}

function mateExplanation(position) {
  const { played, after } = position;
  const king = Object.keys(after).find(s => after[s].type === 'k' && after[s].color !== played.color);
  const checkers = Object.keys(after).filter(s => after[s].color === played.color && attacks(after, s, king));
  const intro = played.promotion
    ? `The pawn promotes to a ${names[played.promotion]} and delivers checkmate.`
    : played.captured ? `The ${names[played.piece]} captures the ${names[played.captured]} on ${played.to} and delivers checkmate.`
      : 'Checkmate. The king has no legal escape, and the check cannot be blocked or captured.';
  if (!king) return intro;
  const [kx, ky] = xy(king);
  const supports = {};
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const escape = squareAt(kx + dx, ky + dy);
      if (!escape || after[escape]?.color === opposite(played.color)) continue;
      const board = { ...after };
      delete board[king];
      delete board[escape];
      Object.keys(board).forEach(s => {
        if (board[s].color === played.color && !checkers.includes(s) && attacks(board, s, escape)) {
          (supports[s] || (supports[s] = [])).push(escape);
        }
      });
    }
  }
  const support = Object.keys(supports).sort((a, b) => supports[b].length - supports[a].length)[0];
  return support
    ? `${intro} The ${names[after[support].type]} on ${support} covers ${list(supports[support].sort())}.`
    : intro;
}

function passedPawn(position) {
  const { after, played } = position;
  if (played.piece !== 'p' || played.promotion) return false;
  const [x, y] = xy(played.to);
  return !Object.keys(after).some(s => {
    const [px, py] = xy(s);
    return after[s].type === 'p' && after[s].color !== played.color && Math.abs(x - px) <= 1 && (played.color === 'w' ? py > y : py < y);
  });
}

// Describes the actual move, not the grade. A threat is not a guaranteed win.
function movePurpose(position) {
  const { game, played, before, after, beforeFen } = position;
  const { from, to, piece, color, captured, promotion, flags } = played;
  if (game.in_checkmate()) return 'delivers checkmate';
  if (promotion) return `promotes the pawn to a ${names[promotion]}${game.in_check() ? ' with check' : ''}`;
  if (flags.includes('k') || flags.includes('q')) return `castles ${flags.includes('k') ? 'kingside' : 'queenside'}, moving the king away from the center and bringing the rook into play`;
  const targets = targetsOf(position);
  // A piece may be defended or the attacker may be pinned. Describe the
  // double attack without claiming that either target must be lost.
  const majorTargets = targets.filter(s => ['k', 'q', 'r'].includes(after[s].type));
  if (majorTargets.length >= 2) return `attacks both ${list(majorTargets.slice(0, 2).map(s => `the ${names[after[s].type]} on ${s}`))}`;
  const pin = pinTarget(position);
  if (pin) return `pins the ${names[after[pin].type]} on ${pin} to the king, restricting its movement`;
  if (captured) {
    const replies = game.moves({ verbose: true });
    const recapture = replies.some(m => m.to === to && m.captured);
    const capturedSquare = flags.includes('e') ? to[0] + from[1] : to;
    return `captures the ${names[captured]} on ${capturedSquare}${game.in_check() ? ' with check' : ''}${!recapture && !game.in_check() ? ', with no immediate legal recapture on ' + to : ''}`;
  }
  if (game.in_check()) return `gives check, requiring ${sideName(opposite(color))} to respond to the king attack`;
  const number = Number(beforeFen.split(' ')[5]);
  const controlled = center.filter(s => attacks(after, to, s));
  if (['n', 'b'].includes(piece) && from[1] === (color === 'w' ? '1' : '8') && number <= 12) {
    return `develops the ${names[piece]} from its back rank${controlled.length ? ' and controls ' + list(controlled) : ' to ' + to}`;
  }
  if (piece === 'p' && center.includes(to) && number <= 12) {
    // Compare newly opened bishop/queen diagonals, not an assumed opening plan.
    const opened = Object.keys(after).filter(s => {
      if (after[s].color !== color || !['b', 'q'].includes(after[s].type) || !before[s]) return false;
      // The vacated pawn square may now open a ray beyond it.
      const [sx, sy] = xy(s), [fx, fy] = xy(from);
      const beyond = squareAt(fx + Math.sign(fx - sx), fy + Math.sign(fy - sy));
      return beyond && attacks(after, s, beyond) && !attacks(before, s, beyond) && after[beyond]?.color !== color;
    });
    return `occupies ${to} in the center${controlled.length ? ' and controls ' + list(controlled) : ''}${opened.length ? ', opening a line for the ' + names[after[opened[0]].type] + ' on ' + opened[0] : ''}`;
  }
  if (passedPawn(position)) return `advances a passed pawn toward promotion; no opposing pawn is ahead of it on its file or either neighboring file`;
  if (majorTargets.length) return `attacks the ${names[after[majorTargets[0]].type]} on ${majorTargets[0]}`;
  if (['r', 'q'].includes(piece) && !Object.keys(after).some(s => s[0] === to[0] && after[s].type === 'p')) {
    return `places the ${names[piece]} on the open ${to[0]}-file, where no pawns block the file`;
  }
  const material = Object.values(after).reduce((sum, p) => sum + (p.type !== 'p' ? values[p.type] : 0), 0);
  const distance = s => Math.min(...center.map(c => { const [x,y] = xy(s), [cx,cy] = xy(c); return Math.max(Math.abs(x-cx), Math.abs(y-cy)); }));
  if (piece === 'k' && material <= 14 && distance(to) < distance(from)) return 'brings the king closer to the center in the endgame';
  const attackedBy = (board, square) => Object.keys(board).filter(s => board[s].color !== color && attacks(board, s, square));
  const priorAttackers = attackedBy(before, from);
  if (priorAttackers.length && !attackedBy(after, to).length && piece !== 'k') {
    const attacker = priorAttackers.sort((a,b) => values[before[b].type] - values[before[a].type])[0];
    return `moves the ${names[piece]} out of the attack from the ${names[before[attacker].type]} on ${attacker}`;
  }
  const newlyDefended = Object.keys(after).filter(s => s !== to && after[s].color === color && ['q','r','b','n','p'].includes(after[s].type) && attacks(after,to,s) && !attacks(before,from,s))
    .sort((a,b) => Number(attackedBy(after,b).length > 0) - Number(attackedBy(after,a).length > 0) || values[after[b].type] - values[after[a].type]);
  if (newlyDefended.length) return `adds protection to the ${names[after[newlyDefended[0]].type]} on ${newlyDefended[0]}`;
  if (controlled.length) return `places the ${names[piece]} on ${to}, controlling ${list(controlled)}`;
  const mobility = Object.keys(after).filter(s => after[s].color !== color && attacks(after, to, s));
  if (mobility.length) return `moves the ${names[piece]} to ${to}, attacking the ${names[after[mobility[0]].type]} on ${mobility[0]}`;
  return '';
}

function score(position, color) {
  const line = position?.lines?.[0], sign = color === 'w' ? 1 : -1;
  if (Number.isFinite(line?.mate) && line.mate !== 0) return Math.sign(line.mate) * sign * 10000;
  return Number.isFinite(line?.cp) ? line.cp * sign : null;
}

function evaluationDescription(value) {
  if (value >= 10000) return 'a forced mate in the engine analysis';
  if (value <= -10000) return 'a forced mate against this side in the engine analysis';
  if (value >= 200) return 'a clear advantage';
  if (value >= 60) return 'a small advantage';
  if (value > -60) return 'a roughly equal position';
  if (value > -200) return 'a small disadvantage';
  return 'a difficult position';
}

function evaluationExplanation(move) {
  const before = score(move.evaluationBefore, move.color), after = score(move.evaluationAfter, move.color);
  if (before === null || after === null) return '';
  const a = evaluationDescription(before), b = evaluationDescription(after);
  if (a !== b) return `The position changes from ${a} to ${b}.`;
  if (errors.includes(move.classification) && before > after) {
    return Math.abs(before) < 10000 && Math.abs(after) < 10000
      ? `The evaluation falls by ${((before - after) / 100).toFixed(1)} pawns for ${sideName(move.color)}.`
      : `${sideName(move.color)} still has ${b}.`;
  }
  return `The engine still evaluates ${sideName(move.color)} as having ${b}.`;
}

function replyEvidence(position, move) {
  const reply = legalChoice(position.game, move.evaluationAfter);
  if (!reply) return null;
  const next = replay(position.game.fen(), reply);
  if (!next) return null;
  const checkmate = next.game.in_checkmate();
  if (!checkmate && !reply.captured && !next.game.in_check()) return null;
  let text;
  if (checkmate) text = `${sideName(reply.color)} can play ${reply.san}, delivering checkmate.`;
  else if (reply.captured) {
    const recapture = next.game.moves({ verbose: true }).some(m => m.to === reply.to && m.captured);
    const capturedSquare = reply.flags.includes('e') ? reply.to[0] + reply.from[1] : reply.to;
    text = `${sideName(reply.color)} can play ${reply.san}, capturing the ${names[reply.captured]} on ${capturedSquare}${recapture ? '. A legal recapture is available.' : '. There is no immediate legal recapture on ' + reply.to + '.'}`;
  } else text = `${sideName(reply.color)} can respond with ${reply.san}, giving check.`;
  return { action: checkmate ? 'checkmate' : reply.captured ? 'capture' : 'idea', arrows: [{ from: reply.from, to: reply.to, tone: 'danger' }], text };
}

function teachingFor(move, position) {
  if (!position || !move.classification || position.game.in_checkmate() || position.game.in_stalemate() || getDisplayClassification(move) === 'tricky') return null;
  if (errors.includes(move.classification)) return replyEvidence(position, move);
  if (move.classification === 'book') return null;
  const arrows = targetsOf(position).filter(s => ['k', 'q', 'r'].includes(position.after[s].type)).slice(0, 2).map(to => ({ from: position.played.to, to, tone: 'pressure', type: position.after[to].type }));
  return arrows.length ? {
    action: arrows.length === 2 ? 'double attack' : 'idea', arrows,
    text: sentence(`The ${names[position.after[position.played.to].type]} on ${position.played.to} attacks ${list(arrows.map(a => `the ${names[a.type]} on ${a.to}`))}`),
  } : null;
}

// Reuse the verified move description for completed practice positions. No
// grading or engine claims are made here, and unavailable ideas stay silent.
export function describePracticeMove(fen, moveUci) {
  if (!fen || typeof moveUci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(moveUci)) return '';
  try {
    const position = replay(fen, { from: moveUci.slice(0, 2), to: moveUci.slice(2, 4), promotion: moveUci[4] });
    if (!position) return '';
    return position.game.in_checkmate() ? mateExplanation(position) : sentence(movePurpose(position));
  } catch (_) { return ''; }
}

export function getCoachTeaching(move) {
  try { return teachingFor(move, positionFor(move)); } catch (_) { return null; }
}

function bestAlternative(move, position) {
  if (!position) return null;
  const best = legalChoice(new Chess(move.beforeFen), move.evaluationBefore, move.bestMove);
  if (!best || uci(best) === uci(position.played)) return null;
  const alternative = replay(move.beforeFen, best);
  return alternative ? { san: best.san, purpose: movePurpose(alternative), mate: alternative.game.in_checkmate() } : null;
}

const titles = {
  book: 'is a book move', brilliant: 'is a brilliant sacrifice', critical: 'is a great move',
  best: 'is best', excellent: 'is excellent', good: 'is a good move', forced: 'is forced',
  inaccuracy: 'is an inaccuracy', mistake: 'is a mistake', miss: 'misses an opportunity', blunder: 'is a blunder',
};

export function getMoveInsight(move, classification, match) {
  if (!move) return { title: 'Load a game to review it', body: 'Pull recent games from Chess.com or Lichess, or paste a PGN.', tone: 'idle', bestSan: '' };
  const san = move.san || 'This move', grade = getDisplayClassification(move);
  const result = { title: titles[grade] ? `${san} ${titles[grade]}` : `Selected move: ${san}`, tone: titles[grade] ? grade : classification?.className || 'neutral', bestSan: '' };
  if (grade === 'tricky') return { ...result, title: `${san} is tricky`, tone: 'tricky', body: `Threat: ${trickyMotifLabels[move.tricky.kind] || 'a tactic'}. If ${move.tricky.reply}, ${move.tricky.punishment}. Best defense: ${move.tricky.defense}.` };
  const position = positionFor(move);
  if (!position) return { ...result, body: 'The board position is unavailable for a specific explanation.' };
  try {
    const { game } = position;
    if (game.in_checkmate()) return { ...result, title: `${san} delivers checkmate`, body: mateExplanation(position) };
    if (game.in_stalemate()) return { ...result, title: `${san} leads to stalemate`, body: 'The opposing king is not in check, but its side has no legal move. The game is drawn.' };
    if (!grade) {
      const purpose = sentence(movePurpose(position));
      return { ...result, body: purpose || 'Run analysis to evaluate this move.' };
    }
    const evaluation = evaluationExplanation(move);
    const teaching = teachingFor(move, position);
    const alternative = bestAlternative(move, position);
    if (alternative) result.bestSan = alternative.san;
    if (errors.includes(grade)) {
      const improvement = alternative ? alternative.mate ? `Instead, ${alternative.san} was checkmate in one.` : alternative.purpose ? `Instead, ${alternative.san} ${alternative.purpose}.` : `The stronger alternative was ${alternative.san}.` : '';
      // The alternative is on the previous board; the reply is legal on the displayed board.
      const before = score(move.evaluationBefore, move.color), after = score(move.evaluationAfter, move.color);
      const missedMate = before === 10000 && after !== null && after < 10000;
      const allowedMate = after === -10000 && before !== null && before > -10000;
      const consequence = missedMate ? 'The engine had found a forced mate before this move, but no longer finds one for this side.'
        : allowedMate ? 'The engine now finds a forced mate for the opponent.' : '';
      const body = [consequence || (teaching && !teaching.text.includes('legal recapture is available') ? '' : evaluation), teaching?.text, improvement].filter(Boolean).join(' ');
      return { ...result, body: body || 'The available analysis does not establish a specific tactical reason for this move grade.', teachingIncluded: Boolean(teaching) };
    }
    if (grade === 'brilliant' && move.sacrificedPiece && move.sacrificedSquare) {
      const reply = legalChoice(game, move.evaluationAfter);
      const line = move.evaluationAfter?.lines?.[0]?.pv;
      let continuation = '';
      if (reply && reply.to === move.sacrificedSquare && reply.captured && line?.[1]) {
        const taken = replay(game.fen(), reply);
        const response = taken && legalChoice(taken.game, { lines: [{ pv: [line[1]] }] });
        const responsePosition = response && replay(taken.game.fen(), response);
        const purpose = responsePosition && movePurpose(responsePosition);
        if (purpose) continuation = ` If ${reply.san}, ${response.san} ${purpose}.`;
      }
      return { ...result, body: `This offers the ${names[move.sacrificedPiece] || 'piece'} on ${move.sacrificedSquare} while preserving a strong continuation in deeper analysis.${continuation || ' Explore the continuation to see the compensation.'}` };
    }
    if (grade === 'forced' && new Chess(move.beforeFen).moves().length === 1) return { ...result, body: 'This is the only legal move in the position.' };
    const purpose = sentence(movePurpose(position));
    if (purpose) return { ...result, body: purpose, teachingIncluded: Boolean(teaching && /attacks both|^Attacks the/.test(purpose)) };
    if (grade === 'book') return { ...result, body: match?.lineName ? `This follows the recognized ${match.lineName} opening.` : 'This position follows a recognized opening line.' };
    return { ...result, body: evaluation || 'The available analysis does not establish a specific tactical or positional idea for this move.' };
  } catch (_) {
    return { ...result, body: 'The available analysis does not establish a reliable explanation for this move.' };
  }
}

// The overview is a game-level introduction. Keep move numbers, variations,
// tactical explanations and improvement instructions in Move Review.
function firstRun(values, predicate, length = 4) {
  let count = 0;
  const end = values.findIndex(value => {
    count = predicate(value) ? count + 1 : 0;
    return count === length;
  });
  return end < 0 ? -1 : end - length + 1;
}

function phaseOf(ply) {
  return ply < 16 ? 'early in the game' : ply < 60 ? 'in the middlegame' : 'late in the game';
}

export function getOverviewSummary(game, analysis) {
  const positions = analysis?.positions, moves = game?.moves || [];
  if (!moves.length || positions?.length !== moves.length + 1 || positions.some(p => !p?.lines?.length)) return 'The game summary will be available when analysis is complete.';
  const player = ['white', 'black'].includes(game.searchedPlayerSide) ? game.searchedPlayerSide[0] : null;
  const winner = game.result === '1-0' ? 'w' : game.result === '0-1' ? 'b' : null;
  const draw = game.result === '1/2-1/2';
  if (!winner && !draw) return 'The game has no recorded final result.';
  const perspective = player || winner || 'w';
  const subject = player ? 'You' : sideName(perspective);
  const won = winner === perspective;
  const fallback = draw ? 'The game ended in a draw.' : won ? `${subject} won.` : 'You lost.';
  // A single evaluation, or a last-move mate alone, says little about the
  // wider game. Require several positions before describing a lasting trend.
  if (moves.length < 8 || positions.some(p => score(p, perspective) === null)) return fallback;
  const values = positions.map(p => {
    const white = getPositionWinPercentage(p);
    return perspective === 'w' ? white : 100 - white;
  });
  const ahead = value => value >= 65;
  const behind = value => value <= 35;
  const firstLead = firstRun(values, ahead);
  const firstDeficit = firstRun(values, behind);
  const tail = values.slice(-Math.min(12, Math.max(5, Math.floor(values.length / 4))));
  const sustained = predicate => tail.filter(predicate).length >= Math.ceil(tail.length * 0.75);
  const endsAhead = sustained(ahead) && ahead(values[values.length - 1]);
  const endsBehind = sustained(behind) && behind(values[values.length - 1]);
  const balanced = values.filter(v => v > 35 && v < 65).length >= values.length * 0.8;

  if (draw) {
    if (firstLead >= 0 && firstDeficit >= 0) return 'Both sides had the advantage at different stages before the game ended in a draw.';
    if (firstLead >= 0) return `${subject} had the better position earlier, but the game ended in a draw.`;
    if (firstDeficit >= 0) return `${player ? 'Your opponent' : sideName(perspective === 'w' ? 'b' : 'w')} had the better position earlier, but the game ended in a draw.`;
    return balanced ? 'Neither side pulled far ahead in this closely contested draw.' : fallback;
  }

  if (won) {
    if (endsBehind) return `${subject} won despite being under pressure near the end of the game.`;
    if (endsAhead && firstDeficit >= 0 && firstDeficit < values.length - tail.length) {
      return `${subject} recovered from a difficult position and turned the game around to win.`;
    }
    if (endsAhead && firstLead >= 0) {
      const setback = values.findIndex((v, i) => i > firstLead + 3 && i < values.length - tail.length && v <= 50);
      if (setback >= 0) {
        const recovery = firstRun(values.slice(setback + 1), ahead);
        if (recovery >= 0) return `${subject} regained the advantage ${phaseOf(setback + 1 + recovery)} and held on to win.`;
      }
      return `${subject} took control ${phaseOf(firstLead)} and maintained the advantage on the way to victory.`;
    }
    if (balanced) return `${subject} came out on top in a closely contested game.`;
    return fallback;
  }

  if (endsAhead) return 'You lost despite having the better position near the end of the game.';
  if (firstLead >= 0 && endsBehind) return 'You lost after letting an earlier advantage slip away.';
  if (firstDeficit >= 0 && endsBehind) return 'You fell behind and struggled to regain control before losing.';
  if (balanced) return 'You lost a closely contested game.';
  return fallback;
}

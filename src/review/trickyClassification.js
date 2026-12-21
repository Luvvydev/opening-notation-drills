import * as ChessModule from 'chess.js';
import { getPositionWinPercentage } from './positionEvaluation';
import { getSacrificeCandidate } from './tacticalClassification';
import { findLineTactic } from './trainingTactics';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const values = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const files = 'abcdefgh';
const eligible = ['best', 'excellent', 'good', 'inaccuracy'];
const MAX_CANDIDATES = 16;
const MAX_SEARCHES = 56;
const MAX_REPLIES = 5;
const MAX_TIME = 35000;
const MAX_POLICY_CANDIDATES = 40;
// A dangerous reply need not be the most likely choice. Weight verified error
// probability by the size of its engine-confirmed punishment, in win-chance
// percentage points. These are provisional practical-danger thresholds.
const MIN_REPLY_PROBABILITY = .02;
const MIN_TRAP_PROBABILITY = .06;
const MIN_EXPECTED_PUNISHMENT = 3;
// A concrete piece trap can still be dangerous when compensation limits the
// engine swing. Require a substantial predicted risk and a verified piece loss.
const MIN_PIECE_TRAP_SWING = 10;
const MIN_PIECE_TRAP_PROBABILITY = .20;
const MIN_PIECE_TRAP_PUNISHMENT = 3;

export const trickyMotifLabels = {
  mate: 'checkmate', fork: 'a fork', discovered: 'a discovered attack',
  skewer: 'a skewer', sacrifice: 'a tactical sacrifice', pressure: 'a tactical opportunity',
};

// Presentation only: accuracy, weaknesses, training and Fair Play still use
// the original engine classification, even for an annotated inaccuracy.
export function getDisplayClassification(move) {
  return move?.tricky && eligible.includes(move.classification) ? 'tricky' : move?.classification;
}

const uci = move => move.from + move.to + (move.promotion || '');
const legal = (game, move) => game.moves({ verbose: true }).find(candidate => uci(candidate) === move);
const opposite = color => color === 'w' ? 'b' : 'w';
const chance = (line, color) => {
  const white = getPositionWinPercentage({ lines: [line] });
  return color === 'w' ? white : 100 - white;
};
const finiteScore = line => line && (Number.isFinite(line.cp) || Number.isFinite(line.mate));

function exactLine(result, depth, expected) {
  const root = expected || result?.bestMove;
  const line = result?.lines?.find(item => item.firstMove === root);
  return root && result?.bestMove === root && finiteScore(line) &&
    line.depth >= depth && line.pv?.length ? line : null;
}

// Hypothetical turn used ONLY to discover candidates, never to score a line.
// Cannot pass a check, and en passant is no longer available after a pass.
function threatBoard(game, color) {
  if (game.turn() === color) return new Chess(game.fen());
  if (game.in_check()) return null;
  const fields = game.fen().split(' ');
  fields[1] = color;
  fields[3] = '-';
  return new Chess(fields.join(' '));
}

function attacks(game, from, to, piece) {
  const x = files.indexOf(from[0]), y = Number(from[1]);
  const dx = files.indexOf(to[0]) - x, dy = Number(to[1]) - y;
  if (!dx && !dy) return false;
  if (piece.type === 'n') return Math.abs(dx * dy) === 2;
  if (piece.type === 'p') return Math.abs(dx) === 1 && dy === (piece.color === 'w' ? 1 : -1);
  if (piece.type === 'k') return Math.max(Math.abs(dx), Math.abs(dy)) === 1;
  const straight = dx === 0 || dy === 0, diagonal = Math.abs(dx) === Math.abs(dy);
  if (!((piece.type === 'q' && (straight || diagonal)) || (piece.type === 'r' && straight) || (piece.type === 'b' && diagonal))) return false;
  for (let i = x + Math.sign(dx), j = y + Math.sign(dy); i !== x + dx || j !== y + dy; i += Math.sign(dx), j += Math.sign(dy)) {
    if (game.get(files[i] + j)) return false;
  }
  return true;
}

function forkTargets(game, square, color) {
  const piece = game.get(square);
  if (!piece || piece.color !== color || piece.type === 'k') return [];
  const targets = [];
  game.board().forEach((row, r) => row.forEach((target, f) => {
    const to = files[f] + (8 - r);
    // Geometry is a cheap candidate; actual legal PV captures verify the gain.
    if (target && target.color !== color && target.type !== 'p' &&
        values[target.type] >= values[piece.type] && attacks(game, square, to, piece)) targets.push(to);
  }));
  return targets.sort();
}

function motifForMove(game, move) {
  if (move.san.endsWith('#')) return { kind: 'mate', move: uci(move) };
  const next = new Chess(game.fen());
  if (!next.move(move)) return null;
  const targets = forkTargets(next, move.to, move.color);
  if (targets.length >= 2) return { kind: 'fork', move: uci(move), square: move.to, targets };
  if (move.san.endsWith('+')) {
    const kind = findLineTactic(game, move);
    if (kind === 'discovered' || kind === 'skewer') return { kind, move: uci(move) };
  }
  return null;
}

function prospectiveMotifs(game, color) {
  const board = threatBoard(game, color);
  if (!board) return [];
  // A fork must attack two valuable pieces; quiet tactical setup moves count.
  return board.moves({ verbose: true }).flatMap(move => {
    if (move.piece === 'k' && !/[+#]$/.test(move.san)) return [];
    const motif = motifForMove(board, move);
    return motif ? [motif] : [];
  });
}

function sameMotif(a, b) {
  return a.kind === b.kind && a.move === b.move &&
    (!a.targets || a.targets.join(',') === (b.targets || []).join(','));
}

function isRetreat(move) {
  return move.color === 'w' ? Number(move.to[1]) < Number(move.from[1]) : Number(move.to[1]) > Number(move.from[1]);
}

function createdMotifs(before, played, after, beforeEval, afterEval) {
  const existing = prospectiveMotifs(before, played.color);
  const threats = prospectiveMotifs(after, played.color).filter(motif => !existing.some(old => sameMotif(old, motif)));
  const direct = forkTargets(after, played.to, played.color);
  const prior = forkTargets(before, played.from, played.color);
  if (direct.length >= 2 && direct.some(square => !prior.includes(square))) {
    threats.push({ kind: 'fork', direct: true, square: played.to, targets: direct });
  }
  const offer = getSacrificeCandidate(beforeEval, afterEval, {
    ...played, beforeFen: before.fen(), afterFen: after.fen(),
  }, getPositionWinPercentage);
  if (offer) threats.push({ kind: 'sacrifice', square: offer.square });
  return threats;
}

// Quiet moves can unpin a piece, defend a contested square or prepare a
// multi-move attack. A null turn is only a discovery aid, not an evaluation.
function createsPressure(before, after, played) {
  const next = threatBoard(after, played.color);
  if (next) {
    const prior = new Set(before.moves({ verbose: true }).filter(m => m.captured || /[+#]$/.test(m.san)).map(uci));
    if (next.moves({ verbose: true }).some(m => (m.captured || /[+#]$/.test(m.san)) && !prior.has(uci(m)))) return true;
  }
  const piece = after.get(played.to);
  if (!piece) return false;
  const oldPiece = before.get(played.from);
  const opponentCaptures = new Set(after.moves({ verbose: true }).filter(m => m.captured).map(m => m.to));
  return after.board().some((row, r) => row.some((target, f) => {
    if (!target) return false;
    const square = files[f] + (8 - r);
    if (target.color === played.color && !opponentCaptures.has(square)) return false;
    if (attacks(after, played.to, square, piece) && !attacks(before, played.from, square, oldPiece)) return true;
    // A newly controlled square near the king can support a mating net.
    if (target.type !== 'k' || target.color === played.color) return false;
    return [-1, 0, 1].some(dx => [-1, 0, 1].some(dy => {
      const file = files[f + dx], rank = 8 - r + dy;
      if (!file || rank < 1 || rank > 8) return false;
      const to = file + rank;
      return attacks(after, played.to, to, piece) && !attacks(before, played.from, to, oldPiece);
    }));
  }));
}

function candidateFor(move, previous) {
  if (!eligible.includes(move.classification) || move.inBook || move.promotion ||
      !move.beforeFen || !move.afterFen || !move.uci) return null;
  const beforeLine = move.evaluationBefore?.lines?.[0], afterLine = move.evaluationAfter?.lines?.[0];
  if (!finiteScore(beforeLine) || !finiteScore(afterLine) ||
      Number.isFinite(beforeLine.mate) || Number.isFinite(afterLine.mate)) return null;
  if (chance(afterLine, move.color) < 25 || chance(afterLine, move.color) > 95) return null;
  const before = new Chess(move.beforeFen);
  const played = legal(before, move.uci);
  if (!played || before.moves().length <= 1 || played.promotion ||
      (played.captured && previous?.captured && previous.to === played.to)) return null;
  const after = new Chess(before.fen());
  after.move(played);
  if (after.fen() !== move.afterFen || after.game_over()) return null;
  const motifs = createdMotifs(before, played, after, move.evaluationBefore, move.evaluationAfter);
  const pressure = createsPressure(before, after, played);
  if (!motifs.length && !pressure) return null;
  return { move, before, after, played, motifs, pressure };
}

function material(game, color) {
  return game.board().flat().reduce((sum, piece) => sum + (piece && piece.type !== 'k'
    ? values[piece.type] * (piece.color === color ? 1 : -1) : 0), 0);
}

// A branch is evidence only if the SAN PV replays legally and the specific
// threat is actually realized. A geometric attack alone is not a winning fork.
function verifyThreat(candidate, line, replyUci) {
  const { after, move, motifs } = candidate;
  const game = new Chess(after.fen());
  const reply = legal(game, replyUci);
  if (!reply || !line.pv?.length || line.pv[0] !== reply.san) return null;
  const initialMaterial = material(game, move.color);
  const accepted = motifs.find(motif => motif.kind === 'sacrifice' && reply.captured && reply.to === motif.square);
  let matched = null, punishment = null, gained = false;
  let attacked = null;
  for (let i = 0; i < Math.min(line.pv.length, 7); i += 1) {
    const step = game.moves({ verbose: true }).find(option => option.san === line.pv[i]);
    if (!step) return null;
    if (i === 1) {
      punishment = step.san;
      const actual = motifForMove(game, step);
      matched = motifs.find(motif => !motif.direct && motif.kind !== 'sacrifice' && actual &&
        sameMotif(motif, actual));
      if (matched?.kind === 'fork') attacked = { square: step.to, targets: actual.targets };
      if (!matched) {
        const direct = motifs.find(motif => motif.direct && step.from === motif.square &&
          step.captured && motif.targets.includes(step.to));
        if (direct) matched = direct;
      }
      if (!matched && accepted && (actual || step.captured || Number.isFinite(line.mate))) matched = accepted;
      if (!matched) return null;
    }
    game.move(step);
    if (matched && attacked && step.color === move.color && step.from === attacked.square &&
        step.captured && attacked.targets.includes(step.to)) attacked = null;
    if (game.in_checkmate() && step.color === move.color) return { kind: matched?.kind || 'mate', reply: reply.san, punishment, line: line.pv.slice(0, i + 1) };
    // Measure after the defender's response, or a terminal capture without a
    // legal recapture. This avoids counting a normal exchange as a gain.
    if (i >= 1) gained = material(game, move.color) - initialMaterial >= 2 &&
      (step.color !== move.color || !game.moves({ verbose: true }).some(next => next.captured && next.to === step.to));
  }
  const forcedMate = Number.isFinite(line.mate) && line.mate * (move.color === 'w' ? 1 : -1) > 0;
  if (matched && ((gained && !attacked) || forcedMate)) {
    return { kind: matched.kind, reply: reply.san, punishment, line: line.pv.slice(0, 7) };
  }
  return null;
}

// The existing motif verifier handles immediate forks and mates. Also allow
// longer forced attacks, unpins and positional sacrifices, but only with a
// legal engine continuation and a concrete consequence in that continuation.
function verifyPracticalThreat(candidate, line, replyUci) {
  const game = new Chess(candidate.after.fen());
  const reply = legal(game, replyUci);
  if (!reply || line.pv?.[0] !== reply.san || line.pv.length < 2) return null;
  const color = candidate.move.color;
  const initial = material(game, color);
  const offered = candidate.motifs.find(m => m.kind === 'sacrifice' && reply.captured && reply.to === m.square);
  let punishment, accepted = false, forcing = false, gained = false, routineRecapture = false;
  const variation = line.pv.slice(0, 10);
  for (let i = 0; i < variation.length; i += 1) {
    const step = game.moves({ verbose: true }).find(m => m.san === variation[i]);
    if (!step) return null;
    game.move(step);
    if (i === 1) {
      punishment = step.san;
      accepted = !!offered && !!step.captured;
      // Do not call a routine recapture of a more valuable attacker a trap.
      routineRecapture = !!reply.captured && !!step.captured && step.to === reply.to &&
        values[reply.piece] >= values[reply.captured] && !accepted;
      const piece = game.get(step.to);
      forcing = !!step.captured || /[+#]$/.test(step.san) || game.board().some((row, r) => row.some((target, f) =>
        target && target.color !== color && target.type !== 'p' && attacks(game, step.to, files[f] + (8 - r), piece)));
    }
    if (i >= 2 && step.color !== color && material(game, color) - initial >= 1) gained = true;
    if (i >= 1 && step.color === color && material(game, color) - initial >= 1 &&
        !game.moves({ verbose: true }).some(next => next.captured && next.to === step.to)) gained = true;
  }
  const mate = Number.isFinite(line.mate) && line.mate * (color === 'w' ? 1 : -1) > 0;
  const kind = forcing && mate ? 'mate' : accepted ? 'sacrifice' : forcing && gained && !routineRecapture ? 'pressure' : null;
  return kind ? { kind, reply: reply.san, punishment, line: variation } : null;
}

// Detect a specific quiet setup: the played piece newly guards a capture
// square of an opponent minor/major piece. A subsequent pawn attack must
// actually win that piece in a legal PV, including the opponent's response.
// This is narrower than merely seeing an attack or a favorable engine score.
function verifyPieceTrap(candidate, line, replyUci) {
  const { before, after, played, move } = candidate;
  if (played.captured || /[+#]$/.test(played.san)) return null;
  const game = new Chess(after.fen());
  const reply = legal(game, replyUci);
  if (!reply || line.pv?.[0] !== reply.san || line.pv.length < 4) return null;
  game.move(reply);
  const attack = game.moves({ verbose: true }).find(step => step.san === line.pv[1]);
  if (!attack || attack.piece !== 'p' || attack.captured) return null;
  const initialMaterial = material(game, move.color);
  // Compare to the position before the reply as well, so an unrelated
  // material concession on the reply cannot manufacture a piece trap.
  const baseline = Math.max(initialMaterial, material(after, move.color));
  game.move(attack);
  const pawn = game.get(attack.to);
  const movedPiece = after.get(played.to);
  const oldPiece = before.get(played.from);
  const targets = [];
  game.board().forEach((row, r) => row.forEach((piece, f) => {
    const square = files[f] + (8 - r);
    if (!piece || piece.color === move.color || !['n', 'b', 'r', 'q'].includes(piece.type) ||
        before.get(square)?.type !== piece.type || after.get(square)?.color !== piece.color ||
        !attacks(game, attack.to, square, pawn)) return;
    const guardedCapture = after.board().some((rank, y) => rank.some((guarded, x) => {
      const to = files[x] + (8 - y);
      return guarded && guarded.color === move.color &&
        attacks(after, square, to, piece) && attacks(after, played.to, to, movedPiece) &&
        !attacks(before, played.from, to, oldPiece);
    }));
    if (guardedCapture) targets.push(square);
  }));
  if (!targets.length) return null;
  let captured = false, won = false;
  const variation = line.pv.slice(0, 10);
  for (let i = 2; i < variation.length; i += 1) {
    const step = game.moves({ verbose: true }).find(option => option.san === variation[i]);
    if (!step) return null;
    if (step.color !== move.color && targets.includes(step.from)) targets.splice(targets.indexOf(step.from), 1);
    if (step.color === move.color && step.from === attack.to && step.captured && targets.includes(step.to)) captured = true;
    game.move(step);
    if (captured && material(game, move.color) - baseline >= 2 &&
        (step.color !== move.color || !game.moves({ verbose: true }).some(next => next.captured && next.to === step.to))) {
      won = true;
    }
  }
  return won ? { kind: 'pressure', reply: reply.san, punishment: attack.san, line: variation } : null;
}

// Maia is conditioned on a Lichess scale. Imported ratings are provisional
// inputs, not calibrated cross-site equivalents. Unknown ratings use 1200.
export function trickyRatings(game) {
  const rating = (tag, side) => {
    const header = Number(game.headers?.[tag]);
    const imported = Number(game.importedRatings?.[side]);
    const value = Number.isFinite(header) && header > 0 ? header : imported;
    return Number.isFinite(value) && value > 0 ? Math.max(600, Math.min(2600, value)) : 1200;
  };
  return { w: rating('WhiteElo', 'white'), b: rating('BlackElo', 'black') };
}

function createPredictor(isCurrent, deadline) {
  let worker, id = 0;
  return {
    async predict(request) {
      if (!isCurrent() || Date.now() >= deadline) throw new Error('Tricky analysis stopped');
      if (!worker) worker = new window.Worker('/engines/human-model/worker.js', { type: 'module' });
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const finish = (error, moves) => {
          window.clearInterval(timer);
          worker.onmessage = null;
          worker.onerror = null;
          if (error) reject(error);
          else resolve(moves);
        };
        const cancel = () => finish(new Error('Maia prediction unavailable'));
        const timer = window.setInterval(() => {
          if (!isCurrent() || Date.now() >= deadline) cancel();
        }, 100);
        worker.onerror = cancel;
        worker.onmessage = ({ data }) => {
          if (data?.id !== requestId) return;
          if (data.failed || !Array.isArray(data.moves)) cancel();
          else finish(null, data.moves);
        };
        try { worker.postMessage({ ...request, id: requestId }); } catch (_) { cancel(); }
      });
    },
    dispose() { if (worker) worker.terminate(); },
  };
}

function getPolicy(raw, board) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const allowed = new Set(board.moves({ verbose: true }).map(uci));
  const result = new Map();
  for (const pair of raw) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [move, probability] = pair;
    if (!allowed.has(move) || result.has(move) || !Number.isFinite(probability) || probability < 0 || probability > 1) return null;
    result.set(move, probability);
  }
  const total = [...result.values()].reduce((sum, probability) => sum + probability, 0);
  // Never inflate a partial distribution into apparent opponent difficulty.
  return total >= .99 && total <= 1.001 ? result : null;
}

// Optional, bounded pass for full Game Review only. Search each plausible
// reply explicitly; an omitted MultiPV line is NOT proof that it is bad.
export async function annotateTrickyMoves(game, moves, options) {
  const { depth, evaluateFen, isCurrent, requestId, onProgress, predict } = options;
  const result = moves.map(move => ({ ...move, tricky: null }));
  const deadline = Date.now() + MAX_TIME;
  let searches = 0;
  const current = () => isCurrent() && Date.now() < deadline;
  const predictor = predict ? { predict, dispose() {} } : createPredictor(isCurrent, deadline);
  const ratings = trickyRatings(game);
  const targetDepth = Math.min(16, Math.max(12, depth + 2));
  const evaluate = async (fen, searchMove) => {
    if (!current() || searches >= MAX_SEARCHES) return null;
    searches += 1;
    const response = await evaluateFen(fen, {
      depth: targetDepth, multiPv: 1, requestId,
      ...(searchMove ? { searchMoves: [searchMove] } : {}),
    });
    return current() ? exactLine(response, targetDepth, searchMove) : null;
  };
  try {
    const candidates = [];
    for (let index = 0; index < result.length && current(); index += 1) {
      try {
        const candidate = candidateFor(result[index], result[index - 1]);
        if (candidate) candidates.push({ ...candidate, index });
      } catch (_) { /* Invalid position: leave its original grade. */ }
      // Yield occasionally even when candidate detection works from local boards.
      if (index % 3 === 2) await new Promise(resolve => setTimeout(resolve, 0));
    }
    // Rank candidates using the full predicted defender distribution and
    // already-computed engine lines, not the actual historical reply.
    candidates.sort((a, b) => Number(b.motifs.some(m => m.kind === 'mate' || m.kind === 'sacrifice')) -
      Number(a.motifs.some(m => m.kind === 'mate' || m.kind === 'sacrifice')) ||
      b.motifs.length - a.motifs.length || Number(isRetreat(a.played)) - Number(isRetreat(b.played)));
    const ranked = [];
    for (const candidate of candidates.slice(0, MAX_POLICY_CANDIDATES)) {
      if (!current()) break;
      const { move, before, after } = candidate;
      const history = game.positions.slice(Math.max(0, move.ply - 8), move.ply - 1).map(position => position.fen);
      const selfElo = ratings[move.color], oppoElo = ratings[opposite(move.color)];
      const playedPolicy = getPolicy(await predictor.predict({ fen: move.beforeFen, priorFens: history, selfElo, oppoElo }), before);
      const playedProbability = playedPolicy?.get(move.uci);
      const offer = candidate.motifs.some(m => m.kind === 'sacrifice');
      if (playedProbability === undefined || playedProbability >= (offer ? .40 : .25)) continue;
      const replyPolicy = getPolicy(await predictor.predict({
        fen: move.afterFen, priorFens: [...history, move.beforeFen].slice(-7),
        selfElo: oppoElo, oppoElo: selfElo,
      }), after);
      if (!replyPolicy) continue;
      const initialDefense = move.evaluationAfter.lines[0];
      const defenseProbability = replyPolicy.get(move.evaluationAfter.bestMove || initialDefense.firstMove) || 0;
      const knownRisk = move.evaluationAfter.lines.slice(1).reduce((sum, line) =>
        sum + (replyPolicy.get(line.firstMove) || 0) * Math.max(0, chance(line, move.color) - chance(initialDefense, move.color)), 0);
      const legalReplies = new Map(after.moves({ verbose: true }).map(step => [uci(step), step]));
      const temptingOffer = [...replyPolicy].reduce((sum, [reply, probability]) => {
        const step = legalReplies.get(reply);
        return sum + (step?.captured && candidate.motifs.some(m => m.kind === 'sacrifice' && m.square === step.to) ? probability : 0);
      }, 0);
      const likelyMistake = Math.max(0, ...[...replyPolicy].filter(([reply]) => reply !== (move.evaluationAfter.bestMove || initialDefense.firstMove)).map(([, probability]) => probability));
      const score = knownRisk + 20 * temptingOffer + 8 * likelyMistake + 3 * (1 - defenseProbability) +
        (candidate.motifs.some(m => m.kind === 'mate') ? 8 : 0) - 4 * playedProbability;
      ranked.push({ ...candidate, playedProbability, replyPolicy, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    const queue = ranked.slice(0, MAX_CANDIDATES);
    for (let index = 0; index < queue.length && current() && searches < MAX_SEARCHES; index += 1) {
      const candidate = queue[index];
      const { move, before, after, playedProbability, replyPolicy } = candidate;
      try {
        const root = await evaluate(move.beforeFen);
        const defense = await evaluate(move.afterFen);
        if (!root || !defense || !Number.isFinite(root.cp) || !Number.isFinite(defense.cp)) continue;
        const loss = chance(root, move.color) - chance(defense, move.color);
        if (loss > 13 || Math.abs(root.cp - defense.cp) > 180 ||
            chance(defense, move.color) < 25 || chance(defense, move.color) > 95) continue;
        const bestOrEqual = root.firstMove === move.uci || move.classification === 'best';
        if (bestOrEqual && (replyPolicy.get(defense.firstMove) || 0) > .25) continue;
        // A moderately plausible best move needs stronger, concrete piece-trap
        // evidence rather than the generic tactical-pressure path.
        const requiresPieceTrap = bestOrEqual && playedProbability >= .18;
        const best = legal(before, root.firstMove);
        const defenseMove = legal(after, defense.firstMove);
        if (!best || !defenseMove || defense.pv[0] !== defenseMove.san) continue;
        const bestAfter = new Chess(before.fen());
        bestAfter.move(best);
        const bestKinds = new Set(createdMotifs(before, best, bestAfter,
          { lines: [root] }, { lines: [root] }).map(motif => motif.kind));
        // An identical immediate mate in a better move is not a special setup.
        if (!bestOrEqual && bestKinds.has('mate') && candidate.motifs.some(m => m.kind === 'mate')) continue;

        const replies = [...replyPolicy].filter(([reply, probability]) => reply !== defense.firstMove && probability >= MIN_REPLY_PROBABILITY)
          .sort((a, b) => b[1] - a[1]).slice(0, MAX_REPLIES);
        if (replies.reduce((sum, [, probability]) => sum + probability, 0) < MIN_TRAP_PROBABILITY) continue;
        let trapProbability = 0, expectedPunishment = 0, example = null;
        let pieceTrapProbability = 0, pieceTrapPunishment = 0, pieceTrapExample = null;
        const standardVerified = () => !requiresPieceTrap && example &&
          trapProbability >= MIN_TRAP_PROBABILITY && expectedPunishment >= MIN_EXPECTED_PUNISHMENT &&
          (example.kind === 'mate' || (trapProbability >= .20 && expectedPunishment >= 5));
        const pieceTrapVerified = () => pieceTrapExample &&
          pieceTrapProbability >= MIN_PIECE_TRAP_PROBABILITY && pieceTrapPunishment >= MIN_PIECE_TRAP_PUNISHMENT;
        for (const [reply, probability] of replies) {
          const line = await evaluate(move.afterFen, reply);
          if (!line) continue;
          const punishmentSwing = chance(line, move.color) - chance(defense, move.color);
          if (punishmentSwing >= MIN_PIECE_TRAP_SWING) {
            const pieceTrap = verifyPieceTrap(candidate, line, reply);
            if (pieceTrap) {
              pieceTrapProbability += probability;
              pieceTrapPunishment += probability * punishmentSwing;
              if (!pieceTrapExample) pieceTrapExample = pieceTrap;
            }
          }
          if (punishmentSwing >= 14 && !requiresPieceTrap) {
            const threat = verifyThreat(candidate, line, reply) || verifyPracticalThreat(candidate, line, reply);
            if (threat) {
              trapProbability += probability;
              expectedPunishment += probability * punishmentSwing;
              if (!example) example = threat;
            }
          }
          if (standardVerified() || pieceTrapVerified()) break;
        }
        if (current() && (standardVerified() || pieceTrapVerified())) {
          const usePieceTrap = !standardVerified();
          result[candidate.index].tricky = { ...(usePieceTrap ? pieceTrapExample : example), defense: defenseMove.san,
            playedProbability, trapProbability: usePieceTrap ? pieceTrapProbability : trapProbability,
            expectedPunishment: usePieceTrap ? pieceTrapPunishment : expectedPunishment, version: 3 };
        }
      } catch (_) {
        // Model/engine failures are optional evidence failures, not review failures.
        // Leave remaining moves unannotated instead of retrying a broken worker.
        break;
      } finally {
        if (onProgress && isCurrent()) onProgress(index + 1, queue.length);
      }
    }
  } catch (_) {
    // Prediction may fail during candidate ranking as well as verification.
  } finally { predictor.dispose(); }
  return result;
}

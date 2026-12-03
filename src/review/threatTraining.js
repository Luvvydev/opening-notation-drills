import * as ChessModule from 'chess.js';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const names = { n: 'knight', b: 'bishop', r: 'rook', q: 'queen', p: 'pawn', k: 'king' };

// Deliberately narrow: only immediate, legal, unrecapturable piece captures
// supported by the engine after a costly non-capture. No speculative motifs.
export function findMaterialThreat(move) {
  if (!move || !move.beforeFen || !move.uci || move.inBook || !['mistake', 'blunder', 'miss'].includes(move.classification)) return null;
  const before = move.evaluationBefore && move.evaluationBefore.lines && move.evaluationBefore.lines[0];
  const after = move.evaluationAfter && move.evaluationAfter.lines && move.evaluationAfter.lines[0];
  if (!before || !after || !Number.isFinite(before.cp) || !Number.isFinite(after.cp)) return null;
  const loss = (before.cp - after.cp) * (move.color === 'b' ? -1 : 1);
  if (loss < 150 || before.cp * (move.color === 'b' ? -1 : 1) < -300) return null;
  try {
    const game = new Chess(move.beforeFen);
    const played = game.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), promotion: move.uci[4] || undefined });
    if (!played || played.color !== move.color || played.captured || played.promotion) return null;
    const fen = game.fen();
    const reply = after.firstMove || move.evaluationAfter.bestMove;
    if (!reply) return null;
    const captures = game.moves({ verbose: true }).filter((candidate) => {
      if (!['n', 'b', 'r', 'q'].includes(candidate.captured)) return false;
      game.move(candidate);
      const recapture = game.moves({ verbose: true }).some((response) => response.to === candidate.to && response.captured);
      game.undo();
      return !recapture;
    });
    const best = captures.find((candidate) => candidate.from + candidate.to + (candidate.promotion || '') === reply);
    if (!best || new Set(captures.map((candidate) => candidate.to)).size !== 1) return null;
    return { fen, target: best.to, attacker: best.from, capture: reply, captureSan: best.san, pieceName: names[best.captured], attackerName: names[best.piece], loss };
  } catch (_) {
    return null;
  }
}

// Replay only verified, contiguous game moves. The first move of a game
// naturally has no preceding opponent move.
export function buildThreatReplay(move, previousMove, finalFen) {
  try {
    const game = new Chess(move.beforeFen);
    const played = game.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), promotion: move.uci[4] || undefined });
    if (!played || game.fen() !== finalFen) return null;
    const replay = { fens: [move.beforeFen, finalFen], moves: [played] };
    if (previousMove && previousMove.color !== move.color && previousMove.ply === move.ply - 1 && previousMove.beforeFen && previousMove.uci) {
      try {
        const prior = new Chess(previousMove.beforeFen);
        const opponent = prior.move({ from: previousMove.uci.slice(0, 2), to: previousMove.uci.slice(2, 4), promotion: previousMove.uci[4] || undefined });
        if (opponent && prior.fen() === move.beforeFen) {
          replay.fens.unshift(previousMove.beforeFen);
          replay.moves.unshift(opponent);
        }
      } catch (_) { /* Keep the verified player move if earlier context is invalid. */ }
    }
    return replay;
  } catch (_) { return null; }
}

// Only use legal, engine-supported moves. Mate exercises are mate in one;
// forks are checking knight forks with a valuable, unrecapturable follow-up.
const uci = m => m.from + m.to + (m.promotion || '');
const score = (line, color) => (Number.isFinite(line?.mate) ? Math.sign(line.mate) * 10000 : line?.cp) * (color === 'b' ? -1 : 1);
function checkingFork(game, candidate) {
  if (candidate.piece !== 'n' || !candidate.san.includes('+')) return false;
  const next = new Chess(game.fen());
  next.move(candidate);
  if (next.in_checkmate()) return false;
  const replies = next.moves({ verbose: true });
  return replies.length > 0 && replies.every(reply => {
    next.move(reply);
    const wins = next.moves({ verbose: true }).some(follow => {
      if (follow.from !== candidate.to || !['r', 'q'].includes(follow.captured)) return false;
      next.move(follow);
      const safe = !next.moves({ verbose: true }).some(recapture => recapture.to === follow.to && recapture.captured);
      next.undo();
      return safe;
    });
    next.undo();
    return wins;
  });
}
export function findMissedExercise(move) {
  if (!move || move.inBook || !['mistake', 'blunder', 'miss'].includes(move.classification)) return null;
  const before = move.evaluationBefore?.lines?.[0], after = move.evaluationAfter?.lines?.[0];
  const loss = score(before, move.color) - score(after, move.color);
  if (!Number.isFinite(loss) || loss < 150 || score(before, move.color) < -300) return null;
  try {
    const game = new Chess(move.beforeFen);
    const best = game.moves({ verbose: true }).find(m => uci(m) === (before.firstMove || move.evaluationBefore.bestMove));
    if (best && uci(best) !== move.uci) {
      const mates = game.moves({ verbose: true }).filter(m => m.san.endsWith('#'));
      if (mates.length && best.san.endsWith('#') && !game.moves({ verbose: true }).some(m => uci(m) === move.uci && m.san.endsWith('#'))) {
        return { kind: 'mate', fen: game.fen(), answer: uci(best), answers: mates.map(uci), capture: uci(best), captureSan: best.san, target: best.from, loss };
      }
      if (checkingFork(game, best) && !game.moves({ verbose: true }).some(m => uci(m) === move.uci && checkingFork(game, m))) {
        return { kind: 'fork', fen: game.fen(), answer: uci(best), answers: game.moves({ verbose: true }).filter(m => checkingFork(game, m)).map(uci), capture: uci(best), captureSan: best.san, target: best.from, loss };
      }
    }
    const played = game.move({ from: move.uci.slice(0,2), to: move.uci.slice(2,4), promotion: move.uci[4] || undefined });
    if (!played) return null;
    const reply = game.moves({ verbose: true }).find(m => uci(m) === (after.firstMove || move.evaluationAfter.bestMove));
    if (!reply) return null;
    const mates = game.moves({ verbose: true }).filter(m => m.san.endsWith('#'));
    const answers = reply.san.endsWith('#') ? mates : checkingFork(game, reply) ? game.moves({ verbose: true }).filter(m => checkingFork(game, m)) : [];
    if (!answers.length) return null;
    return { kind: 'opponent', fen: game.fen(), answer: uci(reply), answers: answers.map(uci), capture: uci(reply), captureSan: reply.san, target: reply.from, loss, motif: reply.san.endsWith('#') ? 'checkmate' : 'a winning knight fork' };
  } catch (_) { return null; }
}
function missedReplay(move, previous) {
  if (!previous || previous.ply !== move.ply - 1 || previous.color === move.color) return null;
  try {
    const game = new Chess(previous.beforeFen);
    const played = game.move({ from: previous.uci.slice(0,2), to: previous.uci.slice(2,4), promotion: previous.uci[4] || undefined });
    return played && game.fen() === move.beforeFen ? { fens: [previous.beforeFen, move.beforeFen], moves: [played] } : null;
  } catch (_) { return null; }
}

export function buildThreatSession(analyzedGames) {
  const puzzles = [];
  const seen = new Set();
  const affected = new Set();
  (analyzedGames || []).forEach((entry, index) => {
    const data = entry.gameData;
    if (!data || !Array.isArray(data.moves)) return;
    const source = entry.sourceGame || {};
    const gameId = source.id || source.url || `game-${index}`;
    const color = data.orientation === 'black' ? 'b' : 'w';
    data.moves.forEach((move, moveIndex) => {
      if (move.color !== color) return;
      const threat = findMaterialThreat(move) || findMissedExercise(move);
      if (!threat) return;
      affected.add(gameId);
      const key = threat.fen.split(' ').slice(0, 4).join(' ') + '|' + (threat.kind || 'hanging') + '|' + threat.target;
      if (seen.has(key)) return;
      seen.add(key);
      puzzles.push({ id: `threat-${gameId}-${move.ply}`, gameId, beforeFen: threat.fen, replay: ['mate', 'fork'].includes(threat.kind) ? missedReplay(move, data.moves[moveIndex - 1]) : buildThreatReplay(move, data.moves[moveIndex - 1], threat.fen), color, sideLabel: color === 'w' ? 'White' : 'Black', threat, playedSan: move.san, turnNumber: move.turnNumber, opponentName: (color === 'w' ? source.black : source.white)?.name || 'Opponent', whiteName: source.white?.name || 'White', blackName: source.black?.name || 'Black', whiteRating: source.white?.rating || '', blackRating: source.black?.rating || '', classification: move.classification, lossLabel: (threat.loss / 100).toFixed(1), goalLabel: ({ mate: 'Find checkmate in one', fork: 'Find the winning knight fork', opponent: 'What is your opponent threatening?' })[threat.kind] || 'Which piece did you leave hanging?' });
    });
  });
  return { gamesAnalyzed: (analyzedGames || []).length, gamesAffected: affected.size, puzzles: puzzles.filter((puzzle, index) => puzzles.slice(0, index).filter(p => p.threat.kind === puzzle.threat.kind).length < 12) };
}

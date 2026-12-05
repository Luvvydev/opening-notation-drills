import * as ChessModule from 'chess.js';
import { checkingFork, findLineTactic, findMateInOne, forcesMateInTwo, tacticalLabels } from './trainingTactics';

import { getConversionPosition, weaknessCategories, weaknessKeyForThreat } from './weaknessInsights';

export { findMateInOne } from './trainingTactics';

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
function checkingKnightFork(game, candidate) {
  return candidate.piece === 'n' && checkingFork(game, candidate);
}

function findExpandedExercise(move) {
  if (move.inBook || !['mistake', 'blunder', 'miss'].includes(move.classification)) return null;
  const before = move.evaluationBefore?.lines?.[0];
  const bestScore = score(before, move.color);
  const loss = bestScore - score(move.evaluationAfter?.lines?.[0], move.color);
  if (!Number.isFinite(loss) || loss < 150 || bestScore < -300) return null;
  const game = new Chess(move.beforeFen);
  const legal = game.moves({ verbose: true });
  const best = legal.find(candidate => uci(candidate) === (before.firstMove || move.evaluationBefore.bestMove));
  if (!best || uci(best) === move.uci) return null;
  const played = legal.find(candidate => uci(candidate) === move.uci);
  const mateTwo = before.mate === (move.color === 'b' ? -2 : 2) &&
    !findMateInOne(game) && forcesMateInTwo(game, best);
  const otherFork = !mateTwo && best.piece !== 'n' && checkingFork(game, best);
  const kind = mateTwo ? 'mateTwo' : otherFork ? 'otherFork' : findLineTactic(game, best);
  if (!kind) return null;
  const matches = candidate => {
    if (kind === 'mateTwo') return forcesMateInTwo(game, candidate) || candidate.san.endsWith('#');
    if (kind === 'otherFork') return checkingFork(game, candidate);
    return findLineTactic(game, candidate) === kind;
  };
  if (played && matches(played)) return null;
  const strongMoves = new Set(move.evaluationBefore.lines
    .filter(line => score(line, move.color) >= bestScore - 45).map(line => line.firstMove));
  const answers = legal.filter(candidate => uci(candidate) === uci(best) ||
    ((mateTwo || otherFork || strongMoves.has(uci(candidate))) && matches(candidate)));
  return { kind, fen: game.fen(), answers: answers.map(uci), capture: uci(best), captureSan: best.san, target: best.from, loss };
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
        return { kind: findLineTactic(game, best) || 'mate', fen: game.fen(), answer: uci(best), answers: mates.map(uci), capture: uci(best), captureSan: best.san, target: best.from, loss };
      }
      if (checkingKnightFork(game, best) && !game.moves({ verbose: true }).some(m => uci(m) === move.uci && checkingKnightFork(game, m))) {
        return { kind: 'fork', fen: game.fen(), answer: uci(best), answers: game.moves({ verbose: true }).filter(m => checkingKnightFork(game, m)).map(uci), capture: uci(best), captureSan: best.san, target: best.from, loss };
      }
    }
    const played = game.move({ from: move.uci.slice(0,2), to: move.uci.slice(2,4), promotion: move.uci[4] || undefined });
    if (!played) return null;
    const reply = game.moves({ verbose: true }).find(m => uci(m) === (after.firstMove || move.evaluationAfter.bestMove));
    if (!reply) return null;
    const mates = game.moves({ verbose: true }).filter(m => m.san.endsWith('#'));
    const answers = reply.san.endsWith('#') ? mates : checkingKnightFork(game, reply) ? game.moves({ verbose: true }).filter(m => checkingKnightFork(game, m)) : [];
    if (!answers.length) return null;
    if (reply.san.endsWith('#')) {
      game.undo();
      const candidates = game.moves({ verbose: true }).filter(candidate => uci(candidate) !== move.uci);
      const preventsMate = candidate => {
        game.move(candidate);
        const matingReply = findMateInOne(game);
        game.undo();
        return !matingReply;
      };
      const defense = best && uci(best) !== move.uci && preventsMate(best) ? best : candidates.find(preventsMate);
      if (defense) {
        return { kind: 'defense', fen: game.fen(), capture: uci(defense), captureSan: defense.san, target: defense.from, loss };
      }
      game.move(played);
    }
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

// Shared classification for Weakness Training and saved review themes.
export function detectTrainingThreat(move) {
  if (!move || !move.beforeFen || !move.uci) return { material: null, threat: null };
  const material = findMaterialThreat(move);
  return { material, threat: material || findMissedExercise(move) || findExpandedExercise(move) };
}

export function getTrainingWeaknessLabel(threat) {
  if (!threat) return null;
  if (threat.kind === 'opponent') return threat.motif === 'checkmate' ? 'Allowing mate in one' : 'Allowing knight forks';
  return ({ mate: 'Missing mate in one', fork: 'Missing knight forks', defense: 'Allowing mate in one',
    backRank: 'Missing back rank mates', mateTwo: 'Missing mate in two', otherFork: 'Missing forks',
    skewer: 'Missing skewers', discovered: 'Missing discovered checks' })[threat.kind] || (!threat.kind ? 'Hanging pieces' : null);
}

export function buildThreatSession(analyzedGames, scanCache = new WeakMap(), focusCategory = null) {
  const puzzles = [];
  const seen = new Set();
  const affected = new Set();
  const gameResults = [];
  (analyzedGames || []).forEach((entry, index) => {
    const data = entry.gameData;
    if (!data || !Array.isArray(data.moves)) return;
    const source = entry.sourceGame || {};
    const gameId = source.id || source.url || `game-${index}`;
    const color = data.orientation === 'black' ? 'b' : 'w';
    let hanging = false;
    const detected = {};
    const ownMoves = data.moves.filter(move => move.color === color);
    const complete = ownMoves.length > 0 && ownMoves.every(move => move.evaluationBefore?.lines?.length && move.evaluationAfter?.lines?.length);
    if (complete) weaknessCategories.forEach(({ key }) => { if (key !== 'hanging') detected[key] = false; });
    data.moves.forEach((move, moveIndex) => {
      if (move.color !== color) return;
      if (!scanCache.has(move)) {
        scanCache.set(move, detectTrainingThreat(move));
      }
      const { material, threat: detectedThreat } = scanCache.get(move);
      let threat = detectedThreat;
      if (material) hanging = true;
      const category = weaknessKeyForThreat(threat);
      if (category && category !== 'hanging') detected[category] = true;
      const previousMove = data.moves[moveIndex - 1];
      const conversionPosition = getConversionPosition(move, previousMove);
      if (conversionPosition) detected.conversion = true;
      if (focusCategory === 'conversion') {
        if (!conversionPosition) return;
        try {
          const game = new Chess(conversionPosition.fen);
          const lines = move.evaluationBefore.lines;
          const best = lines[0].firstMove || move.evaluationBefore.bestMove;
          const legal = game.moves({ verbose: true });
          const answer = legal.find(candidate => uci(candidate) === best);
          if (!answer || best === move.uci) return;
          const alternatives = new Set(lines.filter(line => score(line, color) >= Math.max(300, score(lines[0], color) - 45)).map(line => line.firstMove));
          threat = { kind: 'conversion', fen: game.fen(), target: answer.from, capture: best, captureSan: answer.san, answers: legal.filter(candidate => uci(candidate) === best || alternatives.has(uci(candidate))).map(uci), loss: score(lines[0], color) - score(move.evaluationAfter.lines[0], color) };
        } catch (_) { return; }
      }
      if (!threat || (focusCategory && weaknessKeyForThreat(threat) !== focusCategory)) return;
      affected.add(gameId);
      const key = threat.fen.split(' ').slice(0, 4).join(' ') + '|' + (threat.kind || 'hanging') + '|' + threat.target;
      if (seen.has(key)) return;
      seen.add(key);
      puzzles.push({ id: `threat-${gameId}-${move.ply}`, gameId, beforeFen: threat.fen, conversionPosition, replay: threat.kind && threat.kind !== 'opponent' ? missedReplay(move, previousMove) : buildThreatReplay(move, previousMove, threat.fen), color, sideLabel: color === 'w' ? 'White' : 'Black', threat, playedSan: move.san, turnNumber: move.turnNumber, opponentName: (color === 'w' ? source.black : source.white)?.name || 'Opponent', whiteName: source.white?.name || 'White', blackName: source.black?.name || 'Black', whiteRating: source.white?.rating || '', blackRating: source.black?.rating || '', classification: move.classification, lossLabel: (threat.loss / 100).toFixed(1), goalLabel: ({ conversion: 'Find the move that keeps your advantage', mate: 'Find checkmate in one', fork: 'Find the winning knight fork', defense: 'Stop checkmate in one', opponent: 'Play the opponent’s threat' })[threat.kind] || tacticalLabels[threat.kind] || 'Select your hanging piece' });
    });
    if (data.moves.some(move => move.color === color && move.evaluationBefore?.lines?.length && move.evaluationAfter?.lines?.length)) {
      gameResults.push({ id: gameId, playedAt: source.playedAt, speed: source.speedClass, rated: source.isRated, hanging, ...(complete ? detected : {}) });
    }
  });
  return { gameResults, gamesAnalyzed: (analyzedGames || []).length, gamesAffected: affected.size, puzzles: puzzles.filter((puzzle, index) => puzzles.slice(0, index).filter(p => p.threat.kind === puzzle.threat.kind).length < 12) };
}

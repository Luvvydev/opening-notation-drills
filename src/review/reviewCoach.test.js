import * as ChessModule from 'chess.js';
import { describePracticeMove, getCoachTeaching, getMoveInsight, getOverviewSummary } from './reviewCoach';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const initial = new Chess().fen();
const cp = (value, bestMove) => ({ lines: [{ cp: value }], bestMove });
const mate = (value, bestMove) => ({ lines: [{ mate: value }], bestMove });
function moveFrom(fen, san, classification = 'best', before = cp(0), after = cp(0)) {
  const game = new Chess(fen);
  const played = game.move(san);
  if (!played) throw new Error('Illegal test move: ' + san);
  return { ...played, beforeFen: fen, afterFen: game.fen(), classification, bestMove: before.bestMove, evaluationBefore: before, evaluationAfter: after };
}

test('explains the actual promotion checkmate and its supporting queen without a generic pressure arrow', () => {
  const move = moveFrom('4k3/PQ6/8/1KP5/8/8/1P6/8 w - - 0 54', 'a8=Q#', 'best', mate(1, 'a7a8q'), mate(1));
  const insight = getMoveInsight(move);
  expect(insight.title).toBe('a8=Q# delivers checkmate');
  expect(insight.body).toContain('promotes to a queen and delivers checkmate');
  expect(insight.body).toContain('queen on b7 covers d7, e7 and f7');
  expect(getCoachTeaching(move)).toBeNull();
});

test('recognizes black checkmate and non-mating underpromotion', () => {
  const game = new Chess();
  game.move('f3'); game.move('e5'); game.move('g4');
  expect(getMoveInsight(moveFrom(game.fen(), 'Qh4#')).title).toBe('Qh4# delivers checkmate');
  const move = moveFrom('7k/P7/8/8/8/8/8/4K3 w - - 0 1', 'a8=N');
  expect(getMoveInsight(move).body).toMatch(/promotes the pawn to a knight/i);
});

test('explains legal capture of a hanging queen and a legal alternative', () => {
  const move = moveFrom('4k3/8/8/8/8/8/r7/4K2Q w - - 0 1', 'Qh2', 'blunder', cp(300, 'h1f3'), cp(-500, 'a2h2'));
  const insight = getMoveInsight(move);
  expect(insight.body).toContain('Black can play Rxh2, capturing the queen on h2');
  expect(insight.body).toContain('no immediate legal recapture');
  expect(insight.body).toContain('Instead, Qf3');
  expect(insight.teachingIncluded).toBe(true);
  expect(getCoachTeaching(move).arrows).toEqual([{ from: 'a2', to: 'h2', tone: 'danger' }]);
  const invalid = { ...move, evaluationAfter: cp(-500, 'a2a9'), bestMove: 'h1z9' };
  expect(getCoachTeaching(invalid)).toBeNull();
  expect(getMoveInsight(invalid).body).not.toMatch(/Rxh2|z9|a9/);
});

test('does not claim a defended capture is free material', () => {
  const move = moveFrom('4k3/8/8/8/8/8/r7/4K2Q w - - 0 1', 'Qh2', 'mistake', cp(0), cp(-100, 'a2h2'));
  // The same capture with a white rook available to recapture.
  const defended = moveFrom('4k3/8/8/8/8/7R/r7/4K2Q w - - 0 1', 'Qh2', 'mistake', cp(0), cp(-100, 'a2h2'));
  expect(getMoveInsight(move).body).toContain('no immediate legal recapture');
  expect(getMoveInsight(defended).body).toContain('A legal recapture is available');
  expect(getMoveInsight(defended).body).not.toContain('no immediate legal recapture');
});

test('explains a missed mate in one using the verified alternative', () => {
  const fen = '4k3/PQ6/8/1KP5/8/8/1P6/8 w - - 0 54';
  const move = moveFrom(fen, 'c6', 'miss', mate(1, 'a7a8q'), cp(900));
  expect(getMoveInsight(move).body).toContain('a8=Q# was checkmate in one');
});

test('explains a double attack and an absolute pin without promising material', () => {
  const fork = moveFrom('4k3/7q/8/8/4N3/8/8/4K3 w - - 0 1', 'Nf6+');
  expect(getMoveInsight(fork).body).toMatch(/attacks both the king on e8 and the queen on h7/i);
  const pin = moveFrom('4k3/4n3/8/8/8/8/8/R5K1 w - - 0 1', 'Re1');
  expect(getMoveInsight(pin).body).toMatch(/pins the knight on e7 to the king/i);
  expect(getMoveInsight(fork).body).not.toContain('wins');
});

test('explains development, center control, passed pawns and castling', () => {
  expect(getMoveInsight(moveFrom(initial, 'Nf3', 'book')).body).toMatch(/develops the knight/i);
  expect(getMoveInsight(moveFrom(initial, 'e4', 'book')).body).toMatch(/occupies e4 in the center/i);
  expect(getMoveInsight(moveFrom('7k/8/8/8/2P5/8/8/4K3 w - - 0 1', 'c5')).body).toContain('passed pawn');
  expect(getMoveInsight(moveFrom('4k3/8/8/8/3p4/8/8/4K3 b - - 0 1', 'd3')).body).toContain('passed pawn');
  expect(getMoveInsight(moveFrom('4k3/8/8/8/8/8/8/4K2R w K - 0 1', 'O-O')).body).toMatch(/castles kingside/i);
});

test('recognizes stalemate as a draw and does not emit a pressure arrow', () => {
  const move = moveFrom('7k/5K2/8/6Q1/8/8/8/8 w - - 0 1', 'Qg6', 'blunder', cp(900), cp(0));
  expect(getMoveInsight(move).title).toBe('Qg6 leads to stalemate');
  expect(getCoachTeaching(move)).toBeNull();
});

test('does not fabricate tactical evidence for mismatched FENs', () => {
  const move = moveFrom(initial, 'Nf3');
  expect(getMoveInsight({ ...move, afterFen: initial }).body).toContain('unavailable');
  expect(getCoachTeaching({ ...move, afterFen: initial })).toBeNull();
});

test('keeps tricky coaching and grade-specific good/forced titles', () => {
  const move = moveFrom(initial, 'e4', 'good');
  expect(getMoveInsight(move).title).toBe('e4 is a good move');
  expect(getMoveInsight({ ...move, classification: 'inaccuracy', tricky: { kind: 'mate', reply: 'Nf6', punishment: 'Qxf7#', defense: 'g6' } }).body).toContain('If Nf6, Qxf7#');
});

test('overview acknowledges an actual win, loss, draw and unrecorded result', () => {
  const move = moveFrom('4k3/8/8/8/8/8/r7/4K2Q w - - 0 1', 'Qh2', 'blunder', cp(300, 'h1f3'), cp(-500, 'a2h2'));
  const analysis = { positions: [move.evaluationBefore, move.evaluationAfter] };
  const game = { moves: [move], searchedPlayerSide: 'white', result: '1-0' };
  expect(getOverviewSummary(game, analysis)).toBe('You won.');
  expect(getOverviewSummary({ ...game, result: '0-1' }, analysis)).toMatch(/^You lost\./);
  expect(getOverviewSummary({ ...game, result: '0-1', searchedPlayerSide: 'black' }, analysis)).toMatch(/^You won\./);
  expect(getOverviewSummary({ ...game, result: '1/2-1/2' }, analysis)).toMatch(/^The game ended in a draw\./);
  expect(getOverviewSummary({ ...game, result: '*' }, analysis)).toMatch(/^The game has no recorded final result\./);
  expect(getOverviewSummary({ ...game, searchedPlayerSide: null }, analysis)).toMatch(/^White won\./);
  expect(getOverviewSummary(game, { positions: [] })).toContain('when analysis is complete');
});

test('overview leaves the finishing move explanation to Move Review', () => {
  const move = moveFrom('4k3/PQ6/8/1KP5/8/8/1P6/8 w - - 0 54', 'a8=Q#', 'best', mate(1), mate(1));
  const analysis = { positions: [move.evaluationBefore, move.evaluationAfter] };
  expect(getOverviewSummary({ moves: [move], searchedPlayerSide: 'white', result: '1-0' }, analysis)).toBe('You won.');
  const quiet = moveFrom(initial, 'a3', 'best');
  expect(getOverviewSummary({ moves: [quiet], searchedPlayerSide: 'white', result: '1-0' }, { positions: [cp(0), cp(0)] })).not.toContain('checkmate');
});


function gameWithEvaluations(values, result = '1-0', side = 'white') {
  const moves = Array.from({ length: values.length - 1 }, () => ({ san: 'Qxe5', color: 'w', classification: 'blunder' }));
  return getOverviewSummary({ moves, result, searchedPlayerSide: side }, { positions: values.map(value => cp(value)) });
}

test('overview describes the screenshot-like game trajectory without spoiling the review', () => {
  const values = [...Array(24).fill(10), ...Array(10).fill(350), 0, ...Array(65).fill(700)];
  const summary = gameWithEvaluations(values);
  expect(summary).toBe('You regained the advantage in the middlegame and held on to win.');
  expect(summary.split(/\s+/).length).toBeLessThanOrEqual(22);
  expect(summary).not.toMatch(/Qxe5|Review|recapture|engine|evaluation|checkmate/i);
});

test('overview identifies sustained control, a comeback and a win from a worse position', () => {
  expect(gameWithEvaluations([...Array(22).fill(0), ...Array(32).fill(350)])).toBe('You took control in the middlegame and maintained the advantage on the way to victory.');
  expect(gameWithEvaluations([...Array(16).fill(-350), ...Array(20).fill(350)])).toBe('You recovered from a difficult position and turned the game around to win.');
  expect(gameWithEvaluations([...Array(16).fill(350), ...Array(20).fill(-350)])).toBe('You won despite being under pressure near the end of the game.');
});

test('overview respects losses, draws and Black perspective', () => {
  const lostLead = [...Array(20).fill(350), ...Array(20).fill(-350)];
  expect(gameWithEvaluations(lostLead, '0-1')).toBe('You lost after letting an earlier advantage slip away.');
  expect(gameWithEvaluations(lostLead, '0-1', 'black')).toBe('You recovered from a difficult position and turned the game around to win.');
  expect(gameWithEvaluations(lostLead, '1/2-1/2')).toBe('Both sides had the advantage at different stages before the game ended in a draw.');
  expect(gameWithEvaluations(Array(20).fill(0), '1/2-1/2')).toBe('Neither side pulled far ahead in this closely contested draw.');
  expect(gameWithEvaluations(Array(20).fill(-350), '0-1', null)).toMatch(/^Black took control/);
});

test('overview will not infer sustained control from a single decisive last evaluation', () => {
  expect(gameWithEvaluations([...Array(30).fill(0), 900])).toBe('You came out on top in a closely contested game.');
});

test('practice move descriptions explain a verified capture and reject illegal or missing moves', () => {
  const fen = '7k/8/8/4q3/4R3/8/8/K7 w - - 0 1';
  expect(describePracticeMove(fen, 'e4e5')).toContain('Captures the queen on e5');
  expect(describePracticeMove(fen, 'e4f5')).toBe('');
  expect(describePracticeMove(fen, null)).toBe('');
  expect(describePracticeMove('invalid', 'e4e5')).toBe('');
});

test('practice move description recognizes a legal checkmate', () => {
  expect(describePracticeMove('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1', 'f7g7')).toMatch(/checkmate/i);
});

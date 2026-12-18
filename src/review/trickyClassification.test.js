import * as ChessModule from 'chess.js';
import { annotateTrickyMoves, getDisplayClassification, trickyRatings } from './trickyClassification';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const toUci = move => move.from + move.to + (move.promotion || '');

function fixture(color = 'w') {
  const before = new Chess(color === 'w'
    ? 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3'
    : 'rnbqk1nr/pppp1ppp/8/2b1p3/4P3/2N5/PPPP1PPP/R1BQKBNR b KQkq - 2 3');
  const played = color === 'w' ? 'Qh5' : 'Qh4';
  const after = new Chess(before.fen());
  const move = after.move(played);
  const best = color === 'w' ? 'g1f3' : 'g8f6';
  const defense = color === 'w' ? 'g7g6' : 'g2g3';
  const tempting = color === 'w' ? 'g8f6' : 'g1f3';
  const reply = color === 'w' ? 'Nf6' : 'Nf3';
  const mate = color === 'w' ? 'Qxf7#' : 'Qxf2#';
  const cp = value => value * (color === 'w' ? 1 : -1);
  const base = { ...move, ply: 1, uci: toUci(move), beforeFen: before.fen(), afterFen: after.fen(),
    classification: 'good', bestMove: best, evaluationBefore: { lines: [{ cp: cp(55) }] },
    evaluationAfter: { lines: [{ cp: cp(10) }] } };
  const game = { positions: [{ fen: before.fen() }, { fen: after.fen() }],
    headers: { WhiteElo: '850', BlackElo: '1450' } };
  function policy(board, weighted) {
    const legal = board.moves({ verbose: true }).map(toUci);
    const rest = legal.filter(move => weighted[move] === undefined);
    const remaining = 1 - Object.values(weighted).reduce((a, b) => a + b, 0);
    return legal.map(move => [move, weighted[move] === undefined ? remaining / rest.length : weighted[move]]);
  }
  const predict = jest.fn(async request => request.fen === before.fen()
    ? policy(before, { [base.uci]: .08, [best]: .45 })
    : policy(after, { [defense]: .19, [tempting]: .52 }));
  const evaluateFen = jest.fn(async (fen, options) => {
    const firstMove = options.searchMoves?.[0] || (fen === before.fen() ? best : defense);
    const board = new Chess(fen);
    const first = board.moves({ verbose: true }).find(m => toUci(m) === firstMove);
    if (!first) throw new Error('Invalid test line');
    const line = { firstMove, depth: options.depth, pv: [first.san] };
    if (fen === before.fen()) line.cp = cp(55);
    else if (firstMove === tempting) {
      board.move(first);
      expect(board.move(mate).san).toBe(mate);
      line.mate = cp(1);
      line.pv = [reply, mate];
    } else line.cp = cp(10);
    return { bestMove: firstMove, lines: [line] };
  });
  const options = { depth: 12, evaluateFen, predict, isCurrent: () => true };
  return { base, game, options, before, after, best, defense, tempting, reply, mate };
}

test.each(['w', 'b'])('detects an actual legal mate trap for %s without changing its base grade', async color => {
  const { base, game, options, reply, mate } = fixture(color);
  const [move] = await annotateTrickyMoves(game, [base], options);
  expect(move.classification).toBe('good');
  expect(move.tricky).toMatchObject({ kind: 'mate', reply, punishment: mate, trapProbability: .52 });
  expect(getDisplayClassification(move)).toBe('tricky');
  expect(options.predict.mock.calls[0][0]).toMatchObject({ selfElo: color === 'w' ? 850 : 1450 });
  expect(options.predict.mock.calls[1][0]).toMatchObject({ selfElo: color === 'w' ? 1450 : 850, priorFens: [base.beforeFen] });
  expect(base.tricky).toBeUndefined();
});

test.each(['best', 'excellent', 'brilliant', 'critical', 'miss', 'mistake', 'blunder', 'book', 'forced'])('never upgrades %s', async classification => {
  const {base, game, options} = fixture();
  const [move] = await annotateTrickyMoves(game, [{ ...base, classification }], options);
  expect(move.tricky).toBeNull();
  expect(options.predict).not.toHaveBeenCalled();
});

test('rejects a common played move and missing/partial policies without using Stockfish', async () => {
  const {base, game, options, before} = fixture();
  const legal = before.moves({ verbose: true }).map(toUci);
  options.predict.mockResolvedValue(legal.map(move => [move, move === base.uci ? .55 : .45 / (legal.length - 1)]));
  expect((await annotateTrickyMoves(game, [base], options))[0].tricky).toBeNull();
  options.predict.mockResolvedValue([[base.uci, .05]]);
  expect((await annotateTrickyMoves(game, [base], options))[0].tricky).toBeNull();
  expect(options.evaluateFen).not.toHaveBeenCalled();
});

test('does not assume unsearched moves are bad or accept illegal PVs', async () => {
  const {base, game, options, tempting} = fixture();
  const evaluate = options.evaluateFen.getMockImplementation();
  options.evaluateFen.mockImplementation(async (fen, args) => {
    const result = await evaluate(fen, args);
    if (args.searchMoves?.[0] === tempting) result.lines[0].pv[1] = 'Qz9#';
    return result;
  });
  expect((await annotateTrickyMoves(game, [base], options))[0].tricky).toBeNull();
});

test('rejects deeper engine loss inconsistent with a reasonable move', async () => {
  const {base, game, options} = fixture();
  const evaluate = options.evaluateFen.getMockImplementation();
  options.evaluateFen.mockImplementation(async (fen, args) => {
    const result = await evaluate(fen, args);
    if (fen === base.afterFen && !args.searchMoves) result.lines[0].cp = -220;
    return result;
  });
  expect((await annotateTrickyMoves(game, [base], options))[0].tricky).toBeNull();
});

test('uses bounded model inputs and preserves original grade on failures or cancellation', async () => {
  const {base, game, options} = fixture();
  expect(trickyRatings({ headers: { WhiteElo: '350', BlackElo: '3000' } })).toEqual({ w: 600, b: 2600 });
  expect(trickyRatings({})).toEqual({ w: 1200, b: 1200 });
  options.predict.mockRejectedValue(new Error('model unavailable'));
  expect((await annotateTrickyMoves(game, [base], options))[0].classification).toBe('good');
  const cancelled = await annotateTrickyMoves(game, [base], { ...options, isCurrent: () => false });
  expect(cancelled[0].tricky).toBeNull();
});

test('rejects a move when the best alternative introduces the same mating threat', async () => {
  const {base, game, options} = fixture();
  const evaluate = options.evaluateFen.getMockImplementation();
  options.evaluateFen.mockImplementation(async (fen, args) => {
    if (fen === base.beforeFen) return { bestMove: 'd1f3', lines: [{ firstMove: 'd1f3', depth: args.depth, cp: 55, pv: ['Qf3'] }] };
    return evaluate(fen, args);
  });
  expect((await annotateTrickyMoves(game, [base], options))[0].tricky).toBeNull();
  expect(options.evaluateFen.mock.calls.every(([, args]) => !args.searchMoves)).toBe(true);
});

test('rejects even a plausible trap if predicted punishable reply mass is too small', async () => {
  const {base, game, options, after, defense, tempting} = fixture();
  const predict = options.predict.getMockImplementation();
  const moves = after.moves({ verbose: true }).map(toUci);
  options.predict.mockImplementation(async request => request.fen === base.beforeFen ? predict(request) :
    moves.map(move => [move, move === defense ? .90 : move === tempting ? .03 : .07 / (moves.length - 2)]));
  expect((await annotateTrickyMoves(game, [base], options))[0].tricky).toBeNull();
});

test('retreats and immediate recaptures never enter human move verification', async () => {
  const {options, game} = fixture();
  const retreat = new Chess('4k3/8/8/4n3/8/4N3/8/4K3 w - - 0 1');
  const retreatFen = retreat.fen();
  const step = retreat.move('Ng2');
  const r = { ...step, classification: 'good', ply: 1, uci: toUci(step), beforeFen: retreatFen, afterFen: retreat.fen(),
    evaluationBefore: {lines:[{cp:55}]}, evaluationAfter: {lines:[{cp:10}]} };
  expect((await annotateTrickyMoves(game, [r], options))[0].tricky).toBeNull();
  const recapture = new Chess('4k3/8/8/8/3p4/4P3/8/4K3 w - - 0 1');
  const fen = recapture.fen(), played = recapture.move('exd4');
  const rec = { ...r, ...played, ply: 2, uci: toUci(played), beforeFen: fen, afterFen: recapture.fen() };
  expect((await annotateTrickyMoves(game, [{classification:'best', captured:'p', to:'d4'}, rec], options))[1].tricky).toBeNull();
  expect(options.predict).not.toHaveBeenCalled();
});


test('recognizes a low-frequency but severe mate trap, without counting safe popular defenses', async () => {
  const {base, game, options, after, defense, tempting} = fixture();
  const predict = options.predict.getMockImplementation();
  const moves = after.moves({ verbose: true }).map(toUci);
  options.predict.mockImplementation(async request => request.fen === base.beforeFen ? predict(request) :
    moves.map(move => [move, move === defense ? .62 : move === tempting ? .085 : .295 / (moves.length - 2)]));
  const [move] = await annotateTrickyMoves(game, [base], options);
  expect(move.tricky).toMatchObject({ kind: 'mate', trapProbability: .085, version: 2 });
  expect(move.tricky.expectedPunishment).toBeGreaterThanOrEqual(3);
});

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

test.each(['brilliant', 'critical', 'miss', 'mistake', 'blunder', 'book', 'forced'])('never upgrades %s', async classification => {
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
  expect(move.tricky).toMatchObject({ kind: 'mate', trapProbability: .085, version: 3 });
  expect(move.tricky.expectedPunishment).toBeGreaterThanOrEqual(3);
});

test.each(['best', 'excellent'])('can show Tricky without changing a strong base grade (%s)', async classification => {
  const {base, game, options} = fixture();
  const evaluate = options.evaluateFen.getMockImplementation();
  if (classification === 'best') {
    options.evaluateFen.mockImplementation(async (fen, args) => fen === base.beforeFen
      ? { bestMove: base.uci, lines: [{ firstMove: base.uci, depth: args.depth, cp: 10, pv: [base.san] }] }
      : evaluate(fen, args));
  }
  const [move] = await annotateTrickyMoves(game, [{ ...base, classification }], options);
  expect(move.classification).toBe(classification);
  expect(getDisplayClassification(move)).toBe('tricky');
  expect(move.tricky.kind).toBe('mate');
});

test('preserves an engine-best move when the likely defense is obvious', async () => {
  const {base, game, options, after, defense, tempting} = fixture();
  const predict = options.predict.getMockImplementation();
  const moves = after.moves({ verbose: true }).map(toUci);
  options.predict.mockImplementation(async request => request.fen === base.beforeFen ? predict(request) :
    moves.map(move => [move, move === defense ? .65 : move === tempting ? .32 : .03 / (moves.length - 2)]));
  const [move] = await annotateTrickyMoves(game, [{ ...base, classification: 'best' }], options);
  expect(getDisplayClassification(move)).toBe('best');
});

// Real game positions from the GothamChess examples. Engine lines captured at depth 14;
// deterministic policy weights isolate the verification behavior from the model runtime.
const practicalPositions = [
  {
    name: '01-dobrikov-gothamchess', fen: '1r4k1/6p1/7p/p2P4/2PR4/2K2N2/P2R2PP/1q6 b - - 2 32',
    san: 'a4', grade: 'inaccuracy', kind: 'mate',
    root: { depth: 14, firstMove: 'b8e8', cp: -44,
      pv: ['Re8'] },
    defense: { depth: 14, firstMove: 'd2c2', cp: -6,
      pv: ['Rc2'] },
    branch: { depth: 14, firstMove: 'd5d6', mate: -2,
      pv: ['d6', 'Rb3+', 'axb3', 'Qxb3#'] },
  },
  {
    name: '02-snorlax-gothamchess', fen: '2rqk2r/1b2np1p/pb2p1p1/1p1pP3/1P1P1P2/P2B1N2/3B2PP/R2Q1R1K b k - 2 19',
    san: 'Rc4', grade: 'excellent', kind: 'sacrifice',
    root: { depth: 14, firstMove: 'd8d7', cp: 88,
      pv: ['Qd7'] },
    defense: { depth: 14, firstMove: 'f4f5', cp: 87,
      pv: ['f5'] },
    branch: { depth: 14, firstMove: 'd3c4', cp: -96,
      pv: ['Bxc4', 'dxc4', 'a4', 'Nf5', 'axb5', 'axb5', 'Qe1', 'O-O', 'h3', 'Qc7'] },
  },
  {
    name: '03-petpal13-professorbroccoli1', fen: '1n2k1nr/3q4/bp1b1p1p/p1p1p1P1/4P3/1P3NP1/PBPP1P2/R2QK2R b KQk - 0 14',
    san: 'Qg4', grade: 'inaccuracy', kind: 'mate',
    root: { depth: 14, firstMove: 'b8c6', cp: -56,
      pv: ['Nc6'] },
    defense: { depth: 14, firstMove: 'd2d3', cp: 38,
      pv: ['d3'] },
    branch: { depth: 14, firstMove: 'g5f6', mate: -2,
      pv: ['gxf6', 'Qxe4+', 'Qe2', 'Qxe2#'] },
  },
  {
    name: '06-valeunatalina-trilbo', fen: '1rb2rk1/p4ppp/2p2n2/3pq3/8/2NQB3/PPP3PP/2KR3R w - - 2 15',
    san: 'Rhf1', grade: 'inaccuracy', kind: 'pressure',
    root: { depth: 14, firstMove: 'e3a7', cp: -2,
      pv: ['Bxa7'] },
    defense: { depth: 14, firstMove: 'c8a6', cp: -55,
      pv: ['Ba6'] },
    branch: { depth: 14, firstMove: 'f6e4', cp: 310,
      pv: ['Ne4', 'Bf4', 'Qh5', 'Bxb8', 'Ba6', 'Qxa6', 'Nxc3', 'Bg3', 'Qe2', 'Qxe2'] },
  },
  {
    name: '07-bacelliedison-shesha63', fen: 'r4rk1/3b2pp/p3p2b/3pP3/1q1P2BP/2NQ4/1PP5/R3KR2 w Q - 2 23',
    san: 'Ke2', grade: 'best', kind: 'pressure',
    root: { depth: 14, firstMove: 'e1e2', cp: -76,
      pv: ['Ke2'] },
    defense: { depth: 14, firstMove: 'b4e7', cp: -64,
      pv: ['Qe7'] },
    branch: { depth: 14, firstMove: 'd7b5', cp: 292,
      pv: ['Bb5', 'Bxe6+', 'Kh8', 'Nxb5', 'axb5', 'Rxa8', 'Rxa8', 'Qc3', 'Qe7', 'Bxd5'] },
  },
  {
    name: '08-fitimkelmendi-kylez23', fen: 'r1bq1rk1/pp4bp/2p1pnp1/3p2N1/2PPp2P/1P2P1PB/PB3P2/2RQR1K1 b - - 3 16',
    san: 'Re8', grade: 'excellent', kind: 'pressure',
    root: { depth: 14, firstMove: 'd8d6', cp: -7,
      pv: ['Qd6'] },
    defense: { depth: 14, firstMove: 'h3g2', cp: 39,
      pv: ['Bg2'] },
    branch: { depth: 14, firstMove: 'b2a3', cp: -130,
      pv: ['Ba3', 'h6', 'f4', 'hxg5', 'hxg5', 'Nh7', 'Kg2', 'e5', 'dxe5', 'Bxh3+'] },
  },
  {
    name: 'routine recapture after a6', fen: 'rnbqkbnr/p4ppp/1p1p4/1Np1p3/2B1P3/5N2/PPPP1PPP/R1BQK2R b KQkq - 1 5',
    san: 'a6', grade: 'inaccuracy', kind: null,
    root: { depth: 14, firstMove: 'c8e6', cp: 42,
      pv: ['Be6'] },
    defense: { depth: 14, firstMove: 'c4d5', cp: 132,
      pv: ['Bd5'] },
    branch: { depth: 14, firstMove: 'b5d6', cp: -262,
      pv: ['Nxd6+', 'Bxd6', 'd4', 'cxd4', 'c3', 'Nc6', 'cxd4', 'Bb4+', 'Ke2', 'exd4'] },
  },
];

test.each(practicalPositions.map(position => [position.name, position]))('verifies the practical consequence in %s', (_, {fen, san, grade, kind, root, defense, branch}) => {
  const before = new Chess(fen), after = new Chess(fen);
  const played = after.move(san);
  const move = { ...played, classification: grade, ply: 1, uci: toUci(played),
    beforeFen: fen, afterFen: after.fen(), evaluationBefore: { bestMove: root.firstMove, lines: [root] },
    evaluationAfter: { bestMove: defense.firstMove, lines: [defense] } };
  const policy = (board, weights) => {
    const legal = board.moves({verbose:true}).map(toUci);
    const rest = legal.filter(uci => weights[uci] === undefined);
    const remaining = 1 - Object.values(weights).reduce((a,b) => a+b,0);
    return legal.map(uci => [uci, weights[uci] === undefined ? remaining/rest.length : weights[uci]]);
  };
  const options = {
    depth: 12, isCurrent: () => true,
    predict: async ({fen: position}) => position === fen ? policy(before, {[move.uci]: .10})
      : policy(after, {[defense.firstMove]: .15, [branch.firstMove]: .65}),
    evaluateFen: async (position, {searchMoves}) => {
      const line = position === fen ? root : searchMoves ? (searchMoves[0] === branch.firstMove ? branch : null) : defense;
      return line ? {bestMove: line.firstMove, lines:[line]} : {lines:[]};
    }
  };
  return annotateTrickyMoves({positions:[{fen},{fen: after.fen()}]}, [move], options).then(([result]) => {
    expect(result.classification).toBe(grade);
    if (kind) expect(result.tricky).toMatchObject({kind, reply: branch.pv[0], punishment: branch.pv[1]});
    else expect(result.tricky).toBeNull();
  });
});

// Both replies lose the knight after ...h6, but Black's material advantage
// comes with compensation. Real depth-16 engine lines sit below the generic
// tactical-pressure thresholds; the newly defended capture square is key.
function pieceTrapFixture(san = 'Re8', classification = 'good') {
  const fen = 'r1bq1rk1/pp4bp/2p1pnp1/3p2N1/2PPp2P/1P2P1PB/PB3P2/2RQR1K1 b - - 3 16';
  const before = new Chess(fen), after = new Chess(fen);
  const played = after.move(san);
  const root = { depth: 16, firstMove: classification === 'best' ? toUci(played) : 'd8e7',
    cp: 0, pv: [classification === 'best' ? san : 'Qe7'] };
  const defense = { depth: 16, firstMove: 'h3g2', cp: 6, pv: ['Bg2'] };
  const branches = {
    b2a3: { depth: 16, firstMove: 'b2a3', cp: -112,
      pv: ['Ba3', 'h6', 'f4', 'hxg5', 'hxg5', 'Nh7'] },
    f2f3: { depth: 16, firstMove: 'f2f3', cp: -151,
      pv: ['f3', 'h6', 'f4', 'hxg5', 'hxg5', 'Nh7'] },
  };
  const move = { ...played, classification, ply: 1, uci: toUci(played), beforeFen: fen,
    afterFen: after.fen(), evaluationBefore: {bestMove: root.firstMove, lines: [root]},
    evaluationAfter: {bestMove: defense.firstMove, lines: [defense]} };
  const policy = (board, weights) => {
    const legal = board.moves({verbose: true}).map(toUci);
    const rest = legal.filter(uci => weights[uci] === undefined);
    const remaining = 1 - Object.values(weights).reduce((a,b) => a+b,0);
    return legal.map(uci => [uci, weights[uci] === undefined ? remaining/rest.length : weights[uci]]);
  };
  const options = {
    depth: 14, isCurrent: () => true,
    predict: async ({fen: position}) => position === fen ? policy(before, {[move.uci]: .193})
      : policy(after, {[defense.firstMove]: .10, b2a3: .234, f2f3: .139, c4d5: .257}),
    evaluateFen: async (position, {searchMoves}) => {
      const line = position === fen ? root : searchMoves ? branches[searchMoves[0]] : defense;
      return line ? {bestMove: line.firstMove, lines: [line]} : {lines: []};
    },
  };
  return {move, options, game: {positions: [{fen}, {fen: after.fen()}]}, branches};
}

test.each(['good', 'best'])('verifies a concrete trapped-piece setup at realistic reply probabilities (%s)', async classification => {
  const {move, options, game} = pieceTrapFixture('Re8', classification);
  const [result] = await annotateTrickyMoves(game, [move], options);
  expect(result.classification).toBe(classification);
  expect(getDisplayClassification(result)).toBe('tricky');
  expect(result.tricky).toMatchObject({kind: 'pressure', reply: 'Ba3', punishment: 'h6'});
  expect(result.tricky.trapProbability).toBeCloseTo(.373);
});

test('does not relax pressure thresholds when the setup does not newly guard the trapped piece’s capture', async () => {
  const {move, options, game} = pieceTrapFixture('Kh8');
  const [result] = await annotateTrickyMoves(game, [move], options);
  expect(result.tricky).toBeNull();
});

test('requires a legal continuation that actually wins the trapped piece', async () => {
  const {move, options, game, branches} = pieceTrapFixture();
  branches.b2a3.pv = ['Ba3', 'h6', 'f4'];
  branches.f2f3.pv = ['f3', 'h6', 'f4', 'hxg5', 'Qz9'];
  const [result] = await annotateTrickyMoves(game, [move], options);
  expect(result.tricky).toBeNull();
});

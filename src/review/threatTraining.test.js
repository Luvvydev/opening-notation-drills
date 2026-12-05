import { Chess } from 'chess.js';
import { findMaterialThreat, buildThreatSession, buildThreatReplay, findMateInOne } from './threatTraining';

function example(overrides = {}) {
  return {
    beforeFen: 'r3k3/8/8/8/8/8/8/RN2K3 w - - 0 1',
    uci: 'b1c3', san: 'Nc3', ply: 1, turnNumber: 1, color: 'w', classification: 'blunder',
    evaluationBefore: { lines: [{ cp: 0 }] },
    evaluationAfter: { lines: [{ cp: -400, firstMove: 'a8a1' }] },
    ...overrides,
  };
}

test('identifies a legal immediate capture after the player move', () => {
  const result = findMaterialThreat(example());
  expect(result).toMatchObject({ target: 'a1', attacker: 'a8', pieceName: 'rook', loss: 400 });
  expect(result.fen.split(' ')[1]).toBe('b');
});

test('uses the correct evaluation perspective for Black', () => {
  expect(findMaterialThreat(example({ beforeFen: 'rn2k3/8/8/8/8/8/8/R3K3 b - - 0 1', color: 'b', uci: 'b8c6', evaluationAfter: { lines: [{ cp: 400, firstMove: 'a1a8' }] } }))).toMatchObject({ target: 'a8', attacker: 'a1' });
});

test('rejects a capture with a legal recapture', () => {
  expect(findMaterialThreat(example({ beforeFen: 'r3k3/8/8/8/8/8/1B6/RN2K3 w - - 0 1' }))).toBeNull();
});

test('rejects ambiguous targets, small losses and unsupported engine moves', () => {
  expect(findMaterialThreat(example({ beforeFen: 'r3k2r/8/8/8/8/8/8/RN2K2Q w - - 0 1' }))).toBeNull();
  expect(findMaterialThreat(example({ evaluationAfter: { lines: [{ cp: -50, firstMove: 'a8a1' }] } }))).toBeNull();
  expect(findMaterialThreat(example({ evaluationAfter: { lines: [{ cp: -400, firstMove: 'e8e7' }] } }))).toBeNull();
});

test('counts distinct affected games but avoids duplicate exercise positions', () => {
  const games = ['a', 'b'].map(id => ({ sourceGame: { id }, gameData: { orientation: 'white', moves: [example(), example({ ply: 3 })] } }));
  expect(buildThreatSession(games)).toMatchObject({ gamesAnalyzed: 2, gamesAffected: 2, puzzles: [{ id: 'threat-a-1' }] });
});


test('replays the real opponent move followed by the mistake', () => {
  const previous = { color: 'b', ply: 2, uci: 'a7a8', beforeFen: '4k3/r7/8/8/8/8/8/RN2K3 b - - 0 1' };
  const move = example({ ply: 3, beforeFen: 'r3k3/8/8/8/8/8/8/RN2K3 w - - 1 2' });
  const finalFen = findMaterialThreat(move).fen;
  const replay = buildThreatReplay(move, previous, finalFen);
  expect(replay.fens).toEqual([previous.beforeFen, move.beforeFen, finalFen]);
  expect(replay.moves.map(({ from, to }) => from + to)).toEqual(['a7a8', 'b1c3']);
  expect(buildThreatSession([{ gameData: { orientation: 'white', moves: [previous, move] } }]).puzzles[0].replay).toEqual(replay);
});

test('uses only the player move when opponent context is unavailable or invalid', () => {
  const move = example();
  const finalFen = findMaterialThreat(move).fen;
  expect(buildThreatReplay(move, null, finalFen).fens).toEqual([move.beforeFen, finalFen]);
  expect(buildThreatReplay(move, { color: 'b', ply: 0, uci: 'a7a8', beforeFen: 'invalid' }, finalFen).moves).toHaveLength(1);
  expect(buildThreatReplay(move, null, 'invalid')).toBeNull();
});

test('starts mate defense before the blunder and verifies each attempted move', () => {
  const game = new Chess();
  ['e4', 'e5', 'Bc4', 'Nc6'].forEach(san => game.move(san));
  const previous = { color: 'w', ply: 5, uci: 'd1h5', beforeFen: game.fen() };
  game.move('Qh5');
  const beforeFen = game.fen();
  const move = example({
    beforeFen, uci: 'g8f6', san: 'Nf6', color: 'b', ply: 6,
    evaluationBefore: { lines: [{ cp: 0, firstMove: 'g7g6' }] },
    evaluationAfter: { lines: [{ mate: 1, firstMove: 'h5f7' }] },
  });
  const { puzzles: [puzzle] } = buildThreatSession([{ gameData: { orientation: 'black', moves: [previous, move] } }]);

  expect(puzzle).toMatchObject({
    beforeFen,
    goalLabel: 'Stop checkmate in one',
    threat: { kind: 'defense', capture: 'g7g6', target: 'g7' },
    replay: { fens: [previous.beforeFen, beforeFen], moves: [{ san: 'Qh5' }] },
  });
  ['g6', 'Qe7', 'Nh6'].forEach(san => {
    expect(game.move(san)).toBeTruthy();
    expect(findMateInOne(game)).toBeUndefined();
    game.undo();
  });
  expect(game.move('a6')).toBeTruthy();
  expect(findMateInOne(game)).toMatchObject({ san: 'Qxf7#' });
});


test('records detected weaknesses before exercise deduplication and keeps missing coverage unknown', () => {
  const mate = example({ ply: 15 });
  const fork = example({ ply: 17 });
  const cached = new WeakMap([[mate, { material: null, threat: { kind: 'backRank', fen: mate.beforeFen, target: 'a1', loss: 300 } }],
    [fork, { material: null, threat: { kind: 'fork', fen: fork.beforeFen, target: 'a1', loss: 300 } }]]);
  const sourceGame = { id: 'a', playedAt: 1, speedClass: 'rapid', isRated: true };
  const complete = { sourceGame, gameData: { orientation: 'white', moves: [mate, fork] } };
  const incomplete = { sourceGame: { ...sourceGame, id: 'b' }, gameData: { orientation: 'white', moves: [mate, { ...fork, evaluationAfter: undefined }] } };
  const results = buildThreatSession([complete, incomplete], cached).gameResults;
  expect(results[0]).toMatchObject({ hanging: false, mate: true, fork: true, opponent: false });
  expect(results[1].mate).toBeUndefined();
});

test('targeted conversion training uses the position before the lost advantage, even without a tactical motif', () => {
  const move = example({ ply: 15, evaluationBefore: { lines: [{ cp: 500, firstMove: 'a1a8' }] }, evaluationAfter: { lines: [{ cp: 0 }] } });
  const cache = new WeakMap([[move, { material: null, threat: null }]]);
  const games = [{ sourceGame: { id: 'conversion' }, gameData: { orientation: 'white', moves: [move] } }];
  expect(buildThreatSession(games, cache).puzzles).toHaveLength(0);
  const session = buildThreatSession(games, cache, 'conversion');
  expect(session.puzzles).toHaveLength(1);
  expect(session.puzzles[0]).toMatchObject({ beforeFen: move.beforeFen, goalLabel: 'Find the move that keeps your advantage', threat: { kind: 'conversion', answers: ['a1a8'] }, conversionPosition: { fen: move.beforeFen } });
  expect(session.gameResults[0].conversion).toBe(true);
});

test('targeted tactical training excludes unrelated exercises without changing history', () => {
  const first = example({ ply: 15 });
  const second = example({ ply: 17 });
  const cache = new WeakMap([[first, { material: null, threat: { kind: 'fork', fen: first.beforeFen, target: 'b1', loss: 300 } }], [second, { material: null, threat: { kind: 'mate', fen: second.beforeFen, target: 'a1', loss: 300 } }]]);
  const games = [{ gameData: { orientation: 'white', moves: [first, second] } }];
  const result = buildThreatSession(games, cache, 'fork');
  expect(result.puzzles.map(puzzle => puzzle.threat.kind)).toEqual(['fork']);
  expect(result.gameResults).toEqual(buildThreatSession(games, cache).gameResults);
  expect(buildThreatSession(games, cache, 'skewer').puzzles).toHaveLength(0);
});

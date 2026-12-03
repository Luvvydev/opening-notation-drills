import { findMaterialThreat, buildThreatSession, buildThreatReplay } from './threatTraining';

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

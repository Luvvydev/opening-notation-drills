import { Chess } from 'chess.js';
import { buildThreatSession } from './threatTraining';
import { checkingFork, findLineTactic, forcesMateInTwo } from './trainingTactics';

test.each([
  ['backRank', '6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1', 'Ra8#'],
  ['discovered', '4k3/8/8/8/8/4N3/8/4R1K1 w - - 0 1', 'Nd5+'],
  ['skewer', '3r4/8/8/8/3k4/8/R7/6K1 w - - 0 1', 'Rd2+'],
])('detects %s from a legal board and keeps the starting position intact', (kind, fen, san) => {
  const game = new Chess(fen);
  const move = game.moves({ verbose: true }).find(candidate => candidate.san === san);
  expect(findLineTactic(game, move)).toBe(kind);
  expect(game.fen()).toBe(fen);
});

test('a move that only creates a pin does not generate a drill', () => {
  const game = new Chess('4k3/4n3/8/8/8/8/R7/6K1 w - - 0 1');
  const move = game.moves({ verbose: true }).find(candidate => candidate.san === 'Re2');
  expect(findLineTactic(game, move)).toBeNull();
});

test('recognizes a bishop fork only when the rook can be won after every reply', () => {
  const game = new Chess('8/2r3k1/8/8/5B2/8/8/6K1 w - - 0 1');
  const move = game.moves({ verbose: true }).find(candidate => candidate.san === 'Be5+');
  expect(checkingFork(game, move)).toBe(true);

  const defended = new Chess('8/2r3k1/8/1n6/5B2/8/8/6K1 w - - 0 1');
  expect(checkingFork(defended, move)).toBe(false);
});

test('adds a missed mate in two to the real game puzzle queue', () => {
  const beforeFen = '7k/8/5K2/8/8/8/8/6R1 w - - 0 1';
  const game = new Chess(beforeFen);
  const legal = game.moves({ verbose: true });
  expect(forcesMateInTwo(game, legal.find(move => move.san === 'Kf7'))).toBe(true);
  expect(forcesMateInTwo(game, legal.find(move => move.san === 'Rg2'))).toBe(false);
  const mistake = {
    beforeFen, ply: 45, color: 'w', uci: 'g1g2', classification: 'miss',
    evaluationBefore: { lines: [{ mate: 2, firstMove: 'f6f7' }] },
    evaluationAfter: { lines: [{ cp: 400, firstMove: 'h8h7' }] },
  };
  const session = buildThreatSession([{ gameData: { orientation: 'white', moves: [mistake] } }]);
  expect(session.puzzles).toEqual([expect.objectContaining({
    beforeFen, goalLabel: 'Find the first move of mate in two',
    threat: expect.objectContaining({ kind: 'mateTwo', answers: ['f6f7'] }),
  })]);
});

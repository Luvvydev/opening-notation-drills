import { getConversionPosition, markWeaknessPractice, readWeaknessTrend, saveWeaknessHistory } from './weaknessInsights';

test('offers conversion only for the mistake that lost the advantage', () => {
  const mistake = {
    color: 'b', ply: 16, classification: 'blunder',
    beforeFen: '6k1/8/8/8/8/8/5r2/6K1 b - - 0 10',
    evaluationBefore: { lines: [{ cp: -450 }] },
    evaluationAfter: { lines: [{ cp: -100 }] },
  };
  const previous = { afterFen: mistake.beforeFen, from: 'h1', to: 'g1' };
  expect(getConversionPosition(mistake, previous)).toEqual({
    color: 'b', fen: mistake.beforeFen, lastMove: { from: 'h1', to: 'g1' },
  });
  expect(getConversionPosition({ ...mistake, ply: 10 })).toBeNull();
  expect(getConversionPosition({ ...mistake, evaluationBefore: { lines: [{ cp: -150 }] } })).toBeNull();
  expect(getConversionPosition({ ...mistake, evaluationAfter: { lines: [{ cp: -400 }] } })).toBeNull();
});

test('compares distinct games of the same speed and rating type before and after practice', () => {
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value) };
  const games = Array.from({ length: 20 }, (_, index) => ({
    id: String(index), speed: 'rapid', rated: true, playedAt: index + 1,
    hanging: index < 7 || index === 15,
  }));
  saveWeaknessHistory(storage, 'user', 'chesscom', 'player', games.slice(0, 10));
  expect(readWeaknessTrend(storage, 'user')).toEqual({ username: 'player', source: 'chesscom' });
  markWeaknessPractice(storage, 'user', 'chesscom', 'player', 11);
  markWeaknessPractice(storage, 'user', 'chesscom', 'PLAYER', 15);
  expect(readWeaknessTrend(storage, 'user')).toMatchObject({ earlierCount: 10, recentCount: 0 });
  saveWeaknessHistory(storage, 'user', 'chesscom', 'PLAYER', [...games, { ...games[19], id: 'blitz', speed: 'blitz' }]);
  expect(readWeaknessTrend(storage, 'user')).toMatchObject({ sampleSize: 10, earlier: 7, recent: 1, trainedAt: 11 });
  expect(readWeaknessTrend(storage, 'different-user')).toBeNull();
});

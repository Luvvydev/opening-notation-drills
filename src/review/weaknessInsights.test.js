import { compareWeaknessHistory, getConversionPosition, markWeaknessPractice, readWeaknessTrend, saveWeaknessHistory, recommendWeakness, summarizeWeaknesses, prioritizeWeaknessPuzzles, weaknessKeyForThreat } from './weaknessInsights';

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
  expect(readWeaknessTrend(storage, 'user')).toMatchObject({ username: 'player', source: 'chesscom', gameCount: 10, hangingCount: 7 });
  markWeaknessPractice(storage, 'user', 'chesscom', 'player', 11);
  markWeaknessPractice(storage, 'user', 'chesscom', 'PLAYER', 15);
  expect(readWeaknessTrend(storage, 'user')).toMatchObject({ earlierCount: 10, recentCount: 0 });
  saveWeaknessHistory(storage, 'user', 'chesscom', 'PLAYER', [...games, { ...games[19], id: 'blitz', speed: 'blitz' }]);
  expect(readWeaknessTrend(storage, 'user')).toMatchObject({ sampleSize: 10, earlier: 7, recent: 1, trainedAt: 11 });
  expect(readWeaknessTrend(storage, 'different-user')).toBeNull();
});


test('recovers existing histories without a pointer and keeps game types separate', () => {
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value),
    get length() { return contents.size; }, key: index => [...contents.keys()][index] };
  const games = [{ id: 'a', playedAt: 1, speed: 'rapid', rated: true, hanging: true },
    { id: 'b', playedAt: 2, speed: 'blitz', rated: true, hanging: false }];
  saveWeaknessHistory(storage, 'user', 'chesscom', 'player', games);
  saveWeaknessHistory(storage, 'user', 'chesscom', 'player', games);
  contents.delete('chessdrills.weaknessHistory.v1:user');
  const trend = readWeaknessTrend(storage, 'user');
  expect(trend.totalGames).toBe(2);
  expect(readWeaknessTrend(storage, 'user', trend.accountKey, 'rapid:true')).toMatchObject({ gameCount: 1, hangingCount: 1 });
  expect(readWeaknessTrend(storage, 'other')).toBeNull();
});

test('combines account histories and game types without comparing mixed training baselines', () => {
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value),
    get length() { return contents.size; }, key: index => [...contents.keys()][index] };
  const game = { id: 'a', playedAt: 1, speed: 'rapid', rated: true, hanging: true };
  saveWeaknessHistory(storage, 'user', 'chesscom', 'one', [game]);
  saveWeaknessHistory(storage, 'user', 'lichess', 'two', [{ ...game, speed: 'blitz', hanging: false }]);
  markWeaknessPractice(storage, 'user', 'chesscom', 'one', 2);
  const combined = readWeaknessTrend(storage, 'user', 'all', 'all');
  expect(combined).toMatchObject({ accountKey: 'all', groupKey: 'all', gameCount: 2, hangingCount: 1 });
  expect(combined.sampleSize).toBeUndefined();
  expect(readWeaknessTrend(storage, 'user', 'all', 'blitz:true')).toMatchObject({ gameCount: 1, hangingCount: 0 });
  expect(readWeaknessTrend(storage, 'user', 'chessdrills.weaknessHistory.v1:user:chesscom:one', 'all')).toMatchObject({ gameCount: 1, hangingCount: 1, earlierCount: 1 });
});


test('new categories can become the focus without counting old unknown values as clean games', () => {
  const old = Array.from({ length: 20 }, (_, i) => ({ hanging: i === 0 }));
  const newer = Array.from({ length: 10 }, (_, i) => ({ hanging: false, opponent: i < 5, fork: i === 0 }));
  const games = [...old, ...newer];
  expect(recommendWeakness(games)).toMatchObject({ key: 'opponent', analyzed: 10, count: 5 });
  expect(summarizeWeaknesses(games).find(item => item.key === 'mate')).toMatchObject({ analyzed: 0, count: 0, rate: null });
  expect(recommendWeakness(old)).toMatchObject({ key: 'hanging', analyzed: 20, count: 1 });
  expect(recommendWeakness([{ hanging: false }])).toBeNull();
});

test('rescanning upgrades legacy game records without duplicates or erasing known categories', () => {
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value),
    get length() { return contents.size; }, key: index => [...contents.keys()][index] };
  const game = { id: 'one', playedAt: 1, speed: 'rapid', rated: true, hanging: true };
  saveWeaknessHistory(storage, 'user', 'chesscom', 'player', [game]);
  saveWeaknessHistory(storage, 'user', 'chesscom', 'player', [{ ...game, fork: true, opponent: false }]);
  saveWeaknessHistory(storage, 'user', 'chesscom', 'player', [game]);
  const trend = readWeaknessTrend(storage, 'user', 'all', 'all');
  expect(trend.gameCount).toBe(1);
  expect(trend.weaknesses.find(item => item.key === 'fork')).toMatchObject({ analyzed: 1, count: 1 });
  expect(trend.weaknesses.find(item => item.key === 'opponent')).toMatchObject({ analyzed: 1, count: 0 });
});

test('guided practice prioritizes the requested category without dropping other exercises', () => {
  const puzzles = [{ id: 'a', threat: {} }, { id: 'b', threat: { kind: 'defense' } }, { id: 'c', threat: { kind: 'fork' }, conversionPosition: {} }];
  expect(prioritizeWeaknessPuzzles(puzzles, 'opponent').map(item => item.id)).toEqual(['b', 'a', 'c']);
  expect(prioritizeWeaknessPuzzles(puzzles, 'conversion').map(item => item.id)).toEqual(['c', 'a', 'b']);
  expect(prioritizeWeaknessPuzzles(puzzles, null)).toBe(puzzles);
  expect(weaknessKeyForThreat({ kind: 'backRank' })).toBe('mate');
});


test('compares separate chronological samples and excludes unknown categories', () => {
  const games = Array.from({ length: 25 }, (_, i) => ({
    playedAt: i + 1, hanging: i < 10, ...(i >= 5 ? { fork: i < 15 } : {}),
  }));
  const comparisons = compareWeaknessHistory(games);
  expect(comparisons.find(item => item.key === 'hanging')).toMatchObject({ earlier: 5, recent: 0, sampleSize: 10 });
  expect(comparisons.find(item => item.key === 'fork')).toMatchObject({ earlier: 10, recent: 0, sampleSize: 10 });
  expect(comparisons.find(item => item.key === 'mate')).toMatchObject({ analyzed: 0 });
  expect(comparisons.find(item => item.key === 'mate').sampleSize).toBeUndefined();
});

test('the current focus responds to newer games without removing older history', () => {
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value) };
  const games = Array.from({ length: 60 }, (_, i) => ({
    id: String(i), playedAt: i + 1, speed: 'blitz', rated: true,
    hanging: i < 40, conversion: i >= 40 && i < 48
  }));
  saveWeaknessHistory(storage, 'user', 'chesscom', 'player', games);
  const trend = readWeaknessTrend(storage, 'user');
  expect(trend).toMatchObject({ gameCount: 60, latestPlayedAt: 60, recommendation: { key: 'conversion', count: 8, analyzed: 20 } });
  expect(trend.weaknesses.find(item => item.key === 'hanging').count).toBe(40);
});

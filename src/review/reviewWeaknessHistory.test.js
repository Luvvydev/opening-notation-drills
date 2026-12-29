import { recordReviewedWeakness } from './reviewWeaknessHistory';
import { readWeaknessAccounts, readWeaknessTrend } from './weaknessInsights';

const accounts = { chesscom: 'Player', lichess: 'Player' };
const uid = 'reviewed-player';
const ownMove = {
  color: 'w', ply: 15, turnNumber: 8, classification: 'blunder',
  beforeFen: 'r3k3/8/8/8/8/8/8/RN2K3 w - - 0 1',
  uci: 'b1c3', san: 'Nc3',
  evaluationBefore: { lines: [{ cp: 500, firstMove: 'a1a8' }] },
  evaluationAfter: { lines: [{ cp: 0, firstMove: 'e8e7' }] },
};
const imported = {
  orientation: 'black',
  trainingAccount: { source: 'chesscom', username: 'player', side: 'white' },
  weaknessGame: {
    id: 'exact-provider-id', playedAt: 1798416000000, speedClass: 'blitz',
    isRated: true, sourceType: 'chesscom', white: { name: 'Player' }, black: { name: 'Opponent' }
  },
  moves: [ownMove],
};

beforeEach(() => localStorage.clear());

test('completed imported own-game reviews write actual detected results and deduplicate by game ID', () => {
  expect(recordReviewedWeakness(localStorage, uid, accounts, imported)).toBe(true);
  expect(recordReviewedWeakness(localStorage, uid, accounts, imported)).toBe(true);
  const trend = readWeaknessTrend(localStorage, uid);
  expect(trend).toMatchObject({ gameCount: 1, latestPlayedAt: 1798416000000, recommendation: { key: 'conversion', count: 1 } });
  expect(readWeaknessAccounts(localStorage, uid)[0].games[0]).toMatchObject({ id: 'exact-provider-id', conversion: true, hanging: false });
});

test.each([
  ['unlinked account', { ...imported, trainingAccount: { ...imported.trainingAccount, username: 'Opponent' } }],
  ['pasted PGN', { ...imported, weaknessGame: undefined }],
  ['missing provider data', { ...imported, weaknessGame: { ...imported.weaknessGame, isRated: null } }],
  ['wrong platform', { ...imported, weaknessGame: { ...imported.weaknessGame, sourceType: 'lichess' } }],
  ['incomplete evaluation', { ...imported, moves: [{ ...ownMove, evaluationAfter: undefined }] }],
])('does not record %s', (_, game) => {
  expect(recordReviewedWeakness(localStorage, uid, accounts, game)).toBe(false);
  expect(readWeaknessAccounts(localStorage, uid)).toEqual([]);
});

test('different remote account and signed out reviews do not pollute history', () => {
  expect(recordReviewedWeakness(localStorage, uid, { chesscom: 'SomeoneElse' }, imported)).toBe(false);
  expect(recordReviewedWeakness(localStorage, null, accounts, imported)).toBe(false);
  expect(readWeaknessAccounts(localStorage, uid)).toEqual([]);
});

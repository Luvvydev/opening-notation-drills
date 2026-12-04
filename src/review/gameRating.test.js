import { estimateGameRatings } from './gameRating';

const players = { white: { rating: 900 }, black: { rating: 900 } };
const position = (cp, bestMove = 'a2a3') => ({ bestMove, lines: [{ cp, depth: 14 }] });
function fixture(count = 20, whiteLoss = 0, blackLoss = 0) {
  const moves = [];
  const positions = [position(0)];
  for (let i = 0; i < count * 2; i += 1) {
    const white = i % 2 === 0;
    moves.push({ color: white ? 'w' : 'b', uci: 'b2b3', classification: 'good' });
    positions.push(position(white ? -whiteLoss : -whiteLoss + blackLoss));
  }
  return { moves, positions };
}
const rate = (data, ratings = players) => estimateGameRatings(data.moves, data.positions, ratings);

test('rewards accurate play and penalizes repeated losses for either color', () => {
  const clean = rate(fixture());
  const poorWhite = rate(fixture(20, 100, 100));
  expect(clean.white.rating).toBeGreaterThan(900);
  expect(clean.black.rating).toBe(clean.white.rating);
  expect(poorWhite.white.rating).toBeLessThan(clean.white.rating);
  expect(poorWhite.black.rating).toBeLessThan(clean.black.rating);
});

test('uses actual move color, including black first custom positions', () => {
  const data = fixture(10);
  data.moves.forEach((move, i) => { move.color = i % 2 ? 'w' : 'b'; });
  data.moves.forEach(move => { if (move.color === 'w') move.inBook = true; });
  const result = rate(data);
  expect(result.white).toBeNull();
  expect(result.black.meaningfulMoves).toBe(10);
});

test('ignores book and forced moves and declines short or incomplete reviews', () => {
  const data = fixture(8);
  data.moves.forEach((move, i) => { move.classification = i % 2 ? 'forced' : 'book'; });
  expect(rate(data)).toEqual({ white: null, black: null });
  expect(rate(fixture(4))).toEqual({ white: null, black: null });
  expect(estimateGameRatings([], [position(0), position(0)], players)).toEqual({ white: null, black: null });
});

test('marks unrated games and small samples as low confidence', () => {
  expect(rate(fixture(20), {}).white.lowConfidence).toBe(true);
  expect(rate(fixture(5)).white.lowConfidence).toBe(true);
  expect(rate(fixture(20)).white.lowConfidence).toBe(false);
});

test('does not treat a missing evaluation as an equal position', () => {
  const data = fixture(8);
  data.positions = data.positions.map(() => ({ lines: [] }));
  expect(rate(data)).toEqual({ white: null, black: null });
});

test('does not punish an engine best move for search instability', () => {
  const data = fixture(20, 100, 100);
  data.moves.forEach(move => { move.uci = 'a2a3'; });
  expect(rate(data)).toEqual(rate(fixture()));
});

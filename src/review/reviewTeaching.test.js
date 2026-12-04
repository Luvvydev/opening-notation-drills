import * as ChessModule from 'chess.js';
import { getReviewTeaching, getReviewSkills } from './reviewTeaching';
const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const evaluation = cp => ({ lines: [{ cp }] });
function moveFrom(fen, san, classification, after = {}) {
  const game = new Chess(fen);
  const move = game.move(san);
  return { ...move, beforeFen: fen, afterFen: game.fen(), classification, evaluationBefore: evaluation(0), evaluationAfter: { ...evaluation(0), ...after } };
}
test('shows a legal opponent capture after a mistake and ignores an illegal reply', () => {
  const fen = '4k3/8/8/8/8/8/r7/4K2Q w - - 0 1';
  const move = moveFrom(fen, 'Qh2', 'blunder', { bestMove: 'a2h2' });
  expect(getReviewTeaching(move).arrows).toEqual([{ from: 'a2', to: 'h2', tone: 'danger' }]);
  expect(getReviewTeaching(move).action).toBe('capture');
  expect(getReviewTeaching({ ...move, evaluationAfter: { bestMove: 'a2a9' } })).toBeNull();
});
test('shows direct knight pressure on a queen', () => {
  const move = moveFrom('4k3/8/8/8/8/3N4/8/4K3 w - - 0 1', 'Nf4', 'best');
  expect(getReviewTeaching(move)).toBeNull();
  const fork = moveFrom('4k3/8/7q/8/8/4N3/8/4K3 w - - 0 1', 'Nf5', 'best');
  expect(getReviewTeaching(fork).arrows).toEqual([{ from: 'f5', to: 'h6', tone: 'pressure', type: 'q' }]);
  expect(getReviewTeaching(fork).action).toBe('idea');
});
test('does not invent ratings for missing phases', () => {
  const skills = getReviewSkills([]);
  expect(skills.white.Endgame.score).toBeNull();
  expect(skills.black.Tactics.grade).toBe('none');
});

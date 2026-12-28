import { getKeyReviewPlies, stepReviewPly, getReviewContinuation, getReviewAlternative } from './reviewNavigation';

const move = classification => ({ classification });
const score = cp => ({ lines: [{ cp }] });

test('guided review keeps meaningful classifications and skips routine moves', () => {
  const moves = [
    move('book'), move('best'), move('mistake'), move('good'), move('miss'),
    { ...move('good'), tricky: {} }, move('inaccuracy'), move('brilliant'),
    move('critical'), move('forced'), move('blunder'), move('excellent')
  ];
  expect(getKeyReviewPlies(moves)).toEqual([3, 5, 6, 8, 9, 11]);
});

test('major verified swings are included, but opening, forced and unevaluated moves are not', () => {
  const swing = { evaluationBefore: score(0), evaluationAfter: score(300) };
  const moves = [
    { ...move('good'), ...swing }, { ...move('book'), ...swing },
    { ...move('forced'), ...swing }, { ...move('best'), evaluationAfter: score(300) },
    { ...move('good'), evaluationBefore: score(0), evaluationAfter: score(10) }
  ];
  expect(getKeyReviewPlies(moves)).toEqual([1]);
  expect(getKeyReviewPlies([move('mistake'), {}])).toEqual([]);
  expect(getKeyReviewPlies()).toEqual([]);
});

test('guided navigation works in both directions and respects the opening and final position', () => {
  const keys = [3, 5, 9];
  expect(stepReviewPly(0, 1, 12, keys)).toBe(3);
  expect(stepReviewPly(3, 1, 12, keys)).toBe(5);
  expect(stepReviewPly(8, 1, 12, keys)).toBe(9);
  expect(stepReviewPly(9, 1, 12, keys)).toBe(12);
  expect(stepReviewPly(12, 1, 12, keys)).toBe(12);
  expect(stepReviewPly(12, -1, 12, keys)).toBe(9);
  expect(stepReviewPly(5, -1, 12, keys)).toBe(3);
  expect(stepReviewPly(3, -1, 12, keys)).toBe(0);
  expect(stepReviewPly(0, -1, 12, keys)).toBe(0);
});

test('ordinary navigation is unchanged without key moments', () => {
  expect(stepReviewPly(0, 1, 5)).toBe(1);
  expect(stepReviewPly(3, -1, 5)).toBe(2);
  expect(stepReviewPly(5, 1, 5, [])).toBe(5);
  expect(stepReviewPly(0, -1, 5, [])).toBe(0);
});

const initialFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('Explain replays only legal saved SAN and stops at its limit or an illegal move', () => {
  expect(getReviewContinuation(initialFen, { lines: [{ pv: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'] }] })).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
  expect(getReviewContinuation(initialFen, { lines: [{ pv: ['e4', 'Qh4', 'e5'] }] })).toEqual(['e4']);
  expect(getReviewContinuation(initialFen, null)).toEqual([]);
});

test('Best opens a distinct legal branch before the actual recorded move', () => {
  const recorded = { beforeFen: initialFen, san: 'd4', from: 'd2', to: 'd4', bestMove: 'e2e4' };
  const result = getReviewAlternative(recorded, 0);
  expect(result).toMatchObject({ originPly: 0, cursor: 1, moves: ['e4'] });
  expect(result.fens[0]).toBe(initialFen);
  expect(result.fens[1]).toContain('4P3');
  expect(recorded.san).toBe('d4');
  expect(getReviewAlternative({ ...recorded, bestMove: 'd2d4' }, 0)).toBeNull();
  expect(getReviewAlternative({ ...recorded, bestMove: 'e2e8' }, 0)).toBeNull();
  expect(getReviewAlternative({ ...recorded, bestMove: null, evaluationBefore: { lines: [{ pv: ['Nf3'] }] } }, 0).moves).toEqual(['Nf3']);
});

test('Best respects the promotion supplied by the engine', () => {
  const result = getReviewAlternative({ beforeFen: '7k/P7/8/8/8/8/8/7K w - - 0 1', san: 'a8=R+', bestMove: 'a7a8q' }, 14);
  expect(result.moves).toEqual(['a8=Q+']);
  expect(result.originPly).toBe(14);
  expect(result.fens[1]).toMatch(/^Q6k/);
});

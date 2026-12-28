import { getKeyReviewPlies, stepReviewPly } from './reviewNavigation';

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

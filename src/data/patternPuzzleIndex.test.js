import PATTERNS from './patternPuzzles';
import { PATTERN_LEVEL_THEMES } from './patternPuzzleIndex';

test('pattern index reflects available tactics at every difficulty', () => {
  expect(PATTERN_LEVEL_THEMES).toEqual(Object.fromEntries(Object.entries(PATTERNS).map(([level, puzzles]) => [
    level, [...new Set(puzzles.flatMap((puzzle) => puzzle[4]))].sort()
  ])));
});

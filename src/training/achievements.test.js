import { achievementCollection, activityDayCount, privateAchievementStats } from "./achievements";

test("uses existing practice counters and counts each activity day once", () => {
  const metrics = privateAchievementStats({ lines: { a: { x: { timesCompleted: 3, timesClean: 2 }, y: { timesClean: 0 } }, b: { z: { timesCompleted: 2, timesClean: 1 } } } }, { best: 7 }, { "2026-12-01": 1 }, { "2026-12-01": 3, "2026-12-02": 1 });
  expect(metrics).toEqual({ linesLearned: 2, cleanRuns: 3, streakBest: 7, activeDays: 2 });
  expect(achievementCollection(metrics, true).map(item => item.id)).toEqual(["consistency"]);
});

test("earned milestones use best streak rather than current streak, and cap meter", () => {
  const collection = achievementCollection({ streakBest: 10, streakCurrent: 0, linesLearned: 9, cleanRuns: 25, activeDays: 29 });
  expect(collection.map(item => item.earned)).toEqual([true, false, false, true]);
  expect(collection[0].progress).toBe(7);
  expect(collection[2].progress).toBe(9);
});

test("missing and invalid counters cannot unlock awards", () => {
  expect(achievementCollection({ streakBest: null, activeDays: Infinity, linesLearned: "100", cleanRuns: -10 }, true)).toEqual([]);
  expect(activityDayCount({ bad: 10, "2026-12-02": 0, "2026-12-03": 2 })).toBe(1);
});

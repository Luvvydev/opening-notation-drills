import { dailyObjectives, mergeDailyObjectives, readDailyObjectives, recordDailyObjective, recordDailyVisionPosition, readDailyVision, recordDailyPatternPosition, readDailyPatterns, recordDailyMistakePosition, readDailyMistakes, personalizedTrainingStatus } from "./dailyObjectives";
import { getStreakState, ymdLocal } from "../utils/streak";

beforeEach(() => localStorage.clear());

test("free objectives are attainable without premium and premium adds tactics", () => {
  expect(dailyObjectives(false).map(item => item.key)).toEqual(["vision", "opening"]);
  expect(dailyObjectives(true).map(item => item.key)).toEqual(["vision", "opening", "tactics"]);
});

test("daily completion is idempotent and isolated by account and date", () => {
  expect(recordDailyObjective("a", "vision")).toBe(true);
  expect(recordDailyObjective("a", "vision")).toBe(false);
  expect(recordDailyObjective("a", "opening")).toBe(true);
  expect(readDailyObjectives("a")).toEqual({ vision: true, opening: true });
  expect(readDailyObjectives("b")).toEqual({});
  expect(readDailyObjectives("a", "2000-01-01")).toEqual({});
  expect(recordDailyObjective(null, "vision")).toBe(false);
  expect(recordDailyObjective("a", "invalid")).toBe(false);
});

test("remote and local true flags merge without erasing progress or accepting unknown keys", () => {
  expect(mergeDailyObjectives({ vision: true, opening: false }, { opening: true, tactics: 1, other: true })).toEqual({ vision: true, opening: true });
});

test("qualifying training advances the existing streak once per day without a modal", () => {
  const events = [];
  const listener = event => events.push(event.detail);
  window.addEventListener("streak:updated", listener);
  try {
    recordDailyObjective("a", "vision");
    recordDailyObjective("a", "tactics");
    expect(getStreakState().current).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0].celebrate).toBe(false);
  } finally { window.removeEventListener("streak:updated", listener); }
});

test("streak offers two rest days, and expires after the next day", () => {
  const ago = days => { const date = new Date(); date.setDate(date.getDate() - days); return ymdLocal(date); };
  localStorage.setItem("chessdrills.daily_streak.v1", JSON.stringify({ current: 4, best: 7, lastCompletedDate: ago(3) }));
  expect(getStreakState().current).toBe(4);
  recordDailyObjective("a", "vision");
  expect(getStreakState().current).toBe(5);
  localStorage.setItem("chessdrills.daily_streak.v1", JSON.stringify({ current: 5, best: 7, lastCompletedDate: ago(4) }));
  expect(getStreakState()).toMatchObject({ current: 0, best: 7 });
});

test("vision progress counts unique positions immediately across visits, including remote progress", () => {
  const events = [];
  const listener = event => events.push(event.detail);
  window.addEventListener("daily-training:updated", listener);
  try {
    expect(recordDailyVisionPosition("a", "one").count).toBe(1);
    expect(recordDailyVisionPosition("a", "one").count).toBe(1);
    expect(readDailyVision("a").count).toBe(1);
    expect(readDailyVision("b").count).toBe(0);
    expect(readDailyVision("a", "2000-01-01").count).toBe(0);
    const remote = { visionPositions: { two: true, three: true } };
    expect(recordDailyVisionPosition("a", "four", remote).count).toBe(4);
    expect(readDailyObjectives("a").vision).toBeUndefined();
    expect(recordDailyVisionPosition("a", "five", remote)).toMatchObject({ count: 5, earned: true });
    expect(readDailyObjectives("a").vision).toBe(true);
    expect(recordDailyVisionPosition("a", "six").earned).toBe(false);
    expect(events.filter(event => event.key === "vision")).toHaveLength(1);
  } finally { window.removeEventListener("daily-training:updated", listener); }
});

test("personalized practice counts each saved position once, caps at five and resets by account/date", () => {
  const events = [];
  const listener = event => events.push(event.detail);
  window.addEventListener("daily-training:updated", listener);
  try {
    expect(recordDailyMistakePosition("a", "one").count).toBe(1);
    expect(recordDailyMistakePosition("a", "one").count).toBe(1);
    const remote = { mistakePositions: { two: true, three: true } };
    expect(recordDailyMistakePosition("a", "four", remote).count).toBe(4);
    expect(recordDailyMistakePosition("a", "five", remote).count).toBe(5);
    expect(recordDailyMistakePosition("a", "six").count).toBe(5);
    expect(readDailyMistakes("a").count).toBe(5);
    expect(readDailyMistakes("b").count).toBe(0);
    expect(readDailyMistakes("a", "2000-01-01").count).toBe(0);
    expect(events).toHaveLength(3);
    expect(events[0].completed).toEqual({ mistakePositions: { one: true } });
    expect(readDailyObjectives("a").tactics).toBeUndefined();
  } finally { window.removeEventListener("daily-training:updated", listener); }
});

test("profile does not present an endless quota after daily tactics or five reviewed positions", () => {
  const mastery = { stats: { total: 40, due: 30 } };
  expect(personalizedTrainingStatus({ reviewed: 0, mastery })).toMatchObject({ message: "0/5 reviewed today", action: "Train my mistakes" });
  expect(personalizedTrainingStatus({ reviewed: 3, mastery })).toMatchObject({ message: "3/5 reviewed today", action: "Continue practice" });
  expect(personalizedTrainingStatus({ reviewed: 5, mastery })).toMatchObject({ message: "5 positions reviewed today", complete: true, action: "More practice" });
  expect(personalizedTrainingStatus({ tacticsDone: true, reviewed: 1, mastery })).toMatchObject({ message: "Daily Pattern Recognition complete", complete: true, action: "More practice" });
  expect(personalizedTrainingStatus({ tacticsDone: true, reviewed: 0, mastery })).toMatchObject({ message: "Daily Pattern Recognition complete", complete: true });
  expect(personalizedTrainingStatus({ reviewed: 2, mastery: { stats: { total: 7, due: 0 } } })).toMatchObject({ message: "You’re caught up.", complete: true });
  expect(personalizedTrainingStatus({ reviewed: 0, mastery: { stats: { total: 0, due: 0 } } })).toMatchObject({ action: "Review a game", link: "/my-games" });
});

test("daily patterns preserve unique partial positions across visits and merge remote progress", () => {
  expect(recordDailyPatternPosition("a", "p1").count).toBe(1);
  expect(recordDailyPatternPosition("a", "p1").count).toBe(1);
  expect(recordDailyPatternPosition("a", "p2").count).toBe(2);
  const remote = { patternPositions: { p1: true, p3: true, p4: true } };
  expect(readDailyPatterns("a", undefined, remote).count).toBe(4);
  expect(recordDailyPatternPosition("a", "p5", remote).earned).toBe(true);
  expect(readDailyObjectives("a").tactics).toBe(true);
  expect(readDailyPatterns("b").count).toBe(0);
  expect(readDailyPatterns("a", "2000-01-01").count).toBe(0);
});

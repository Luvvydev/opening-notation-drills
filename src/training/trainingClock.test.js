import { configureTrainingClock, trainingDate } from "./trainingClock";
import { ymdLocal } from "../utils/streak";

test("local fallback and account-specific server anchored date", () => {
  expect(trainingDate("guest")).toBe(ymdLocal());
  configureTrainingClock("ny", { enabled: true, timeZone: "America/New_York", serverNowMs: Date.UTC(2026, 11, 24, 2) });
  configureTrainingClock("tokyo", { enabled: true, timeZone: "Asia/Tokyo", serverNowMs: Date.UTC(2026, 11, 24, 2) });
  expect(trainingDate("ny")).toBe("2026-12-23");
  expect(trainingDate("tokyo")).toBe("2026-12-24");
  configureTrainingClock("ny", { enabled: false });
  expect(trainingDate("ny")).toBe(ymdLocal());
});

test("two devices use the same pinned midnight including daylight saving time", () => {
  const now = jest.spyOn(performance, "now").mockReturnValue(0);
  try {
    // UTC midnight is not the account's midnight. On March 9, DST uses UTC-4.
    const before = Date.UTC(2026, 2, 9, 3, 59, 59);
    for (const uid of ["desktop", "mobile"]) {
      configureTrainingClock(uid, { enabled: true, timeZone: "America/New_York", serverNowMs: before });
      expect(trainingDate(uid)).toBe("2026-03-08");
    }
    now.mockReturnValue(1000);
    expect(trainingDate("desktop")).toBe("2026-03-09");
    expect(trainingDate("mobile")).toBe("2026-03-09");
  } finally { now.mockRestore(); }
});

test("clock reanchoring uses server time after sleep, not the device wall clock", () => {
  const now = jest.spyOn(performance, "now").mockReturnValue(100);
  try {
    configureTrainingClock("sleep", { enabled: true, timeZone: "UTC", serverNowMs: Date.UTC(2026, 11, 24, 23, 59) });
    expect(trainingDate("sleep")).toBe("2026-12-24");
    configureTrainingClock("sleep", { enabled: true, timeZone: "UTC", serverNowMs: Date.UTC(2026, 11, 25, 1) });
    expect(trainingDate("sleep")).toBe("2026-12-25");
  } finally { now.mockRestore(); }
});

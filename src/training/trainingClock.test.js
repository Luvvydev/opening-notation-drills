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

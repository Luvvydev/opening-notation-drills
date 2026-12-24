import { readRecommendations, selectRecommendation, markRecommendationImpression } from "../training/recommendations";
import { accountAgeBucket, installRegisteredActivityTracking, reportTrainingActivity } from "./trainingActivity";

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

test("account age uses Firebase creation time, not first visit on this device", () => {
  const now = Date.parse("2026-12-21T18:00:00Z");
  const user = { metadata: { creationTime: "2026-12-14T18:00:00Z" } };
  expect(accountAgeBucket(user, now)).toBe("day_7");
  expect(accountAgeBucket({}, now)).toBe("unknown");
  expect(accountAgeBucket({ metadata: { creationTime: "2026-01-01T00:00:00Z" } }, now)).toBe("day_30_plus");
});

test("authenticated daily events are deduplicated per mode and exclude other accounts", () => {
  const send = jest.fn();
  const user = { uid: "registered-trainer", metadata: { creationTime: new Date().toISOString() } };
  const stop = installRegisteredActivityTracking(user, send);
  window.dispatchEvent(new Event("focus"));
  const modes = ["openings", "game_review", "review_puzzles", "saved_mistakes", "pattern_recognition", "board_vision", "notation", "visualization"];
  for (const mode of modes) {
    reportTrainingActivity(mode, user.uid);
    reportTrainingActivity(mode, user.uid);
  }
  reportTrainingActivity("invalid", user.uid);
  reportTrainingActivity("board_vision", "other-user");
  stop();
  expect(send.mock.calls.filter(args => args[0] === "registered_user_active")).toHaveLength(1);
  expect(send.mock.calls.filter(args => args[0] === "registered_training_active").map(args => args[1].training_mode)).toEqual(modes);
  expect(send.mock.calls[0][1]).toEqual({ account_age_bucket: "day_0" });
});

test("guests do not produce registered activity events", () => {
  const send = jest.fn();
  const stop = installRegisteredActivityTracking(null, send);
  reportTrainingActivity("notation");
  stop();
  expect(send).not.toHaveBeenCalled();
});

test("a new UTC day permits another training event without creating new storage keys", () => {
  const send = jest.fn();
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-21T23:59:00Z"));
  const stop = installRegisteredActivityTracking({ uid: "day-rollover-user" }, send);
  reportTrainingActivity("openings");
  const keys = localStorage.length;
  now.mockReturnValue(Date.parse("2026-12-22T00:01:00Z"));
  reportTrainingActivity("openings");
  reportTrainingActivity("openings");
  stop();
  now.mockRestore();
  expect(send.mock.calls.filter(args => args[0] === "registered_user_active")).toHaveLength(2);
  expect(send.mock.calls.filter(args => args[0] === "registered_training_active")).toHaveLength(2);
  expect(localStorage.length).toBe(keys);
});

test("recommendation analytics require real correct activity on the signed-in account", () => {
  const uid = "recommendation-analytics-user";
  const send = jest.fn();
  const stop = installRegisteredActivityTracking({ uid }, send);
  markRecommendationImpression(uid, ["notation"]);
  selectRecommendation(uid, "notation");
  reportTrainingActivity("notation", "another-account");
  reportTrainingActivity("notation", uid);
  reportTrainingActivity("notation", uid);
  expect(readRecommendations(uid).status).toBe("selected");
  reportTrainingActivity("notation", uid);
  expect(readRecommendations(uid).status).toBe("complete");
  reportTrainingActivity("notation", uid);
  stop();
  expect(send.mock.calls.filter(([name]) => name.startsWith("recommendation_")).map(([name, params]) => [name, params])).toEqual([
    ["recommendation_impression", {}],
    ["recommendation_select", { activity: "notation" }],
    ["recommendation_complete", { activity: "notation" }]
  ]);
});

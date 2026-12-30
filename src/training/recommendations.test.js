import { readRecommendations, recommendationChoices, markRecommendationImpression,
  selectRecommendation, dismissRecommendations, recordRecommendationActivity, mergeRecommendationDiscoveries } from "./recommendations";
const date = "2026-12-23";
const tomorrow = "2026-12-24";
const options = { uid: "player", date, userDoc: {}, membershipActive: false };
const ids = (overrides = {}) => recommendationChoices({ ...options, ...overrides }).map(item => item.id);
beforeEach(() => localStorage.clear());

test("three applicable free recommendations, no Premium upsell", () => {
  expect(ids()).toEqual(["threats", "rush", "avatar"]);
  expect(ids({ due: true })).not.toContain("mistakes");
  expect(ids({ due: true, membershipActive: true })).toContain("mistakes");
});

test("profile setup is detected and never suggested again after recorded completion", () => {
  const userDoc = { avatar: { dataUrl: "data:image/png;base64,A" }, trainingAccounts: { chesscom: "Player" }, username: "player" };
  expect(ids({ userDoc })).toContain("public_profile");
  expect(ids({ userDoc })).not.toContain("avatar");
  expect(ids({ userDoc })).not.toContain("accounts");
  recordRecommendationActivity("player", "avatar", { date });
  expect(ids({ date: tomorrow })).not.toContain("avatar");
});

test("impressions do not rotate choices immediately, but rotate the following day", () => {
  const first = ids();
  markRecommendationImpression("player", first, date);
  expect(ids()).toEqual(first);
  expect(ids({ date: tomorrow })).not.toEqual(first);
});

test("completed session is necessary and a selected activity can be changed", () => {
  selectRecommendation("player", "rush", date);
  expect(readRecommendations("player", date).status).toBe("selected");
  expect(recordRecommendationActivity("player", "rush", { date, qualified: false })).toBe(false);
  expect(recordRecommendationActivity("player", "avatar", { date })).toBe(false);
  selectRecommendation("player", "notation", date);
  expect(recordRecommendationActivity("player", "notation", { date })).toBe(false);
  expect(recordRecommendationActivity("player", "notation", { date })).toBe(false);
  expect(recordRecommendationActivity("player", "notation", { date })).toBe(true);
  expect(readRecommendations("player", date).status).toBe("complete");
  expect(ids()).toEqual([]);
  expect(selectRecommendation("player", "rush", date)).toBe(false);
});

test("daily dismissal persists but never affects another account or tomorrow", () => {
  dismissRecommendations("player", date);
  expect(ids()).toEqual([]);
  expect(ids({ uid: "other" })).toHaveLength(3);
  expect(ids({ date: tomorrow })).toHaveLength(3);
  expect(recordRecommendationActivity("player", "rush", { date })).toBe(false);
  expect(readRecommendations("player", date).status).toBe("dismissed");
});

test("avoid already used activities without blocking valid selected progress", () => {
  recordRecommendationActivity("player", "rush", { date });
  expect(ids()).not.toContain("rush");
  selectRecommendation("player", "notation", date);
  recordRecommendationActivity("player", "notation", { date });
  expect(ids()).toContain("notation");
  expect(ids({ membershipActive: true, patternUsed: true })).not.toContain("patterns");
});

test("expired membership removes selected paid activity and empty queues cannot be suggested", () => {
  selectRecommendation("player", "mistakes", date);
  expect(ids({ membershipActive: false, due: true })).not.toContain("mistakes");
  expect(ids({ membershipActive: true, due: false })).not.toContain("mistakes");
});

test("a new date does not credit a previously selected activity", () => {
  selectRecommendation("player", "rush", date);
  expect(recordRecommendationActivity("player", "rush", { date: tomorrow })).toBe(false);
  expect(readRecommendations("player", tomorrow).status).toBe("");
});

test("cloud discovery stays complete across days and does not complete daily practice", () => {
  selectRecommendation("player", "rush", date);
  mergeRecommendationDiscoveries("player", { public_profile: true, avatar: true, accounts: false, rush: true }, date);
  expect(readRecommendations("player", date).status).toBe("selected");
  expect(readRecommendations("player", tomorrow).done).toEqual({ avatar: date, public_profile: date });
  expect(ids({ date: tomorrow, userDoc: { username: "player" } })).not.toContain("public_profile");
  expect(readRecommendations("other", tomorrow).done).toEqual({});
  mergeRecommendationDiscoveries("player", { avatar: false }, tomorrow);
  expect(readRecommendations("player", tomorrow).done.avatar).toBe(date);
});

test("offered profile setup completes without clicking its recommendation", () => {
  markRecommendationImpression("player", ids(), date);
  expect(recordRecommendationActivity("player", "avatar", { date })).toBe(true);
  expect(readRecommendations("player", date).selected).toBe("avatar");
  expect(ids()).toEqual([]);
  expect(recordRecommendationActivity("player", "accounts", { date })).toBe(false);
});

test("fills spare choices with repeatable training after discoveries and daily activities", () => {
  const userDoc = { avatarUrl: "avatar", trainingAccounts: { chesscom: "Player" }, username: "player" };
  mergeRecommendationDiscoveries("player", { avatar: true, accounts: true, public_profile: true }, date);
  for (const id of ["rush", "threats", "notation", "visualization"]) recordRecommendationActivity("player", id, { date });
  expect(ids({ userDoc, membershipActive: true, patternUsed: true, due: true })).toHaveLength(3);
  expect(ids({ userDoc, membershipActive: true, patternUsed: true, due: true })).not.toContain("public_profile");
});

test("custom display name is a one-time discovery, only for unfinished profiles", () => {
  const userDoc = { avatarUrl: "avatar", trainingAccounts: { chesscom: "player" }, username: "player", displayName: "" };
  mergeRecommendationDiscoveries("player", { public_profile: true }, date);
  expect(ids({ userDoc })).toContain("customize_profile");
  expect(ids({ userDoc: { ...userDoc, displayName: "My Name" } })).not.toContain("customize_profile");
  expect(ids({ userDoc: { ...userDoc, displayName: "Player" } })).not.toContain("customize_profile");
  expect(ids({ userDoc: { ...userDoc, displayName: "player" } })).not.toContain("customize_profile");
  expect(ids({ userDoc: { ...userDoc, displayName: "  " } })).toContain("customize_profile");
  expect(selectRecommendation("player", "customize_profile", date)).toBe(true);
  expect(ids({ userDoc: { ...userDoc, displayName: "Player" } })).not.toContain("customize_profile");
  markRecommendationImpression("player", ids({ userDoc }), date);
  expect(recordRecommendationActivity("player", "customize_profile", { date })).toBe(true);
  expect(ids({ userDoc, date: tomorrow })).not.toContain("customize_profile");
  expect(selectRecommendation("player", "customize_profile", tomorrow)).toBe(false);
  expect(recordRecommendationActivity("player", "customize_profile", { date: tomorrow })).toBe(false);
});

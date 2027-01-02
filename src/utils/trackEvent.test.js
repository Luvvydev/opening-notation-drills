import { logEvent } from "firebase/analytics";
import { trackEvent, trackVerifiedPurchase, trackFirstVisit, trackDay2Return, trackMembershipMilestones } from "./trackEvent";

jest.mock("firebase/analytics", () => ({
  getAnalytics: jest.fn(() => ({})),
  isSupported: jest.fn(() => Promise.resolve(true)),
  logEvent: jest.fn()
}));
jest.mock("../firebase", () => ({ app: { options: { projectId: "chessdrills-test" } }, db: {} }));

const originalLocation = window.location;
beforeEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { hostname: "chessdrills.net", pathname: "/signup/", search: "" }
  });
  localStorage.clear();
  sessionStorage.clear();
  logEvent.mockClear();
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  localStorage.clear();
  sessionStorage.clear();
});

test("signup funnel events distinguish first discovery from the current entry", async () => {
  localStorage.setItem("chessdrills.discovery.v1", JSON.stringify({
    channel: "referral", source: "other", landing: "/home", at: Date.now() - 86400000
  }));
  sessionStorage.setItem("chessdrills.discovery.entry.v1", JSON.stringify({
    channel: "organic_search", source: "google", landing: "/chess-opening-drills", at: Date.now()
  }));

  trackEvent("signup_page_view", { source: "guide" });
  trackEvent("signup_complete", { source: "guide" });
  await new Promise(resolve => setTimeout(resolve, 0));

  for (const name of ["signup_page_view", "signup_complete"]) {
    expect(logEvent).toHaveBeenCalledWith(expect.anything(), name, expect.objectContaining({
      feature_source: "guide",
      discovery_channel: "referral",
      discovery_source: "other",
      discovery_landing: "/home",
      entry_channel: "organic_search",
      entry_source: "google",
      entry_landing: "/chess-opening-drills"
    }));
  }
  for (const [, , params] of logEvent.mock.calls) {
    expect(params).not.toHaveProperty("source");
    expect(params).not.toHaveProperty("session_id");
    expect(params.cd_session_id).toMatch(/^session_/);
  }
});

test("first-touch attribution works when the current entry is unavailable", async () => {
  localStorage.setItem("chessdrills.discovery.v1", JSON.stringify({
    channel: "organic_search", source: "google", landing: "/openings", at: Date.now()
  }));
  trackEvent("signup_complete");
  await new Promise(resolve => setTimeout(resolve, 0));
  const signup = logEvent.mock.calls.find(args => args[1] === "signup_complete");
  expect(signup[2]).toMatchObject({
    discovery_channel: "organic_search", discovery_source: "google", discovery_landing: "/openings"
  });
  expect(signup[2]).not.toHaveProperty("entry_channel");
});

test("feature events do not override acquisition or GA session attribution", async () => {
  window.location.pathname = "/my-games";
  window.location.search = "?username=private-account&utm_source=youtube";
  await trackEvent("game_review_complete", { source: "game_review", session_id: "legacy" });
  await trackEvent("mistake_puzzle_attempted", { source: "single" });
  await trackEvent("mistake_puzzle_attempted", { source: "threat" });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(logEvent.mock.calls.map(args => args[2].feature_source)).toEqual(["game_review", "single", "threat"]);
  for (const [, , params] of logEvent.mock.calls) {
    expect(params).not.toHaveProperty("source");
    expect(params).not.toHaveProperty("session_id");
    expect(params.cd_session_id).toMatch(/^session_/);
    expect(params.path).toBe("/my-games");
    expect(JSON.stringify(params)).not.toContain("private-account");
  }
});

test("our first visit is recorded once without emitting GA4's reserved event", async () => {
  localStorage.setItem("chessdrills.discovery.v1", JSON.stringify({
    channel: "organic_video", source: "youtube", landing: "/home", at: Date.now()
  }));
  trackFirstVisit();
  trackFirstVisit();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(logEvent).toHaveBeenCalledTimes(1);
  expect(logEvent).toHaveBeenCalledWith(expect.anything(), "chessdrills_first_visit", expect.objectContaining({
    discovery_channel: "organic_video", discovery_source: "youtube"
  }));
  await trackEvent("first_visit");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(logEvent.mock.calls.every(args => args[1] === "chessdrills_first_visit")).toBe(true);
});

test("D2 return uses the second full elapsed day and logs once", async () => {
  const now = 1800000000000;
  const clock = jest.spyOn(Date, "now").mockReturnValue(now);
  try {
    localStorage.setItem("chessdrills_first_seen_v1", String(now - 24 * 3600000));
    trackDay2Return();
    clock.mockReturnValue(now + 24 * 3600000 - 1);
    trackDay2Return();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(logEvent).not.toHaveBeenCalled();
    clock.mockReturnValue(now + 24 * 3600000);
    trackDay2Return();
    trackDay2Return();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(expect.anything(), "day_2_return", expect.objectContaining({
      return_age_hours: 48, retention_window: "elapsed_48_to_72h"
    }));
    localStorage.removeItem("chessdrills_day_2_return_logged_v1");
    clock.mockReturnValue(now + 48 * 3600000);
    trackDay2Return();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(logEvent).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

test("observing an existing trial does not count as a new trial start", async () => {
  trackMembershipMilestones({ uid: "existing-trial" }, { trialUsed: true, membershipTier: "free" });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(logEvent).toHaveBeenCalledWith(expect.anything(), "trial_membership_seen", expect.objectContaining({
    feature_source: "membership_state"
  }));
  expect(logEvent.mock.calls.some(args => args[1] === "trial_start")).toBe(false);
});

test("verified positive payment emits the legacy and standard GA purchase once", async () => {
  const purchase = { conversionId: "test-purchase-abc", currency: "USD", value: 5.99 };
  const user = { uid: "test-user" };
  window.location.pathname = "/payment/success";
  window.location.search = "?subscription_id=not-for-analytics";
  trackVerifiedPurchase(purchase, user);
  trackVerifiedPurchase(purchase, user);
  await new Promise(resolve => setTimeout(resolve, 0));
  const legacy = logEvent.mock.calls.filter(args => args[1] === "purchase_completed");
  const standard = logEvent.mock.calls.filter(args => args[1] === "purchase");
  expect(legacy).toHaveLength(1);
  expect(standard).toHaveLength(1);
  expect(standard[0][2]).toMatchObject({
    transaction_id: "test-purchase-abc",
    value: 5.99,
    currency: "USD",
    path: "/payment/success",
    items: [{ item_id: "chessdrills_premium", item_name: "ChessDrills Premium", price: 5.99, quantity: 1 }]
  });
  expect(standard[0][2]).not.toHaveProperty("uid");
});

test("unverified, invalid or signed-out payment cannot emit purchase events", async () => {
  trackVerifiedPurchase(null, { uid: "test-user" });
  trackVerifiedPurchase({ conversionId: "bad", currency: "USD", value: 0 }, { uid: "test-user" });
  trackVerifiedPurchase({ conversionId: "guest", currency: "USD", value: 10 }, null);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(logEvent).not.toHaveBeenCalled();
});

test("failed SDK queue does not permanently suppress the standard purchase", async () => {
  const purchase = { conversionId: "retry-payment", currency: "USD", value: 5.99 };
  const user = { uid: "test-user" };
  logEvent.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw Error("SDK unavailable"); });
  expect(await trackVerifiedPurchase(purchase, user)).toBe(false);
  expect(localStorage.getItem("chessdrills.purchase_event.retry-payment")).toBe("1");
  expect(localStorage.getItem("chessdrills.purchase_ga4.retry-payment")).toBeNull();
  expect(await trackVerifiedPurchase(purchase, user)).toBe(true);
  expect(await trackVerifiedPurchase(purchase, user)).toBe(true);
  expect(logEvent.mock.calls.map(args => args[1])).toEqual(["purchase_completed", "purchase", "purchase"]);
});

test("self-reported discovery stays separate from automatic attribution", async () => {
  localStorage.setItem("chessdrills.discovery.v1", JSON.stringify({
    channel: "organic_video", source: "youtube", landing: "/home", at: Date.now()
  }));
  sessionStorage.setItem("chessdrills.discovery.entry.v1", JSON.stringify({
    channel: "organic_search", source: "google", landing: "/training", at: Date.now()
  }));
  trackEvent("signup_discovery_response", { reported_source: "reddit" });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(logEvent).toHaveBeenCalledWith(expect.anything(), "signup_discovery_response", expect.objectContaining({
    reported_source: "reddit",
    discovery_source: "youtube",
    discovery_channel: "organic_video",
    entry_source: "google"
  }));
  expect(logEvent.mock.calls[0][2]).not.toHaveProperty("source");
});

import { logEvent } from "firebase/analytics";
import { trackEvent, trackVerifiedPurchase } from "./trackEvent";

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
      source: "guide",
      discovery_channel: "referral",
      discovery_source: "other",
      discovery_landing: "/home",
      entry_channel: "organic_search",
      entry_source: "google",
      entry_landing: "/chess-opening-drills"
    }));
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

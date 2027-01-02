import { httpsCallable } from "firebase/functions";
import { isLocalTest, trackVerifiedPurchase } from "./trackEvent";
import { getRecoverableCheckout, installPurchaseRecovery, rememberPurchaseTracked } from "./purchaseRecovery";

jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("../firebase", () => ({ functions: {} }));
jest.mock("./trackEvent", () => ({
  isLocalTest: jest.fn(() => false),
  trackVerifiedPurchase: jest.fn()
}));

const now = 1800000000000;
const hour = 3600000;
const purchase = { conversionId: "verified", value: 5.99, currency: "USD" };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const verify = jest.fn();
const doc = {
  membershipActive: true,
  membershipTier: "member",
  pendingPaypalSubscriptionId: "sub",
  paypalSubscriptionId: "sub",
  pendingPaypalCreatedAt: { toMillis: () => now - hour }
};
let clock;
let visibility;
let user;
let installations;
let sequence = 0;

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  clock = jest.spyOn(Date, "now").mockReturnValue(now);
  visibility = "visible";
  jest.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  user = { uid: "purchase-recovery-" + (++sequence) };
  installations = [];
  isLocalTest.mockReturnValue(false);
  httpsCallable.mockReturnValue(verify);
  verify.mockResolvedValue({ data: { purchase } });
  trackVerifiedPurchase.mockResolvedValue(true);
});
afterEach(() => {
  installations.forEach(stop => stop());
  clock.mockRestore();
  jest.restoreAllMocks();
  localStorage.clear();
});

function install(start = now - hour) {
  const stop = installPurchaseRecovery(user, "sub", start);
  installations.push(stop);
  return stop;
}
function focus() { window.dispatchEvent(new Event("focus")); }

test("only a recent matching activated checkout can be considered", () => {
  expect(getRecoverableCheckout(user, doc)).toEqual({ subscriptionId: "sub", startedAt: now - hour });
  expect(getRecoverableCheckout(null, doc)).toBeNull();
  expect(getRecoverableCheckout(user, { ...doc, membershipActive: false })).toBeNull();
  expect(getRecoverableCheckout(user, { ...doc, membershipTier: "trial" })).toBeNull();
  expect(getRecoverableCheckout(user, { ...doc, paypalSubscriptionId: "other" })).toBeNull();
  expect(getRecoverableCheckout(user, doc, now + 7 * 24 * hour)).toBeNull();
});

test("a verified purchase is queued once, and later visits do not verify again", async () => {
  const stop = install();
  focus();
  await flush();
  expect(httpsCallable).toHaveBeenCalledWith({}, "getPaypalPurchase");
  expect(verify).toHaveBeenCalledWith({ subscriptionId: "sub" });
  expect(trackVerifiedPurchase).toHaveBeenCalledWith(purchase, user);
  stop();
  clock.mockReturnValue(now + hour);
  install();
  focus();
  await flush();
  expect(verify).toHaveBeenCalledTimes(1);
  expect(trackVerifiedPurchase).toHaveBeenCalledTimes(1);
});

test("payment return completion prevents an extra verification", async () => {
  rememberPurchaseTracked(user, "sub");
  install();
  await flush();
  expect(verify).not.toHaveBeenCalled();
});

test("no payment means no conversion; checks are throttled and capped", async () => {
  verify.mockResolvedValue({ data: { purchase: null } });
  install();
  await flush();
  for (let i = 0; i < 4; i++) { focus(); await flush(); }
  expect(verify).toHaveBeenCalledTimes(1);
  for (let i = 1; i <= 5; i++) {
    clock.mockReturnValue(now + i * hour);
    focus();
    await flush();
  }
  expect(verify).toHaveBeenCalledTimes(3);
  expect(trackVerifiedPurchase).not.toHaveBeenCalled();
});

test("failed verification or SDK queue can retry later, without a charge", async () => {
  verify.mockRejectedValueOnce(Error("network"));
  trackVerifiedPurchase.mockResolvedValueOnce(false);
  install();
  await flush();
  expect(trackVerifiedPurchase).not.toHaveBeenCalled();
  clock.mockReturnValue(now + hour);
  focus();
  await flush();
  expect(trackVerifiedPurchase).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(now + 2 * hour);
  focus();
  await flush();
  expect(trackVerifiedPurchase).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(now + 3 * hour);
  focus();
  await flush();
  expect(verify).toHaveBeenCalledTimes(3);
});

test("hidden tabs and local testing never verify; a visible return can verify", async () => {
  visibility = "hidden";
  install();
  await flush();
  expect(verify).not.toHaveBeenCalled();
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
  expect(verify).toHaveBeenCalledTimes(1);
  isLocalTest.mockReturnValue(true);
  user = { uid: "local-only" };
  install();
  await flush();
  expect(verify).toHaveBeenCalledTimes(1);
});

test("cleanup prevents tracking stale verification after logout or navigation", async () => {
  let finish;
  verify.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const stop = install();
  stop();
  finish({ data: { purchase } });
  await flush();
  focus();
  await flush();
  expect(trackVerifiedPurchase).not.toHaveBeenCalled();
  expect(verify).toHaveBeenCalledTimes(1);
});

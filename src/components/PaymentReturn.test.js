import React from "react";
import { render, wait } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PaymentReturn from "./PaymentReturn";
import { httpsCallable } from "firebase/functions";
import { trackEvent, trackRedditPurchase, trackVerifiedPurchase } from "../utils/trackEvent";
import { rememberPurchaseTracked } from "../utils/purchaseRecovery";

jest.mock("../firebase", () => ({ functions: {} }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("../auth/AuthProvider", () => {
  const auth = { user: { uid: "payment-test" }, authLoading: false, userDocLoading: false, hasPaidMembership: true };
  return { useAuth: () => auth };
});
jest.mock("../utils/trackEvent", () => ({ trackEvent: jest.fn(), trackRedditPurchase: jest.fn(), trackVerifiedPurchase: jest.fn() }));
jest.mock("../utils/purchaseRecovery", () => ({ rememberPurchaseTracked: jest.fn() }));
jest.mock("./TopNav", () => () => null);
jest.mock("./SEO", () => () => null);

beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  trackVerifiedPurchase.mockResolvedValue(true);
});

function show(pathname, search) {
  return render(<MemoryRouter><PaymentReturn location={{ pathname, search }} /></MemoryRouter>);
}

test("PayPal cancellation is counted once in a checkout tab and does not verify a payment", () => {
  const view = show("/payment/cancel", "?provider=paypal&plan=monthly&method=card");
  expect(view.getByText("Checkout cancelled")).toBeTruthy();
  view.unmount();
  show("/payment/cancel", "?provider=paypal&plan=monthly&method=card");
  expect(trackEvent).toHaveBeenCalledTimes(1);
  expect(trackEvent).toHaveBeenCalledWith("checkout_cancelled", { source: "paypal_return", plan: "monthly", method: "card" }, expect.anything(), { persist: false });
  expect(httpsCallable).not.toHaveBeenCalled();
  expect(trackVerifiedPurchase).not.toHaveBeenCalled();
});

test("only the purchase callable result reaches conversion tracking", async () => {
  const purchase = { conversionId: "confirmed-payment", value: 5.99, currency: "USD" };
  const verify = jest.fn().mockResolvedValue({ data: { purchase } });
  httpsCallable.mockReturnValue(verify);
  show("/payment/success", "?subscription_id=verified-subscription");
  await wait(() => expect(trackVerifiedPurchase).toHaveBeenCalledWith(purchase, expect.objectContaining({ uid: "payment-test" })));
  expect(httpsCallable).toHaveBeenCalledWith({}, "getPaypalPurchase");
  expect(verify).toHaveBeenCalledWith({ subscriptionId: "verified-subscription" });
  expect(trackRedditPurchase).toHaveBeenCalledWith(purchase);
  await wait(() => expect(rememberPurchaseTracked).toHaveBeenCalledWith(expect.objectContaining({ uid: "payment-test" }), "verified-subscription"));
});

test("an active membership without a verified transaction does not emit a purchase", async () => {
  const verify = jest.fn().mockResolvedValue({ data: { purchase: null } });
  httpsCallable.mockReturnValue(verify);
  const view = show("/payment/success", "?subscription_id=unpaid-subscription");
  await wait(() => expect(verify).toHaveBeenCalled());
  expect(view.getByText("Premium is ready")).toBeTruthy();
  expect(trackVerifiedPurchase).not.toHaveBeenCalled();
  expect(trackRedditPurchase).not.toHaveBeenCalled();
  view.unmount();
});

test("failed analytics queue does not mark tracking complete or affect membership", async () => {
  const purchase = { conversionId: "verified-but-not-queued", value: 5.99, currency: "USD" };
  httpsCallable.mockReturnValue(jest.fn().mockResolvedValue({ data: { purchase } }));
  trackVerifiedPurchase.mockResolvedValue(false);
  const view = show("/payment/success", "?subscription_id=verified-not-queued");
  await wait(() => expect(trackVerifiedPurchase).toHaveBeenCalled());
  expect(view.getByText("Premium is ready")).toBeTruthy();
  expect(rememberPurchaseTracked).not.toHaveBeenCalled();
});

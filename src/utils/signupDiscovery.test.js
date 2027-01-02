import { doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { saveSignupDiscovery, trackSignupDiscoverySkip } from "./signupDiscovery";
import { trackEvent } from "./trackEvent";

jest.mock("firebase/firestore", () => ({
  doc: jest.fn(() => "document"),
  runTransaction: jest.fn(),
  serverTimestamp: jest.fn(() => "server-time")
}));
jest.mock("../firebase", () => ({ db: "database" }));
jest.mock("./trackEvent", () => ({ trackEvent: jest.fn() }));

const user = { uid: "new-account" };
const transaction = { get: jest.fn(), set: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  transaction.get.mockResolvedValue({ exists: () => false });
  runTransaction.mockImplementation((db, callback) => callback(transaction));
});

test("saves one private response with a server timestamp and never sends free text to Analytics", async () => {
  await saveSignupDiscovery(user, { source: "other", other: "  A newsletter  " });
  expect(doc).toHaveBeenCalledWith("database", "signupDiscovery", user.uid);
  expect(transaction.set).toHaveBeenCalledWith("document", {
    reportedSource: "other", other: "A newsletter", createdAt: "server-time"
  });
  expect(serverTimestamp).toHaveBeenCalled();
  expect(trackEvent).toHaveBeenCalledWith("signup_discovery_response", { reported_source: "other" }, user, { persist: false });
});

test("an already stored answer cannot be overwritten or logged twice", async () => {
  transaction.get.mockResolvedValue({ exists: () => true });
  await saveSignupDiscovery(user, { source: "reddit" });
  expect(transaction.set).not.toHaveBeenCalled();
  expect(trackEvent).not.toHaveBeenCalled();
});

test("validates source and identity before writing, and drops unrelated free text", async () => {
  await expect(saveSignupDiscovery(user, { source: "invalid" })).rejects.toThrow();
  await expect(saveSignupDiscovery(null, { source: "youtube" })).rejects.toThrow();
  expect(runTransaction).not.toHaveBeenCalled();
  await saveSignupDiscovery(user, { source: "reddit", other: "unrelated" });
  expect(transaction.set).toHaveBeenCalledWith("document", expect.objectContaining({ other: "" }));
});

test("skip is a category-only Analytics event and writes no document", () => {
  trackSignupDiscoverySkip(user);
  expect(runTransaction).not.toHaveBeenCalled();
  expect(trackEvent).toHaveBeenCalledWith("signup_discovery_response", { reported_source: "skipped" }, user, { persist: false });
});

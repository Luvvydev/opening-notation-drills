import { doc, onSnapshot, setDoc } from "firebase/firestore";
import { auth } from "../firebase";
import { installRecommendationDiscoverySync } from "./recommendationSync";
import { recordRecommendationActivity, readRecommendations } from "./recommendations";

jest.mock("../firebase", () => ({ auth: { currentUser: { uid: "player" } }, db: {} }));
jest.mock("firebase/firestore", () => ({
  doc: jest.fn(() => "discoveryRef"), onSnapshot: jest.fn(), setDoc: jest.fn()
}));
let receive, unsubscribe;
beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  auth.currentUser = { uid: "player" };
  unsubscribe = jest.fn();
  onSnapshot.mockImplementation((_, next) => { receive = next; return unsubscribe; });
  setDoc.mockResolvedValue(undefined);
});
test("merges local and account discoveries without changing daily status or other accounts", async () => {
  recordRecommendationActivity("player", "avatar");
  const cleanup = installRecommendationDiscoverySync("player");
  expect(doc).toHaveBeenCalledWith({}, "users", "player", "recommendationHistory", "discovery");
  expect(setDoc).not.toHaveBeenCalled();
  receive({ exists: () => true, data: () => ({ public_profile: true }) });
  expect(readRecommendations("player").done.public_profile).toBeTruthy();
  expect(readRecommendations("player").status).toBe("");
  expect(readRecommendations("other").done).toEqual({});
  expect(setDoc).toHaveBeenCalledWith("discoveryRef", { avatar: true }, { merge: true });
  await Promise.resolve();
  receive({ exists: () => true, data: () => ({ avatar: true, public_profile: true }) });
  expect(setDoc).toHaveBeenCalledTimes(1);
  auth.currentUser = { uid: "other" };
  recordRecommendationActivity("player", "accounts");
  expect(setDoc).toHaveBeenCalledTimes(1);
  cleanup();
  expect(unsubscribe).toHaveBeenCalled();
});
test("guests never access cloud discovery", () => {
  expect(installRecommendationDiscoverySync()).toBeUndefined();
  expect(doc).not.toHaveBeenCalled();
});

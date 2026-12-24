import { installCloudSync } from "./cloudSync";
import { configureTrainingClock } from "../training/trainingClock";
import { setDoc } from "firebase/firestore";

jest.mock("./activityDays", () => ({ markActivityToday: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  getFirestore: () => ({}),
  doc: (_, collection, uid) => collection + "/" + uid,
  setDoc: jest.fn().mockResolvedValue(undefined),
  serverTimestamp: () => "server-time"
}));

test("reconnect merges only local flags for the pinned day, once per day, for the active account", () => {
  localStorage.clear();
  const status = { enabled: true, timeZone: "America/New_York", serverNowMs: Date.UTC(2026, 11, 24, 2) };
  const uid = "alice";
  localStorage.setItem("chessdrills.dailyObjectives.v1." + uid, JSON.stringify({ date: "2026-12-23", completed: { opening: true } }));
  localStorage.setItem("chessdrills.dailyVision.v1." + uid, JSON.stringify({ date: "2026-12-23", positions: { a: true } }));
  localStorage.setItem("chessdrills.dailyMistakes.v1." + uid, JSON.stringify({ date: "2026-12-24", positions: { tomorrow: true } }));
  const off = installCloudSync(() => ({ uid }));
  try {
    configureTrainingClock("other", status);
    expect(setDoc).not.toHaveBeenCalled();
    configureTrainingClock(uid, { enabled: false });
    expect(setDoc).not.toHaveBeenCalled();
    configureTrainingClock(uid, status);
    expect(setDoc).toHaveBeenCalledWith("users/alice", {
      dailyTraining: { "2026-12-23": { opening: true, visionPositions: { a: true } } }, updatedAt: "server-time"
    }, { merge: true });
    configureTrainingClock(uid, status);
    expect(setDoc).toHaveBeenCalledTimes(1);
    configureTrainingClock(uid, { ...status, serverNowMs: Date.UTC(2026, 11, 24, 6) });
    expect(setDoc).toHaveBeenLastCalledWith("users/alice", {
      dailyTraining: { "2026-12-24": { mistakePositions: { tomorrow: true } } }, updatedAt: "server-time"
    }, { merge: true });
  } finally { off(); configureTrainingClock(uid, null); }
});

import { dailyCompletionNotice, claimCompletionNotice } from "./completionFeedback";

const date = "2026-12-24";
beforeEach(() => localStorage.clear());

test("free daily completes after two objectives, Premium after three", () => {
  const first = { uid: "free", date, key: "opening", completed: { opening: true } };
  expect(dailyCompletionNotice(first)).toMatchObject({ kind: "objective", title: "Openings complete" });
  const last = { ...first, key: "vision", completed: { opening: true, vision: true } };
  expect(dailyCompletionNotice(last)).toMatchObject({ kind: "daily", detail: "All 2 objectives completed" });
  expect(dailyCompletionNotice(last)).toBeNull();
  const premium = { ...last, uid: "paid", membershipActive: true };
  expect(dailyCompletionNotice(premium)).toMatchObject({ kind: "objective" });
  expect(dailyCompletionNotice({ ...premium, key: "tactics", completed: { ...last.completed, tactics: true } })).toMatchObject({ kind: "daily", detail: "All 3 objectives completed" });
});

test("remote flags merge into full completion, but previously completed cloud objectives stay silent", () => {
  const event = { uid: "remote", date, key: "vision", completed: { vision: true }, remote: { opening: true } };
  expect(dailyCompletionNotice(event)).toMatchObject({ kind: "daily" });
  expect(dailyCompletionNotice({ ...event, uid: "remote2", remote: { opening: true, vision: true } })).toBeNull();
  expect(dailyCompletionNotice({ ...event, uid: "remote3", key: "visionPosition" })).toBeNull();
  expect(dailyCompletionNotice({ ...event, uid: "remote4", completed: {} })).toBeNull();
});

test("notice receipts are daily, account scoped and survive a reload", () => {
  localStorage.setItem("chessdrills.completionFeedback.v1.persisted", JSON.stringify({ date, seen: { recommendation: true } }));
  expect(claimCompletionNotice("persisted", date, "recommendation")).toBe(false);
  expect(claimCompletionNotice("persisted", "2026-12-25", "recommendation")).toBe(true);
  expect(claimCompletionNotice("other", date, "recommendation")).toBe(true);
  expect(claimCompletionNotice("other", date, "recommendation")).toBe(false);
});

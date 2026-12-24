import { ymdLocal } from "../utils/streak";

export const TRAINING_CLOCK_UPDATED = "training-clock:updated";
const clocks = new Map();
const monotonicNow = () => typeof performance !== "undefined" ? performance.now() : Date.now();

export function configureTrainingClock(uid, status) {
  if (!uid) return;
  if (status?.enabled && typeof status.timeZone === "string" && Number.isSafeInteger(status.serverNowMs)) {
    try {
      const format = new Intl.DateTimeFormat("en-US", {
        timeZone: status.timeZone, year: "numeric", month: "2-digit", day: "2-digit"
      });
      clocks.set(uid, { format, serverNowMs: status.serverNowMs, anchor: monotonicNow() });
    } catch (_) { clocks.delete(uid); }
  } else clocks.delete(uid);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(TRAINING_CLOCK_UPDATED, { detail: { uid, configured: clocks.has(uid) } }));
}

export function trainingDate(uid) {
  const clock = clocks.get(uid);
  if (!clock) return ymdLocal();
  const parts = clock.format.formatToParts(new Date(clock.serverNowMs + Math.max(0, monotonicNow() - clock.anchor)));
  const part = type => parts.find(p => p.type === type).value;
  return part("year") + "-" + part("month") + "-" + part("day");
}

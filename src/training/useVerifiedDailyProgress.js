import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import { PATTERN_DAILY_TARGET, VISION_DAILY_TARGET } from "./dailyObjectives";
import { readProgressionAvailability, PROGRESSION_DISPLAY_UPDATED } from "./progressionPresentation";
import { trainingDate, TRAINING_CLOCK_UPDATED } from "./trainingClock";

const safeCount = (value, max) => Number.isInteger(value) ? Math.max(0, Math.min(value, max)) : 0;

// The private progression document is written by the same server transaction
// that issues the daily reward. Practice history is not proof of a reward.
export function verifiedDailyCounts(day) {
  const visionCount = safeCount(day?.vision, VISION_DAILY_TARGET);
  const patternCount = safeCount(day?.patternCount, PATTERN_DAILY_TARGET);
  return { visionCount, patternCount, completed: {
    vision: visionCount >= VISION_DAILY_TARGET,
    opening: day?.opening === true,
    tactics: day?.tactics === true
  } };
}

export default function useVerifiedDailyProgress(uid, active = true) {
  const [snapshot, setSnapshot] = useState(null);
  const [, refresh] = useState(0);
  const disabled = readProgressionAvailability(uid) === false;
  useEffect(() => {
    if (!uid || !active || disabled) return undefined;
    let alive = true;
    let failed = false;
    let unsubscribe;
    let subscription = 0;
    setSnapshot(previous => previous?.uid === uid ? previous : null);
    const subscribe = () => {
      failed = false;
      const current = ++subscription;
      try {
        unsubscribe = onSnapshot(doc(db, "users", uid, "progression", "state"), { includeMetadataChanges: true }, value => {
          if (!alive || current !== subscription || value.metadata.fromCache || value.metadata.hasPendingWrites) return;
          setSnapshot({ uid, day: value.data()?.trainingDay });
        }, () => { if (alive && current === subscription) failed = true; });
      } catch (_) { failed = true; }
    };
    const reconnect = () => {
      if (!alive || !failed) return;
      if (unsubscribe) unsubscribe();
      subscribe();
    };
    subscribe();
    window.addEventListener("focus", reconnect);
    window.addEventListener("online", reconnect);
    return () => {
      alive = false;
      if (unsubscribe) unsubscribe();
      window.removeEventListener("focus", reconnect);
      window.removeEventListener("online", reconnect);
    };
  }, [uid, active, disabled]);

  useEffect(() => {
    if (!uid || !active) return undefined;
    const update = event => {
      if (!event?.detail?.uid || event.detail.uid === uid) refresh(value => value + 1);
    };
    const timer = window.setInterval(update, 60000);
    window.addEventListener(TRAINING_CLOCK_UPDATED, update);
    window.addEventListener(PROGRESSION_DISPLAY_UPDATED, update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(TRAINING_CLOCK_UPDATED, update);
      window.removeEventListener(PROGRESSION_DISPLAY_UPDATED, update);
    };
  }, [uid, active]);

  const date = trainingDate(uid);
  const ready = Boolean(uid && active && !disabled && snapshot?.uid === uid);
  const day = ready && snapshot.day?.day === date ? snapshot.day : null;
  return { date, ready, disabled, day, ...verifiedDailyCounts(day) };
}

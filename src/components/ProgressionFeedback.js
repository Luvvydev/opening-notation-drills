import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { DAILY_OBJECTIVES_UPDATED } from "../training/dailyObjectives";
import { RECOMMENDATIONS_UPDATED } from "../training/recommendations";
import { trainingDate } from "../training/trainingClock";
import { PROGRESSION_DISPLAY_UPDATED, PROGRESSION_PREVIEW_FEEDBACK, previewProgression } from "../training/progressionPresentation";
import { claimCompletionNotice, dailyCompletionNotice } from "../training/completionFeedback";
import { loadSettings } from "./openingTrainer/otStorage";
import { trackEvent } from "../utils/trackEvent";
import { playProgressionSound } from "../training/progressionSound";
import { DEFAULT_THEME } from "../theme/boardThemes";
import "./ProgressionFeedback.css";

const priorities = { objective: 1, recommendation: 2, daily: 3, level: 4 };
const examples = {
  objective: { kind: "objective", title: "Board Vision complete", detail: "Daily objective" },
  recommendation: { kind: "recommendation", title: "Recommendation complete", detail: "Optional practice" },
  daily: { kind: "daily", title: "Daily objectives complete", detail: "All daily objectives completed" },
  level: { kind: "level", title: "Level 9 reached", detail: "Training experience" }
};

export default function ProgressionFeedback() {
  const { user, userDoc, membershipActive } = useAuth();
  const uid = user?.uid;
  const current = useRef({ user, userDoc, membershipActive });
  current.current = { user, userDoc, membershipActive };
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    setNotice(null);
    if (!uid) return undefined;
    const show = value => {
      if (!value) return;
      const settings = loadSettings(DEFAULT_THEME);
      const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const next = { ...value, uid, confetti: ["daily", "level"].includes(value.kind) && settings.showConfetti && !reduced, motion: !reduced };
      setNotice(previous => {
        if (previous?.uid === uid && priorities[previous.kind] > priorities[next.kind]) return previous;
        if (previous?.uid === uid && previous.kind === next.kind && next.xp) return { ...previous, xp: next.xp };
        return next;
      });
      playProgressionSound(settings, value.kind);
    };
    const daily = e => {
      const detail = e.detail;
      if (detail?.uid !== uid || detail.date !== trainingDate(uid)) return;
      const value = dailyCompletionNotice({ ...detail, membershipActive: current.current.membershipActive, remote: current.current.userDoc?.dailyTraining?.[detail.date] });
      if (!value) return;
      const params = { objective: detail.key, membership: current.current.membershipActive ? "premium" : "free" };
      trackEvent("daily_objective_complete", params, current.current.user, { persist: false });
      if (value.kind === "daily") trackEvent("daily_objectives_complete", { membership: params.membership }, current.current.user, { persist: false });
      show(value);
    };
    const recommendation = e => {
      if (e.detail?.uid !== uid || e.detail.event !== "complete" || !claimCompletionNotice(uid, trainingDate(uid), "recommendation")) return;
      show(examples.recommendation);
    };
    const progression = e => {
      const detail = e.detail;
      if (detail?.uid !== uid || !(detail.awardedXp > 0)) return;
      const kind = detail.levelUp ? "level" : detail.dailyAwarded ? "daily" : detail.recommendationAwarded ? "recommendation" : null;
      trackEvent("progression_reward", { reward_kind: kind || "practice", xp: detail.awardedXp, level: detail.view.level }, current.current.user, { persist: false });
      if (!kind) return; // Ordinary XP is banked in the navigation without sound.
      show({ ...examples[kind], ...(kind === "level" ? { title: "Level " + detail.view.level + " reached" } : {}), xp: detail.awardedXp });
    };
    const preview = e => {
      if (e.detail?.uid === uid && previewProgression(uid) && examples[e.detail.kind]) {
        // Deliberately bypass the daily receipts for the local visual demo only.
        setNotice(null);
        show({ ...examples[e.detail.kind], xp: { objective: 5, daily: 55, recommendation: 30, level: 5 }[e.detail.kind] });
      }
    };
    window.addEventListener(DAILY_OBJECTIVES_UPDATED, daily);
    window.addEventListener(RECOMMENDATIONS_UPDATED, recommendation);
    window.addEventListener(PROGRESSION_DISPLAY_UPDATED, progression);
    window.addEventListener(PROGRESSION_PREVIEW_FEEDBACK, preview);
    return () => {
      window.removeEventListener(DAILY_OBJECTIVES_UPDATED, daily);
      window.removeEventListener(RECOMMENDATIONS_UPDATED, recommendation);
      window.removeEventListener(PROGRESSION_DISPLAY_UPDATED, progression);
      window.removeEventListener(PROGRESSION_PREVIEW_FEEDBACK, preview);
    };
  }, [uid]);

  useEffect(() => {
    if (!notice) return undefined;
    const timeout = window.setTimeout(() => setNotice(null), notice.kind === "daily" || notice.kind === "level" ? 3400 : 2500);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  if (!notice || notice.uid !== uid) return null;
  return <div className={`progression-feedback is-${notice.kind}${notice.motion ? " has-motion" : ""}`} role="status" aria-live="polite" aria-atomic="true">
    {notice.confetti && <div className="progression-feedback-confetti" aria-hidden="true">
      {Array.from({ length: 14 }, (_, i) => <i key={i} style={{
        "--dx": ((i % 7) - 3) * 25 + "px", "--dy": -(16 + (i * 13 % 36)) + "px",
        "--spin": (i % 2 ? 130 : -100) + "deg", "--delay": (i % 4) * 35 + "ms",
        backgroundColor: ["#f4ca51", "#7fc19a", "#e6ebf1"][i % 3]
      }} />)}
    </div>}
    <span className="progression-feedback-mark" aria-hidden="true">{notice.kind === "level" ? "↑" : "✓"}</span>
    <span className="progression-feedback-copy"><strong>{notice.title}</strong><small>{notice.detail}</small></span>
    {notice.xp > 0 && <span className="progression-feedback-xp">+{notice.xp.toLocaleString()} XP</span>}
  </div>;
}

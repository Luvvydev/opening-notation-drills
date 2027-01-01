import React, { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { DAILY_OBJECTIVES_UPDATED, dailyObjectives } from "../training/dailyObjectives";
import { RECOMMENDATIONS_UPDATED } from "../training/recommendations";
import { trainingDate } from "../training/trainingClock";
import { PROGRESSION_DISPLAY_UPDATED, PROGRESSION_PREVIEW_FEEDBACK, previewProgression, readProgressionAvailability } from "../training/progressionPresentation";
import { claimCompletionNotice, dailyCompletionNotice } from "../training/completionFeedback";
import useVerifiedDailyProgress from "../training/useVerifiedDailyProgress";
import { loadSettings } from "./openingTrainer/otStorage";
import { trackEvent } from "../utils/trackEvent";
import { playProgressionSound } from "../training/progressionSound";
import { DEFAULT_THEME } from "../theme/boardThemes";
import { ONLINE_PATH } from "../online/lichessPilot";
import WorkspaceIcon from "./WorkspaceIcon";
import "./ProgressionFeedback.css";

const priorities = { objective: 1, recommendation: 2, daily: 3, level: 4 };
const examples = {
  objective: { kind: "objective", title: "Board Vision complete", detail: "Daily objective" },
  recommendation: { kind: "recommendation", title: "Bonus practice complete", detail: "Optional practice" },
  daily: { kind: "daily", title: "Daily objectives complete", detail: "All daily objectives completed" },
  level: { kind: "level", title: "Level 9 reached", detail: "Training experience" }
};

export default function ProgressionFeedback() {
  const { user, userDoc, membershipActive } = useAuth();
  const uid = user?.uid;
  const location = useLocation();
  // Avoid navigating away from the online workspace or reloading the Training hub.
  const canReturnToTraining = location.pathname !== ONLINE_PATH &&
    !(location.pathname === "/training" && !location.search);
  const current = useRef({ user, userDoc, membershipActive });
  current.current = { user, userDoc, membershipActive };
  const [notice, setNotice] = useState(null);
  const {
    ready: verifiedReady,
    date: verifiedDate,
    completed: { vision, opening, tactics },
    day: verifiedDay
  } = useVerifiedDailyProgress(uid);
  const dailyAwarded = verifiedDay?.dailyAwarded === true;
  const previousVerified = useRef(null);
  const noticeHandler = useRef(null);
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
      // A local receipt is not an XP award. Play the reward sound only on confirmation.
      if (!value.pending) playProgressionSound(settings, value.kind);
    };
    noticeHandler.current = show;
    const daily = e => {
      // Local completion can acknowledge the action right away, but it is
      // never evidence of a server award. Keep confirmed rewards separate.
      const detail = e.detail;
      if (detail?.uid !== uid || detail.date !== trainingDate(uid)) return;
      const value = dailyCompletionNotice({ ...detail, membershipActive: current.current.membershipActive, remote: current.current.userDoc?.dailyTraining?.[detail.date] });
      if (!value) return;
      if (readProgressionAvailability(uid) !== false) {
        const verified = previousVerified.current;
        if (verified?.uid === uid && verified.date === detail.date && verified.completed[detail.key]) return;
        const objective = dailyObjectives(current.current.membershipActive).find(item => item.key === detail.key);
        if (objective) show({ kind: "objective", title: objective.label + " recorded", detail: "Verifying daily progress", pending: true });
        return;
      }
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
      if (detail.dailyAwarded) {
        if (!claimCompletionNotice(uid, trainingDate(uid), "verified_daily_reward")) return;
        trackEvent("daily_objectives_complete", { membership: current.current.membershipActive ? "premium" : "free" }, current.current.user, { persist: false });
      }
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
      noticeHandler.current = null;
      window.removeEventListener(DAILY_OBJECTIVES_UPDATED, daily);
      window.removeEventListener(RECOMMENDATIONS_UPDATED, recommendation);
      window.removeEventListener(PROGRESSION_DISPLAY_UPDATED, progression);
      window.removeEventListener(PROGRESSION_PREVIEW_FEEDBACK, preview);
    };
  }, [uid]);

  useEffect(() => {
    if (!uid || !verifiedReady) { previousVerified.current = null; return; }
    const previous = previousVerified.current;
    const next = { uid, date: verifiedDate, completed: { vision, opening, tactics }, dailyAwarded };
    previousVerified.current = next;
    // Loading or synchronizing an already completed day is not a new completion.
    if (!previous || previous.uid !== uid || previous.date !== next.date) return;
    const earnedDaily = next.dailyAwarded && !previous.dailyAwarded;
    let latest;
    dailyObjectives(membershipActive, next.completed).forEach(objective => {
      if (!objective.done || previous.completed[objective.key] ||
          !claimCompletionNotice(uid, next.date, "verified_" + objective.key)) return;
      trackEvent("daily_objective_complete", { objective: objective.key, membership: membershipActive ? "premium" : "free" }, current.current.user, { persist: false });
      latest = { kind: "objective", title: objective.label + " complete", detail: "Daily objective" };
    });
    // The callable's confirmed award is the sole source of the daily reward
    // toast and sound. Do not replay it when the snapshot arrives or reloads.
    if (!earnedDaily && latest && noticeHandler.current) {
      noticeHandler.current(latest);
    }
  }, [uid, verifiedReady, verifiedDate, vision, opening, tactics, dailyAwarded, membershipActive]);

  useEffect(() => {
    if (!notice) return undefined;
    const timeout = window.setTimeout(() => setNotice(null), notice.kind === "daily" || notice.kind === "level" ? 4400 : 3500);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  if (!notice || notice.uid !== uid) return null;
  const Surface = canReturnToTraining ? Link : "div";
  const rewardXp = notice.xp > 0 ? "+" + notice.xp.toLocaleString() + " XP" : "";
  const surfaceProps = canReturnToTraining ? {
    to: "/training", onClick: () => setNotice(null), title: "Back to Training",
    "aria-label": [notice.title, notice.detail, rewardXp, "Back to Training"].filter(Boolean).join(". ")
  } : {};
  const rewardIcon = { objective: "check-circle", recommendation: "plus", daily: "trophy", level: "arrow" }[notice.kind];
  return <div className={`progression-feedback is-${notice.kind}${notice.motion ? " has-motion" : ""}`} role="status" aria-live="polite" aria-atomic="true">
    <Surface className="progression-feedback-surface" {...surfaceProps}>
      {notice.confetti && <div className="progression-feedback-confetti" aria-hidden="true">
        {Array.from({ length: 14 }, (_, i) => <i key={i} style={{
          "--dx": ((i % 7) - 3) * 25 + "px", "--dy": -(16 + (i * 13 % 36)) + "px",
          "--spin": (i % 2 ? 130 : -100) + "deg", "--delay": (i % 4) * 35 + "ms",
          backgroundColor: ["#f4ca51", "#7fc19a", "#e6ebf1"][i % 3]
        }} />)}
      </div>}
      <span className="progression-feedback-mark" aria-hidden="true"><WorkspaceIcon name={rewardIcon} /></span>
      <span className="progression-feedback-copy"><strong>{notice.title}</strong><small>{notice.detail}</small></span>
      {rewardXp && <span className="progression-feedback-xp">{rewardXp}</span>}
      {canReturnToTraining && <span className="progression-feedback-action"><span>Training</span><WorkspaceIcon name="arrow" width="15" height="15" /></span>}
    </Surface>
  </div>;
}

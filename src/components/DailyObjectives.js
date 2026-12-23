import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { ymdLocal } from "../utils/streak";
import { DAILY_OBJECTIVES_UPDATED, dailyObjectives, mergeDailyObjectives, readDailyObjectives, readDailyVision, VISION_DAILY_TARGET } from "../training/dailyObjectives";
import WorkspaceIcon from "./WorkspaceIcon";
import { hasTrainingAccounts } from "../training/trainingAccounts";
import "./DailyObjectives.css";

export default function DailyObjectives({ compact = false }) {
  const { user, userDoc, membershipActive, authLoading, userDocLoading } = useAuth();
  const uid = user?.uid;
  const [date, setDate] = useState(ymdLocal);
  const [, refresh] = useState(0);

  useEffect(() => {
    const update = () => {
      setDate(ymdLocal());
      refresh(value => value + 1);
    };
    const timer = window.setInterval(update, 60000);
    window.addEventListener(DAILY_OBJECTIVES_UPDATED, update);
    window.addEventListener("storage", update);
    window.addEventListener("focus", update);
    window.addEventListener("account:synced", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(DAILY_OBJECTIVES_UPDATED, update);
      window.removeEventListener("storage", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("account:synced", update);
    };
  }, []);

  if (!uid || authLoading || userDocLoading) return null;
  const completed = mergeDailyObjectives(readDailyObjectives(uid, date), userDoc?.dailyTraining?.[date]);
  const { count: visionCount } = readDailyVision(uid, date, userDoc?.dailyTraining?.[date]);
  if (visionCount >= VISION_DAILY_TARGET) completed.vision = true;
  const objectives = dailyObjectives(membershipActive, completed, visionCount);
  const count = objectives.filter(item => item.done).length;
  const next = objectives.find(item => !item.done);
  const progress = <div className="daily-objectives-progress" role="progressbar" aria-label="Daily objectives" aria-valuemin={0} aria-valuemax={objectives.length} aria-valuenow={count}>
    <span style={{ width: (count / objectives.length * 100) + "%" }} />
  </div>;

  const needsAccounts = membershipActive && !hasTrainingAccounts(userDoc?.trainingAccounts);
  if (compact) {
    if (needsAccounts) return <div className="daily-objectives-resume daily-objectives-resume-setup">
      <span className="daily-objectives-icon" aria-hidden="true">{next ? <WorkspaceIcon name="puzzles" /> : "✓"}</span>
      <div className="daily-objectives-resume-copy">
        <strong>{next ? "Daily objectives" : "Daily objectives complete"}</strong>
        <Link className="daily-objectives-setup-link" to="/profile#chess-accounts">Set chess accounts to personalize training <WorkspaceIcon name="arrow" /></Link>
        {progress}
      </div>
      <Link className="daily-objectives-resume-main" to="/training" aria-label={`Daily objectives: ${next ? next.label : "All objectives completed"}, ${count}/${objectives.length}`}>
        <small>{next ? next.label : "All objectives completed"}</small>
        <span className="daily-objectives-count">{count}/{objectives.length}</span>
        <WorkspaceIcon name="arrow" />
      </Link>
    </div>;
    return <Link className="daily-objectives-resume" to="/training">
      <span className="daily-objectives-icon" aria-hidden="true">{next ? <WorkspaceIcon name="puzzles" /> : "✓"}</span>
      <div className="daily-objectives-resume-copy">
        <strong>{next ? "Daily objectives" : "Daily objectives complete"}</strong>
        <small>{next ? next.label : "All objectives completed"}</small>
        {progress}
      </div>
      <span className="daily-objectives-count">{count}/{objectives.length}</span>
      <WorkspaceIcon name="arrow" />
    </Link>;
  }

  return <section className="daily-objectives" aria-label="Daily objectives">
    <div className="daily-objectives-header">
      <div>
        <h2>Daily objectives</h2>
        <span className="daily-objectives-count">{count}/{objectives.length} complete</span>
        <p className="daily-objectives-description">{next
          ? (membershipActive ? "Includes Premium training. Resets daily." : "Free daily practice. Resets daily.")
          : "Resets tomorrow"}</p>
      </div>
      {next ? <Link className="daily-objectives-continue" to={next.to}>{count ? "Continue" : "Start"} <WorkspaceIcon name="arrow" /></Link> : <span className="daily-objectives-complete" role="status">✓ Complete</span>}
    </div>
    {progress}
    <ul className="daily-objectives-list">
      {objectives.map(item => <li key={item.key} data-objective={item.key}>
        <Link className={item.done ? "is-done" : ""} to={item.to}>
          <span className="daily-objectives-check" aria-label={item.done ? "Completed" : "Not completed"}>{item.done ? "✓" : <WorkspaceIcon name={item.icon} />}</span>
          <span className="daily-objectives-task"><strong>{item.label}</strong><small>{item.detail}</small></span>
          <WorkspaceIcon name="arrow" />
        </Link>
      </li>)}
    </ul>
  </section>;
}

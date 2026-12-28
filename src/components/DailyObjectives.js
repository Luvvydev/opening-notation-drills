import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../auth/AuthProvider";
import { trainingDate, TRAINING_CLOCK_UPDATED } from "../training/trainingClock";
import { DAILY_OBJECTIVES_UPDATED, dailyObjectives, mergeDailyObjectives, readDailyObjectives, readDailyVision, readDailyPatterns, VISION_DAILY_TARGET, PATTERN_DAILY_TARGET } from "../training/dailyObjectives";
import WorkspaceIcon from "./WorkspaceIcon";
import TrainingPatternPreview from "./TrainingPatternPreview";
import { hasTrainingAccounts } from "../training/trainingAccounts";
import "./DailyObjectives.css";
import RecommendedActivities from "./RecommendedActivities";
import { RECOMMENDATIONS_UPDATED, readRecommendations } from "../training/recommendations";

export default function DailyObjectives({ compact = false, weakness, checkDue, boardSettings }) {
  const { user, userDoc, membershipActive, authLoading, userDocLoading } = useAuth();
  const uid = user?.uid;
  const [date, setDate] = useState(() => trainingDate(uid));
  const [, refresh] = useState(0);
  const [expandedObjectives, setExpandedObjectives] = useState(null);
  const [verifiedDay, setVerifiedDay] = useState(null);

  useEffect(() => {
    if (!uid || compact || authLoading || userDocLoading) return;
    return onSnapshot(doc(db, "users", uid, "progression", "state"), { includeMetadataChanges: true }, snapshot => {
      setVerifiedDay(!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites
        ? { uid, day: snapshot.data()?.trainingDay } : null);
    }, () => setVerifiedDay(null));
  }, [uid, compact, authLoading, userDocLoading]);

  useEffect(() => {
    const update = () => {
      setDate(trainingDate(uid));
      refresh(value => value + 1);
    };
    update();
    const timer = window.setInterval(update, 60000);
    window.addEventListener(TRAINING_CLOCK_UPDATED, update);
    window.addEventListener(DAILY_OBJECTIVES_UPDATED, update);
    window.addEventListener(RECOMMENDATIONS_UPDATED, update);
    window.addEventListener("storage", update);
    window.addEventListener("focus", update);
    window.addEventListener("account:synced", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(TRAINING_CLOCK_UPDATED, update);
      window.removeEventListener(DAILY_OBJECTIVES_UPDATED, update);
      window.removeEventListener(RECOMMENDATIONS_UPDATED, update);
      window.removeEventListener("storage", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("account:synced", update);
    };
  }, [uid]);

  if (!uid || authLoading || userDocLoading) return null;
  const completed = mergeDailyObjectives(readDailyObjectives(uid, date), userDoc?.dailyTraining?.[date]);
  const { count: visionCount } = readDailyVision(uid, date, userDoc?.dailyTraining?.[date]);
  if (visionCount >= VISION_DAILY_TARGET) completed.vision = true;
  const { count: patternCount } = readDailyPatterns(uid, date, userDoc?.dailyTraining?.[date]);
  if (patternCount >= PATTERN_DAILY_TARGET) completed.tactics = true;
  const objectives = dailyObjectives(membershipActive, completed, visionCount, patternCount);
  const count = objectives.filter(item => item.done).length;
  const next = objectives.find(item => !item.done);
  const progress = <div className={`daily-objectives-progress${compact ? "" : " is-segmented"}${next ? "" : " is-complete"}`} role="progressbar" aria-label="Daily objectives" aria-valuemin={0} aria-valuemax={objectives.length} aria-valuenow={count}>
    {compact ? <span style={{ width: (count / objectives.length * 100) + "%" }} /> : objectives.map(item => <span key={item.key} className={item.done ? "is-filled" : ""} aria-hidden="true" />)}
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

  const boardArtwork = <span className="daily-objectives-art-board"><TrainingPatternPreview id="daily-objectives-art-preview" settings={boardSettings} /></span>;

  const taskList = <ul className="daily-objectives-list">
      {objectives.map(item => <li key={item.key} data-objective={item.key}>
        <Link className={item.done ? "is-done" : ""} to={item.to}>
          <span className="daily-objectives-check" aria-label={item.done ? "Completed" : "Not completed"}>{item.done ? "✓" : <WorkspaceIcon name={item.key === "vision" ? "vision" : item.key === "tactics" ? "patterns" : item.icon} />}</span>
          <span className="daily-objectives-task"><strong>{item.label}</strong><small>{item.done ? "Completed" : item.detail}</small></span>
          <WorkspaceIcon name="arrow" />
        </Link>
      </li>)}
    </ul>;

  if (!next) {
    const completionKey = uid + ":" + date;
    const recommendationComplete = readRecommendations(uid, date).status === "complete";
    const expanded = expandedObjectives === completionKey;
    const confirmed = verifiedDay?.uid === uid && verifiedDay.day?.day === date ? verifiedDay.day : null;
    return <section className="daily-objectives daily-objectives-finished" aria-label="Daily objectives">
      <div className="daily-objectives-finished-row">
        <div className="daily-objectives-finished-summary">
          <span className="daily-objectives-finished-art" aria-hidden="true">{boardArtwork}</span>
          <span className="daily-objectives-finished-icon" aria-hidden="true"><WorkspaceIcon name="check-circle" /></span>
          <div className="daily-objectives-finished-copy">
            <div role="status">
              <h2>{recommendationComplete ? "Daily training complete" : "Daily objectives complete"}</h2>
              <div className="daily-objectives-finished-meta">
                <span className="daily-objectives-count">{count}/{objectives.length} complete</span>
                {progress}
                {recommendationComplete && <><span aria-hidden="true">·</span><span>Recommendation complete</span></>}
              </div>
            </div>
            <button type="button" className="daily-objectives-view" aria-expanded={expanded} aria-controls="daily-objectives-checklist" onClick={() => setExpandedObjectives(expanded ? null : completionKey)}>
              {expanded ? "Hide objectives" : "View objectives"} <span className="recommendations-chevron" aria-hidden="true" />
            </button>
          </div>
          {confirmed?.dailyAwarded && <div className="daily-objectives-earned"><strong>+50 XP</strong><small>Completion bonus</small></div>}
        </div>
        <RecommendedActivities key={completionKey} uid={uid} date={date} userDoc={userDoc} membershipActive={membershipActive} weakness={weakness} checkDue={checkDue} inlineCompletion rewardAvailable={Boolean(confirmed?.dailyAwarded && !confirmed?.recommendationAwarded)} rewardPending={!confirmed?.dailyAwarded} />
      </div>
      <div id="daily-objectives-checklist" hidden={!expanded}>
        {expanded && taskList}
      </div>
    </section>;
  }

  return <section className="daily-objectives daily-objectives-active" aria-label="Daily objectives">
    <span className="daily-objectives-active-art" aria-hidden="true">{boardArtwork}</span>
    <div className="daily-objectives-header">
      <div>
        <h2>Daily objectives</h2>
        <div className="daily-objectives-active-meta">
          <span className="daily-objectives-count">{count}/{objectives.length} complete</span>
          {progress}
        </div>
      </div>
    </div>
    <div className="daily-objectives-body">
      {taskList}
      <div className="daily-objectives-action">
        {/* Display estimate only: verified positions earn 5 XP and daily completion earns 50 XP. */}
        <div className="daily-objectives-reward-summary">
          <span className="daily-objectives-reward-icon" aria-hidden="true"><WorkspaceIcon name="trophy" /></span>
          <div className="daily-objectives-reward-copy">
            <small>Daily XP reward</small>
            <span className="daily-objectives-reward" title="Includes the 50 XP completion bonus and eligible training positions. Actual XP depends on eligibility and duplicate protection.">Up to {50 + 5 * (VISION_DAILY_TARGET + 1 + (membershipActive ? PATTERN_DAILY_TARGET : 0))} XP</span>
          </div>
        </div>
        <Link className="daily-objectives-continue" to={next.to}>{count ? "Continue daily training" : "Start daily training"} <WorkspaceIcon name="arrow" /></Link>
      </div>
    </div>
  </section>;
}

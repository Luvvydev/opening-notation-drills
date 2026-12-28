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

function AchievementTrophy() {
  return <svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="daily-trophy-metal" x1="0" y1="0" x2="1" y2=".65">
        <stop stopColor="#b27626" /><stop offset=".28" stopColor="#ffe9a4" />
        <stop offset=".49" stopColor="#f3c44d" /><stop offset=".78" stopColor="#b97d24" /><stop offset="1" stopColor="#f5cf72" />
      </linearGradient>
      <linearGradient id="daily-trophy-foot" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#ffe5a2" /><stop offset="1" stopColor="#a66b23" />
      </linearGradient>
    </defs>
    <path d="M13 10H5v5c0 7 5 11 12 12m18-17h8v5c0 7-5 11-12 12" stroke="#d7a143" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M21 27h6v8c0 2 1 4 5 5H16c4-1 5-3 5-5v-8Z" fill="url(#daily-trophy-metal)" stroke="#a9742b" />
    <path d="M12 7h24v7c0 10-5 15-12 17-7-2-12-7-12-17V7Z" fill="url(#daily-trophy-metal)" stroke="#d5a046" strokeWidth="1.1" />
    <path d="M11 7h26" stroke="#fff0b8" strokeWidth="2.4" strokeLinecap="round" />
    <path d="M16 12v3c0 6 2 10 6 12" stroke="#fff0b8" strokeOpacity=".65" strokeWidth="1.6" strokeLinecap="round" />
    <path d="m24 13 1.7 3.5 3.9.6-2.8 2.7.7 3.9-3.5-1.8-3.5 1.8.7-3.9-2.8-2.7 3.9-.6L24 13Z" fill="#fff0b8" stroke="#b78632" strokeWidth=".6" />
    <rect x="14" y="39" width="20" height="4" rx="1.4" fill="url(#daily-trophy-foot)" stroke="#bd852b" />
    <path d="M12 44h24" stroke="#f0cb76" strokeWidth="2" strokeLinecap="round" />
  </svg>;
}

function DailyTrainingAchievement({ uid, date, objectives, confirmed, boardSettings, children }) {
  const [celebrate, setCelebrate] = useState(false);
  useEffect(() => {
    const key = "chessdrills.trainingCelebrated." + uid;
    try {
      if (window.localStorage.getItem(key) === date) return;
      window.localStorage.setItem(key, date);
    } catch (_) {}
    setCelebrate(true);
  }, [uid, date]);
  const bonusXp = (confirmed?.dailyAwarded === true ? 50 : 0) + (confirmed?.recommendationAwarded === true ? 25 : 0);

  return <section className={"daily-objectives daily-objectives-achievement" + (celebrate ? " is-celebrating" : "")} aria-label="Daily objectives">
    <span className="daily-achievement-art" aria-hidden="true">
      <span className="daily-achievement-board"><TrainingPatternPreview id="daily-objectives-achievement-preview" settings={boardSettings} variant="checkmate" /></span>
    </span>
    <div className="daily-achievement-content">
      <div className="daily-achievement-header">
        <span className="daily-achievement-trophy" aria-hidden="true"><AchievementTrophy /></span>
        <div className="daily-achievement-heading" role="status">
          <h2>Daily training complete</h2>
          <p>All {objectives.length + 1} activities completed. You're all caught up for today.</p>
        </div>
        <div className="daily-achievement-reward" role="status">
          {bonusXp > 0 && <><strong>+{bonusXp} XP</strong><small>{bonusXp === 75 ? "Completion bonuses" : bonusXp === 50 ? "Daily completion bonus" : "Bonus practice reward"}</small></>}
        </div>
      </div>
      <ul className="daily-achievement-tasks" aria-label="Completed activities">
        {objectives.map(item => <li key={item.key}><Link to={item.to} aria-label={item.label + ", completed"}><WorkspaceIcon name="check-circle" /><span>{item.label}</span><WorkspaceIcon name="arrow" /></Link></li>)}
        <li className="daily-achievement-bonus"><span><WorkspaceIcon name="check-circle" /><span>Bonus practice</span></span></li>
      </ul>
    </div>
    {children}
  </section>;
}

export default function DailyObjectives({ compact = false, weakness, checkDue, boardSettings }) {
  const { user, userDoc, membershipActive, authLoading, userDocLoading } = useAuth();
  const uid = user?.uid;
  const [date, setDate] = useState(() => trainingDate(uid));
  const [, refresh] = useState(0);
  const [expandedObjectives, setExpandedObjectives] = useState(null);
  const [verifiedDay, setVerifiedDay] = useState(null);

  useEffect(() => {
    if (!uid || compact || authLoading || userDocLoading) {
      setVerifiedDay(null);
      return;
    }
    let active = true;
    let failed = false;
    let unsubscribe;
    let subscription = 0;
    // Cache snapshots must never establish or erase an already verified reward.
    // An errored listener is restored when the user returns or reconnects.
    setVerifiedDay(previous => previous?.uid === uid ? previous : null);
    const subscribe = () => {
      failed = false;
      const current = ++subscription;
      unsubscribe = onSnapshot(doc(db, "users", uid, "progression", "state"), { includeMetadataChanges: true }, snapshot => {
        if (!active || current !== subscription || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        setVerifiedDay({ uid, day: snapshot.data()?.trainingDay });
      }, () => { if (active && current === subscription) failed = true; });
    };
    const reconnect = () => {
      if (!active || !failed) return;
      if (unsubscribe) unsubscribe();
      subscribe();
    };
    subscribe();
    window.addEventListener("focus", reconnect);
    window.addEventListener("online", reconnect);
    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
      window.removeEventListener("focus", reconnect);
      window.removeEventListener("online", reconnect);
    };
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
    const recommendations = <RecommendedActivities key={completionKey} uid={uid} date={date} userDoc={userDoc} membershipActive={membershipActive} weakness={weakness} checkDue={checkDue} inlineCompletion rewardAvailable={Boolean(confirmed?.dailyAwarded && !confirmed?.recommendationAwarded)} rewardPending={!confirmed?.dailyAwarded} />;
    if (recommendationComplete) return <DailyTrainingAchievement key={completionKey} uid={uid} date={date} objectives={objectives} confirmed={confirmed} boardSettings={boardSettings}>{recommendations}</DailyTrainingAchievement>;
    return <section className="daily-objectives daily-objectives-finished" aria-label="Daily objectives">
      <div className="daily-objectives-finished-row">
        <div className="daily-objectives-finished-summary">
          <span className="daily-objectives-finished-art" aria-hidden="true">{boardArtwork}</span>
          <span className="daily-objectives-finished-icon" aria-hidden="true"><WorkspaceIcon name="check-circle" /></span>
          <div className="daily-objectives-finished-copy">
            <div role="status">
              <h2>Daily objectives complete</h2>
              <div className="daily-objectives-finished-meta">
                <span className="daily-objectives-count">{count}/{objectives.length} complete</span>
                {progress}
              </div>
            </div>
            <button type="button" className="daily-objectives-view" aria-expanded={expanded} aria-controls="daily-objectives-checklist" onClick={() => setExpandedObjectives(expanded ? null : completionKey)}>
              {expanded ? "Hide objectives" : "View objectives"} <span className="recommendations-chevron" aria-hidden="true" />
            </button>
          </div>
          {confirmed?.dailyAwarded && <div className="daily-objectives-earned"><strong>+50 XP</strong><small>Completion bonus</small></div>}
        </div>
        {recommendations}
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

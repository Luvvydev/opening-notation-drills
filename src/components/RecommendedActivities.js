import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import WorkspaceIcon from "./WorkspaceIcon";
import { RECOMMENDATIONS_UPDATED, readRecommendations, recommendationChoices,
  markRecommendationImpression, selectRecommendation, dismissRecommendations, recordRecommendationActivity } from "../training/recommendations";
import { patternProgress } from "../training/patternProgress";
import { hasTrainingAccounts } from "../training/trainingAccounts";

export default function RecommendedActivities({ uid, date, userDoc, membershipActive, weakness, checkDue, inlineCompletion = false, rewardAvailable = false, rewardPending = false }) {
  const [, refresh] = useState(0);
  const [due, setDue] = useState(null);
  const [showAlternatives, setShowAlternatives] = useState(false);
  const sectionRef = useRef(null);
  const toggleRef = useRef(null);
  useEffect(() => {
    if (!showAlternatives) return undefined;
    const onOutside = event => {
      if (sectionRef.current && !sectionRef.current.contains(event.target)) setShowAlternatives(false);
    };
    const onEscape = event => {
      if (event.key === "Escape") {
        setShowAlternatives(false);
        if (toggleRef.current) toggleRef.current.focus();
      }
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [showAlternatives]);
  const linked = hasTrainingAccounts(userDoc?.trainingAccounts);
  const state = readRecommendations(uid, date);
  const closed = ["complete", "dismissed"].includes(state.status);
  const hasAvatar = Boolean(userDoc?.avatar?.dataUrl || userDoc?.avatarUrl);
  useEffect(() => {
    const update = event => {
      if (!event.detail?.uid || event.detail.uid === uid) refresh(value => value + 1);
    };
    window.addEventListener(RECOMMENDATIONS_UPDATED, update);
    window.addEventListener("storage", update);
    window.addEventListener("focus", update);
    return () => {
      window.removeEventListener(RECOMMENDATIONS_UPDATED, update);
      window.removeEventListener("storage", update);
      window.removeEventListener("focus", update);
    };
  }, [uid]);
  useEffect(() => {
    let alive = true;
    setDue(null);
    if (!closed && membershipActive && linked && checkDue) {
      Promise.resolve().then(() => checkDue(uid)).then(value => { if (alive) setDue(Boolean(value)); })
        .catch(() => { if (alive) setDue(false); });
    } else setDue(false);
    return () => { alive = false; };
  }, [uid, date, membershipActive, linked, checkDue, closed]);
  useEffect(() => {
    if (hasAvatar && !state.done.avatar) recordRecommendationActivity(uid, "avatar", { date });
    if (linked && !state.done.accounts) recordRecommendationActivity(uid, "accounts", { date });
  }, [uid, date, hasAvatar, linked, state.done.avatar, state.done.accounts]);
  const choices = recommendationChoices({ uid, date, userDoc, membershipActive, weakness, due,
    patternUsed: patternProgress(uid, 0).lastDate === date, state });
  const ids = choices.map(item => item.id).join(",");
  useEffect(() => {
    if (due !== null && ids && !state.shown) markRecommendationImpression(uid, ids.split(","), date);
  }, [uid, date, due, ids, state.shown]);
  if (state.status === "dismissed") return null;
  if (state.status === "complete") return inlineCompletion ? null : <div className="recommendations-complete" aria-live="polite">✓ Recommendation complete</div>;
  if (due === null || !choices.length) return null;
  const featured = choices.find(item => item.id === state.selected) || choices[0];
  const alternatives = choices.filter(item => item.id !== featured.id);
  const rewardEligible = item => ["rush", "threats", "patterns", "mistakes", "avatar", "accounts", "public_profile", "customize_profile"].includes(item.id);
  const reward = (item, id) => rewardEligible(item) && (rewardAvailable || rewardPending) ?
    <small id={id} className="recommendations-item-reward" title="Requires verified daily completion and eligible activity">{rewardAvailable ? "+25 XP" : "Up to +25 XP"}</small> : null;
  const featuredReward = reward(featured, "bonus-practice-reward");
  const renderChoice = (item, isFeatured = false) => <li key={item.id} data-access={item.premium ? "premium" : "free"}>
    <Link to={item.to} aria-describedby={isFeatured && featuredReward ? "bonus-practice-reward" : undefined} onClick={event => { if (!selectRecommendation(uid, item.id, date)) event.preventDefault(); else setShowAlternatives(false); }}>
      <WorkspaceIcon name={item.id === "rush" || item.id === "threats" ? "vision" : item.id === "patterns" ? "patterns" : item.id === "mistakes" ? "personalized" : item.icon} />
      <span className="recommendations-copy"><strong>{item.title}</strong><small>{item.detail}</small>{!isFeatured && reward(item)}</span>
      <span className="recommendations-time">{!isFeatured && state.selected === item.id ? "Continue" : item.time}</span>
      {isFeatured ? <span className="recommendations-action-panel">
        <span className="recommendations-action">{state.selected === item.id ? "Continue" : item.id === "public_profile" ? "View" : item.id === "avatar" ? "Upload" : item.id === "accounts" ? "Link" : item.id === "customize_profile" ? "Customize" : "Start practice"} <WorkspaceIcon name="arrow" /></span>
      </span> : <WorkspaceIcon name="arrow" />}
    </Link>
  </li>;
  return <section ref={sectionRef} className="recommendations" aria-label="Recommended for you">
    <div className="recommendations-header">
      <div>
        <h3>Bonus practice</h3>
        {featuredReward}
      </div>
    </div>
    <ul className="recommendations-list recommendations-featured">{renderChoice(featured, true)}</ul>
    <div className="recommendations-footer">
      {alternatives.length > 0 && <button ref={toggleRef} type="button" aria-expanded={showAlternatives} aria-controls="recommendation-alternatives" onClick={() => setShowAlternatives(value => !value)}>
        {showAlternatives ? "Hide other options" : "Other options (" + alternatives.length + ")"}
        <span className="recommendations-chevron" aria-hidden="true" />
      </button>}
      <button className="recommendations-skip" type="button" onClick={() => dismissRecommendations(uid, date)}>Skip today</button>
    </div>
    {alternatives.length > 0 && <ul id="recommendation-alternatives" className="recommendations-list" hidden={!showAlternatives}>
      {showAlternatives && alternatives.map(item => renderChoice(item))}
    </ul>}
  </section>;
}

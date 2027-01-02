import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { PROGRESSION_DISPLAY_UPDATED, previewProgression, readCachedProgressionDisplay, readProgressionDisplay } from "../training/progressionPresentation";
import "./ProgressionDisplay.css";
import ProfileHint from "./ProfileHint";

export function useProgression(uid, allowCached = true) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = e => { if (e.detail?.uid === uid) refresh(n => n + 1); };
    window.addEventListener(PROGRESSION_DISPLAY_UPDATED, update);
    refresh(n => n + 1);
    return () => window.removeEventListener(PROGRESSION_DISPLAY_UPDATED, update);
  }, [uid]);
  return readProgressionDisplay(uid) || previewProgression(uid) || (allowCached ? readCachedProgressionDisplay(uid) : null);
}

const number = n => n.toLocaleString();
export const TRAINING_RANKS = [
  [1, "Bronze", "bronze"], [5, "Silver", "silver"], [10, "Gold", "gold"],
  [20, "Platinum", "platinum"], [35, "Diamond", "diamond"], [50, "Master", "master"],
  [75, "Grandmaster", "grandmaster"], [100, "Challenger", "challenger"]
];
export function trainingRank(level) {
  return TRAINING_RANKS.reduce((rank, entry) => level >= entry[0] ? entry : rank, TRAINING_RANKS[0]);
}
const percent = progress => Math.max(0, Math.min(100, 100 * progress.levelXp / Math.max(1, progress.levelTargetXp)));

export function NavigationProgression({ uid }) {
  const progress = useProgression(uid);
  const [award, setAward] = useState(null);
  useEffect(() => {
    let timer;
    setAward(null);
    const update = e => {
      if (e.detail?.uid !== uid || !(e.detail.awardedXp > 0) || e.detail.levelUp) return;
      setAward(previous => ({ uid, xp: (previous?.uid === uid ? previous.xp : 0) + e.detail.awardedXp }));
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAward(null), 1300);
    };
    window.addEventListener(PROGRESSION_DISPLAY_UPDATED, update);
    return () => { window.clearTimeout(timer); window.removeEventListener(PROGRESSION_DISPLAY_UPDATED, update); };
  }, [uid]);
  if (!progress) return null;
  return <Link className={`progression-nav progression-rank-${trainingRank(progress.level)[2]}${award?.uid === uid ? " is-banking" : ""}`} to="/profile" aria-label={`Level ${progress.level}, ${number(progress.xp)} total XP${progress.preview ? ", preview" : ""}`} title={`${number(progress.levelTargetXp - progress.levelXp)} XP to Level ${progress.level + 1}`}>
    <span className="progression-nav-level">Level <strong>{progress.level}</strong></span>
    <span className="progression-nav-track" aria-hidden="true"><i style={{ width: percent(progress) + "%" }} /></span>
    {award?.uid === uid && <span className="progression-nav-award" aria-hidden="true">+{number(award.xp)} XP</span>}
  </Link>;
}

export function ProfileProgression({ uid }) {
  const progress = useProgression(uid);
  if (!progress) return null;
  const remaining = progress.levelTargetXp - progress.levelXp;
  const rank = trainingRank(progress.level);
  const next = TRAINING_RANKS.find(entry => entry[0] > progress.level);
  return <section className={`progression-profile progression-rank-${rank[2]}`} aria-label="Training experience">
    <div className="progression-profile-heading">
      <div className="progression-identity"><strong>Level {progress.level}</strong><small className="progression-rank-name">{rank[1]}{progress.preview ? " · Preview" : ""}</small></div>
      <div className="progression-total"><span>{number(progress.xp)}</span><small>Total XP</small></div>
    </div>
    <div className="progression-track-wrap">
      <div className="progression-track" role="progressbar" aria-label="Experience toward next level" aria-valuemin={0} aria-valuemax={progress.levelTargetXp} aria-valuenow={progress.levelXp}>
        <i style={{ width: percent(progress) + "%" }} />
      </div>
      <ProfileHint id="profile-xp-hint" className="progression-track-hint" label="Experience details"
        content={<><span>{number(remaining)} XP to Level {progress.level + 1}</span><span>{next ? `${next[1]} unlocks at Level ${next[0]}` : "Highest rank unlocked"}</span></>} />
    </div>
    <div className="progression-profile-caption"><span>{number(progress.levelXp)} / {number(progress.levelTargetXp)} XP</span><span>{next ? `Next rank: ${next[1]}` : "Highest rank unlocked"}</span></div>
  </section>;
}

// Public reads expose only the server-owned XP summary.
export function usePublicProgression(uid, viewerUid, publicEnabled = true) {
  const own = useProgression(uid === viewerUid ? uid : null, false);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!publicEnabled || !uid || (own && !own.preview)) return undefined;
    let active = true;
    getDoc(doc(db, "publicProgression", uid)).then(snap => {
      if (!active || !snap.exists()) return;
      const value = snap.data();
      if (value?.schemaVersion === 1 && Number.isSafeInteger(value.level) && value.level > 0 &&
          Number.isSafeInteger(value.xp) && value.xp >= 0) setResult({ uid, level: value.level, xp: value.xp });
    }).catch(() => {});
    return () => { active = false; };
  }, [uid, own, publicEnabled]);
  return (own && !own.preview ? own : null) || (publicEnabled && result?.uid === uid ? result : null);
}

export function progressionBorder(progress) {
  if (!progress || progress.preview) return "";
  return " progression-ring progression-rank-" + trainingRank(progress.level)[2];
}

// The decorative frame is outside the avatar so it never clips the photo or upload control.
export function ProgressionAvatarFrame({ progress, children }) {
  return <div className={"progression-avatar-frame" + progressionBorder(progress)}>{children}</div>;
}

export function PublicProgression({ uid, viewerUid, publicEnabled = false, progress: supplied }) {
  const fetched = usePublicProgression(supplied === undefined ? uid : null, viewerUid, publicEnabled);
  const progress = supplied === undefined ? fetched : supplied;
  if (!uid || !progress) return null;
  return <div className={`progression-public progression-rank-${trainingRank(progress.level)[2]}`} aria-label="Training experience">
    <span className="progression-public-level">Level {progress.level} · {trainingRank(progress.level)[1]}</span><span>{number(progress.xp)} XP{progress.preview ? " · Preview" : ""}</span>
  </div>;
}

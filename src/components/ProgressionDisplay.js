import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { PROGRESSION_DISPLAY_UPDATED, previewProgression, readProgressionDisplay } from "../training/progressionPresentation";
import "./ProgressionDisplay.css";

function useProgression(uid) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = e => { if (e.detail?.uid === uid) refresh(n => n + 1); };
    window.addEventListener(PROGRESSION_DISPLAY_UPDATED, update);
    refresh(n => n + 1);
    return () => window.removeEventListener(PROGRESSION_DISPLAY_UPDATED, update);
  }, [uid]);
  return readProgressionDisplay(uid) || previewProgression(uid);
}

const number = n => n.toLocaleString();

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
  return <Link className={`progression-nav${award?.uid === uid ? " is-banking" : ""}`} to="/profile" aria-label={`Level ${progress.level}, ${number(progress.xp)} total XP${progress.preview ? ", preview" : ""}`} title={`${number(progress.levelTargetXp - progress.levelXp)} XP to Level ${progress.level + 1}`}>
    <span className="progression-nav-level">Level <strong>{progress.level}</strong></span>
    <span className="progression-nav-track" aria-hidden="true"><i style={{ width: 100 * progress.levelXp / progress.levelTargetXp + "%" }} /></span>
    {award?.uid === uid && <span className="progression-nav-award" aria-hidden="true">+{number(award.xp)} XP</span>}
  </Link>;
}

export function ProfileProgression({ uid }) {
  const progress = useProgression(uid);
  if (!progress) return null;
  const remaining = progress.levelTargetXp - progress.levelXp;
  return <section className="progression-profile" aria-label="Training experience">
    <div className="progression-profile-heading">
      <strong>Level {progress.level}</strong>
      <span>{number(progress.xp)} XP</span>
    </div>
    <div className="progression-track" role="progressbar" aria-label="Experience toward next level" aria-valuemin={0} aria-valuemax={progress.levelTargetXp} aria-valuenow={progress.levelXp}>
      <i style={{ width: 100 * progress.levelXp / progress.levelTargetXp + "%" }} />
    </div>
    <div className="progression-profile-caption"><span>{number(progress.levelXp)} / {number(progress.levelTargetXp)} XP</span><span>{number(remaining)} to Level {progress.level + 1}</span></div>

  </section>;
}

// Public reads are intentionally gated until the public progression launch.
export function PublicProgression({ uid, viewerUid, publicEnabled = false }) {
  const own = useProgression(uid === viewerUid ? uid : null);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!publicEnabled || !uid || own) return undefined;
    let active = true;
    getDoc(doc(db, "publicProgression", uid)).then(snap => {
      if (!active || !snap.exists()) return;
      const value = snap.data();
      if (value?.schemaVersion === 1 && Number.isSafeInteger(value.level) && value.level > 0 &&
          Number.isSafeInteger(value.xp) && value.xp >= 0) setResult({ uid, level: value.level, xp: value.xp });
    }).catch(() => {});
    return () => { active = false; };
  }, [uid, own, publicEnabled]);
  const progress = own || (publicEnabled && result?.uid === uid ? result : null);
  if (!uid || !progress) return null;
  return <div className="progression-public" aria-label="Training experience">
    <span className="progression-public-level">Level {progress.level}</span><span>{number(progress.xp)} XP{progress.preview ? " · Preview" : ""}</span>
  </div>;
}

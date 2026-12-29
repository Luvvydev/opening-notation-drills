import React, { useEffect, useRef, useState } from "react";
import TrainingSessionDialog from "./TrainingSessionDialog";

const GUIDE = (process.env.PUBLIC_URL || "") + "/media/pattern-recognition-guide";
const SOURCE = GUIDE + ".mp4?v=6";

export default function TrainingGuidePreview({ children }) {
  const large = useRef(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return undefined;
    const media = large.current;
    if (media) {
      try { const pending = media.play(); if (pending) pending.catch(() => {}); } catch (_) {}
    }
    return () => { if (media) media.pause(); };
  }, [expanded]);
  return <div className="training-track-preview training-guide-preview">
    {children}
    <button type="button" className="training-guide-open" aria-label="Watch guide: Pattern Recognition (2 minutes 7 seconds)" onClick={() => setExpanded(true)}>
      <span className="training-guide-play-icon"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="m9 5 11 7-11 7Z" /></svg></span>
      <span className="training-guide-label" aria-hidden="true">Watch guide · 2:07</span>
    </button>
    {expanded && <TrainingSessionDialog title="Pattern Recognition guide" wide onClose={() => setExpanded(false)}>
      <video className="training-guide-large" ref={large} controls autoPlay playsInline preload="metadata" poster={GUIDE + "-poster.jpg"}
        aria-label="Pattern Recognition guide video">
        <source src={SOURCE} type="video/mp4" />
        <a href={SOURCE}>Download the guide</a>
      </video>
    </TrainingSessionDialog>}
  </div>;
}

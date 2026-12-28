import React from "react";
import "./PracticeCoach.css";

// Shared presentation only: callers keep their existing puzzle state,
// evaluation, scoring and progress logic.
export default function PracticeCoach({ theme, tone = "neutral", heading, children }) {
  const marker = { correct: "✓", wrong: "×", hint: "!", revealed: "★" }[tone];
  return <div className={`cd-practice-coach cd-practice-coach-${tone}`}>
    <img className="cd-practice-coach-avatar" src={`/coaches/${theme === "princess" ? "princess-coach" : "practice-coach"}.svg`} alt="" />
    <div className="cd-practice-coach-bubble">
      <div className="cd-practice-coach-heading">
        {marker && <span className="cd-practice-coach-marker" aria-hidden="true">{marker}</span>}
        <div>{heading}</div>
      </div>
      {children}
    </div>
  </div>;
}

export function PracticeStats({ values }) {
  return <div className="cd-practice-stats">
    {values.map(([label, value]) => <div key={label}><strong>{value}</strong><small>{label}</small></div>)}
  </div>;
}

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SIGNUP_DISCOVERY_SOURCES, SIGNUP_DISCOVERY_OTHER_LIMIT } from "../utils/signupDiscoveryOptions";
import "./SignupDiscoverySurvey.css";

export default function SignupDiscoverySurvey({ onAnswer, onComplete, onSkip }) {
  const [source, setSource] = useState("");
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panel = useRef(null);
  const heading = useRef(null);
  const pending = useRef(false);
  const finished = useRef(false);
  const mounted = useRef(true);

  const skip = () => {
    if (finished.current) return;
    finished.current = true;
    onSkip(pending.current);
  };
  const skipRef = useRef(skip);
  skipRef.current = skip;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement;
    const oldOverflow = document.body.style.overflow;
    const root = document.getElementById("root");
    const wasInert = root && root.hasAttribute("inert");
    document.body.style.overflow = "hidden";
    heading.current.focus();
    if (root) root.setAttribute("inert", "");

    function handleKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        skipRef.current();
      }
      if (event.key !== "Tab") return;
      const element = panel.current;
      const controls = Array.from(element.querySelectorAll("input:not(:disabled), button:not(:disabled)"));
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === heading.current || !element.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !element.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", handleKey, true);
    return () => {
      mounted.current = false;
      document.removeEventListener("keydown", handleKey, true);
      document.body.style.overflow = oldOverflow;
      if (root && !wasInert) root.removeAttribute("inert");
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  const submitAnswer = async (answerSource, answerOther = "") => {
    if (!answerSource || pending.current || finished.current) return;
    setSource(answerSource);
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await onAnswer({ source: answerSource, other: answerSource === "other" ? answerOther.trim() : "" });
      if (finished.current || !mounted.current) return;
      finished.current = true;
      onComplete();
    } catch (_) {
      if (mounted.current && !finished.current) {
        setError("We couldn't save your answer. Try again or skip.");
      }
    } finally {
      pending.current = false;
      if (mounted.current && !finished.current) setBusy(false);
    }
  };

  return createPortal(
    <div className="signup-discovery-overlay" onClick={event => { if (event.target === event.currentTarget) skip(); }}>
      <section className="signup-discovery-dialog" ref={panel} role="dialog" aria-modal="true" aria-labelledby="signup-discovery-title" aria-describedby="signup-discovery-description">
        <header className="signup-discovery-header">
          <h2 id="signup-discovery-title" ref={heading} tabIndex={-1}>Where did you hear about ChessDrills?</h2>
          <p id="signup-discovery-description">Optional. Help us understand how players find us.</p>
        </header>
        <form onSubmit={event => { event.preventDefault(); if (source === "other") submitAnswer("other", other); }}>
          <fieldset className="signup-discovery-options" disabled={busy} aria-label="Discovery source">
            {SIGNUP_DISCOVERY_SOURCES.map(option => (
              <button type="button" key={option.value}
                className={`signup-discovery-option${source === option.value ? " is-selected" : ""}`}
                aria-expanded={option.value === "other" ? source === "other" : undefined}
                onClick={() => {
                  if (option.value === "other") { setSource("other"); setError(""); }
                  else submitAnswer(option.value);
                }}>
                {option.label}
              </button>
            ))}
          </fieldset>
          {source === "other" && (
            <label className="signup-discovery-other">
              Where did you find us? (optional)
              <input type="text" value={other} onChange={event => setOther(event.target.value)}
                placeholder="No personal information" maxLength={SIGNUP_DISCOVERY_OTHER_LIMIT} disabled={busy} />
            </label>
          )}
          {error && <p className="signup-discovery-error" role="alert">{error}</p>}
          <div className="signup-discovery-actions">
            {source === "other" && <button type="submit" className="signup-discovery-continue" disabled={busy}>
              {busy ? "Saving..." : "Continue"}
            </button>}
            {busy && source !== "other" && <p className="signup-discovery-saving" role="status">Saving...</p>}
            <button type="button" className="signup-discovery-skip" onClick={skip}>
              {busy ? "Continue without waiting" : "Skip"}
            </button>
          </div>
        </form>
      </section>
    </div>,
    document.body
  );
}

import React, { useRef, useState } from "react";
import SignupDiscoverySurvey from "./SignupDiscoverySurvey";
import { SIGNUP_DISCOVERY_SOURCES } from "../utils/signupDiscoveryOptions";

// Local UI preview only: no account, Firestore writes or Analytics calls.
export default function SignupDiscoveryPreview() {
  const [result, setResult] = useState(null);
  const answer = useRef(null);

  return (
    <main className="signup-discovery-preview">
      <header className="signup-discovery-preview-nav">
        <strong>ChessDrills</strong><span>Home</span><span>Game Review</span><span>Training</span>
      </header>
      <section className="signup-discovery-preview-content">
      <h1>Welcome to ChessDrills</h1>
      <p>Signup survey preview. No account or response is saved.</p>
      <div className="signup-discovery-preview-cards" aria-hidden="true">
        <div>Game Review</div><div>Daily Training</div><div>Opening Library</div>
      </div>
      {result && <p role="status">{result === "skipped" ? "Survey skipped." :
        `Survey completed: ${SIGNUP_DISCOVERY_SOURCES.find(option => option.value === result.source)?.label}${result.other ? ` (${result.other})` : ""}`}</p>}
      <button type="button" onClick={() => { answer.current = null; setResult(null); }}>Reset preview</button>
      </section>
      {!result && <SignupDiscoverySurvey
        onAnswer={async response => { answer.current = response; }}
        onComplete={() => setResult(answer.current)}
        onSkip={() => setResult("skipped")}
      />}
    </main>
  );
}

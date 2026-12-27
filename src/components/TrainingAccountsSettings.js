import React, { useEffect, useRef, useState } from "react";
import { doc, setDoc } from "firebase/firestore";
import { auth, db, serverTimestamp } from "../firebase";
import { recordRecommendationActivity } from "../training/recommendations";
import { normalizeTrainingAccounts } from "../training/trainingAccounts";
import { lichessPilotEnabled, createPilotAuthorization, readPilotSession, restorePilotSession, consumeProfileUsername,
  revokePilotSession, clearPilotSession } from "../online/lichessPilot";

export default function TrainingAccountsSettings({ uid, accounts, suggestions = [], loading, openRequested }) {
  const saved = normalizeTrainingAccounts(accounts);
  const [chesscom, setChesscom] = useState(saved.chesscom);
  const [lichess, setLichess] = useState(saved.lichess);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const details = useRef(null);
  const pilot = lichessPilotEnabled();
  const [connection, setConnection] = useState(() => pilot ? readPilotSession(uid) : null);
  const [connecting, setConnecting] = useState(false);
  const [restoring, setRestoring] = useState(() => pilot && !readPilotSession(uid));
  const dirty = chesscom.trim() !== saved.chesscom || lichess.trim() !== saved.lichess;
  useEffect(() => setChesscom(saved.chesscom), [saved.chesscom]);
  useEffect(() => setLichess(saved.lichess), [saved.lichess]);
  useEffect(() => {
    if (!openRequested || !details.current) return;
    details.current.open = true;
    if (typeof details.current.scrollIntoView === "function") details.current.scrollIntoView({ block: "nearest" });
  }, [openRequested]);

  useEffect(() => {
    if (!pilot || loading) return;
    const current = readPilotSession(uid);
    setConnection(current);
    if (!current) {
      let active = true;
      setRestoring(true);
      restorePilotSession(uid, () => active && auth.currentUser?.uid === uid)
        .then(saved => { if (active) setConnection(saved); })
        .catch(err => { if (active) setError(err.message); })
        .finally(() => { if (active) setRestoring(false); });
      return () => { active = false; };
    }
    setRestoring(false);
    try {
      const verified = consumeProfileUsername(uid);
      if (verified) setLichess(verified);
    } catch (_) {}
  }, [pilot, uid, loading, saved.lichess]);

  const connect = async () => {
    if (!uid || loading || connecting || restoring || busy) return;
    setConnecting(true);
    setError("");
    try {
      const savedConnection = await restorePilotSession(uid, () => auth.currentUser?.uid === uid);
      if (savedConnection) { setConnection(savedConnection); setConnecting(false); return; }
      const url = await createPilotAuthorization(uid, lichess.trim(), true);
      if (auth.currentUser?.uid === uid) window.location.assign(url);
    } catch (err) { setError(err.message); setConnecting(false); }
  };

  const disconnect = async () => {
    if (!connection || connecting || busy) return;
    setConnecting(true);
    setError("");
    try {
      await revokePilotSession(uid, connection.token);
      setConnection(null);
    } catch (err) {
      if (err.status === 401) { clearPilotSession(uid); setConnection(null); }
      else setError(err.message);
    } finally { setConnecting(false); }
  };

  const save = async event => {
    event.preventDefault();
    if (!uid || loading || busy || !dirty) return;
    const trainingAccounts = normalizeTrainingAccounts({ chesscom, lichess });
    if (Object.values(trainingAccounts).some(name => name && !/^[a-z0-9_-]{2,40}$/i.test(name))) {
      setError("Enter a valid chess username, or leave it blank.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await setDoc(doc(db, "users", uid), { trainingAccounts, updatedAt: serverTimestamp() }, { merge: true });
      if (Object.values(trainingAccounts).some(Boolean)) recordRecommendationActivity(uid, "accounts");
      setChesscom(trainingAccounts.chesscom);
      setLichess(trainingAccounts.lichess);
      if (details.current) details.current.open = false;
    } catch (_) {
      setError("Could not save your chess accounts. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return <details id="chess-accounts" className="profile-chess-accounts" ref={details}>
    <summary><span>My chess accounts</span><span className="profile-chess-account-summary">{[saved.chesscom, saved.lichess].filter(Boolean).join(" · ") || "Set up"}</span></summary>
    <form onSubmit={save} className="profile-chess-accounts-form">
      <p>Only these accounts contribute automatically to your training.</p>
      <div className="profile-chess-account-fields">
        <div>
          <div className="profile-chess-account-label"><label htmlFor="training-chesscom">Chess.com</label>{chesscom && <button type="button" aria-label="Remove Chess.com account" disabled={loading || busy} onClick={() => setChesscom("")}>Remove</button>}</div>
          <input id="training-chesscom" aria-label="My Chess.com username" list="training-chesscom-names" value={chesscom} onChange={e => setChesscom(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={40} placeholder="Username" disabled={loading || busy} />
        </div>
        <div>
          <div className="profile-chess-account-label"><label htmlFor="training-lichess">Lichess</label>{lichess && <button type="button" aria-label="Remove Lichess account" disabled={loading || busy} onClick={() => setLichess("")}>Remove</button>}</div>
          <input id="training-lichess" aria-label="My Lichess username" list="training-lichess-names" value={lichess} onChange={e => setLichess(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={40} placeholder="Username" disabled={loading || busy} />
          {pilot && <div className="profile-lichess-connection">
            {connection ? <>
              <small>Connected as <strong>{connection.account.username}</strong></small>
              {lichess.toLowerCase() !== connection.account.username.toLowerCase() &&
                <button type="button" disabled={loading || busy || connecting} onClick={() => setLichess(connection.account.username)}>Use connected username</button>}
              <button type="button" disabled={loading || busy || connecting} onClick={disconnect}>Disconnect</button>
            </> : <button type="button" disabled={loading || busy || connecting || restoring} onClick={connect}>{connecting || restoring ? "Connecting…" : "Connect Lichess"}</button>}
          </div>}
        </div>
      </div>
      {[["chesscom", "training-chesscom-names"], ["lichess", "training-lichess-names"]].map(([source, id]) =>
        <datalist key={id} id={id}>{suggestions.filter(account => account.source === source).map(account =>
          <option key={account.key} value={account.username} />)}</datalist>
      )}
      <div className="profile-chess-account-actions">
        <button type="submit" disabled={loading || busy || !dirty}>{busy ? "Saving…" : "Save"}</button>
        {error && <small role="alert">{error}</small>}
      </div>
    </form>
  </details>;
}

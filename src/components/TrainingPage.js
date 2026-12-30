import { reportTrainingActivity } from "../utils/trainingActivity";
import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import Chessboard from "chessboardjsx";
import * as ChessModule from "chess.js";
import { useAuth } from "../auth/AuthProvider";
import { hasTrainingAccounts } from "../training/trainingAccounts";
import { recordRecommendationActivity } from "../training/recommendations";
import { dailyWeaknessPriorities, loadDueTraining, hasDueTraining, TRAINING_POSITIONS_ADDED, trainingRequest } from "../training/workspace";
import { trackEvent } from "../utils/trackEvent";
import { LiveEvaluationBar } from "./EvaluationBar";
import { HintPieceMotion, HintMoveArrow, useTrainingPieceMotion } from "./HintMotion";
import WorkspaceIcon from "./WorkspaceIcon";
import DailyObjectives from "./DailyObjectives";
import TrainingPatternPreview from "./TrainingPatternPreview";
import TrainingGuidePreview from "./TrainingGuidePreview";
import useBoardPreviewSettings from "../theme/useBoardPreviewSettings";
import { recordDailyObjective, recordDailyMistakePosition } from "../training/dailyObjectives";
import { trainingDate } from "../training/trainingClock";
import { submitPracticeProgression } from "../training/progressionClient";
import { recommendedVisionMode } from "../training/boardVision";
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES } from "../theme/boardThemes";
import { loadSettings } from "./openingTrainer/otStorage";
import PracticeCoach from "./PracticeCoach";
import { describePracticeMove } from "../review/reviewCoach";
import "./TrainingPage.css";

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const PatternTraining = lazy(() => import("./PatternTraining"));
const BoardVision = lazy(() => import("./BoardVision"));
const VisionPreview = lazy(() => import("./BoardVision").then(module => ({ default: module.VisionPreview })));
const PATTERN_INTRO = "A single game might give you one opportunity to spot a knight fork. Ten minutes of Pattern Recognition training can give you a dozen.";
const TRAINING_MEMBERSHIP_LINK = { pathname: "/about", state: { from: "/training" } };

function MoveArrow({ move, orientation, id, correct }) {
  const center = (square) => {
    const file = square.charCodeAt(0) - 97;
    const rank = Number(square[1]) - 1;
    return orientation === "black" ? [7.5 - file, rank + .5] : [file + .5, 7.5 - rank];
  };
  const [x1, y1] = center(move.slice(0, 2));
  const [x2, y2] = center(move.slice(2, 4));
  const knight = Math.abs(x2 - x1) * Math.abs(y2 - y1) === 2;
  const path = knight
    ? (Math.abs(x2 - x1) > Math.abs(y2 - y1) ? `M${x1},${y1} H${x2} V${y2}` : `M${x1},${y1} V${y2} H${x2}`)
    : `M${x1},${y1} L${x2},${y2}`;
  return <svg className="training-move-arrow" viewBox="0 0 8 8" aria-label={correct ? "Solution move " + move : "Your move " + move} role="img">
    <defs><marker id={id} markerWidth=".65" markerHeight=".65" refX=".48" refY=".325" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L.65,.325 L0,.65 Z" /></marker></defs>
    <path d={path} fill="none" strokeWidth=".16" strokeLinecap="round" strokeLinejoin="round" markerEnd={`url(#${id})`} />
  </svg>;
}

function SavedPosition({ item, uid, dailyTraining, onSaved, settings, playSound, index, total, completed, onNext, onPrevious, autoNext, toggleAutoNext, savedResult, objectiveEarned, recommendationEarned, onRecommendationEarned, shortRecommendation, canTryAnother }) {
  const [fen, setFen] = useState(item.fen);
  const [selected, setSelected] = useState(null);
  const [hintShown, setHintShown] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(null);
  const [recorded, setRecorded] = useState(() => savedResult ? (savedResult.counted ? "saved" : "duplicate") : null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [answerShown, setAnswerShown] = useState(false);
  const [lastMove, setLastMove] = useState(null);
  const [wrongMove, setWrongMove] = useState(null);
  const [solutionSan, setSolutionSan] = useState("");
  const mounted = useRef(false);
  const locked = useRef(false);
  const usedHint = useRef(false);
  const saving = useRef(false);
  const prompt = useRef(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const game = useMemo(() => {
    try { const board = new Chess(); return board.load(item.fen) ? board : null; } catch (_) { return null; }
  }, [item.fen]);
  const frame = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      if (frame.current) setWidth(frame.current.clientWidth || 240);
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (observer && frame.current) observer.observe(frame.current);
    window.addEventListener("resize", measure);
    return () => { if (observer) observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  async function save(nextAttempt) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setSaveFailed(false);
    try {
      const result = await trainingRequest({ action: "attempt", itemId: item.id, ...nextAttempt });
      // Credit the saved review before checking the component is still mounted.
      recordDailyMistakePosition(uid, item.id, dailyTraining?.[trainingDate(uid)]);
      reportTrainingActivity("saved_mistakes", uid);
      // Persist qualifying completion even if the player left while saving.
      const earned = !result.duplicate && nextAttempt.correct && !nextAttempt.assisted && recordDailyObjective(uid, "tactics");
      const recommended = !result.duplicate && recordRecommendationActivity(uid, "mistakes", { qualified: nextAttempt.correct && !nextAttempt.assisted });
      if (!result.duplicate && nextAttempt.correct && !nextAttempt.assisted && nextAttempt.move) {
        void submitPracticeProgression(uid, { category: "saved_mistake", id: item.id,
          moves: [nextAttempt.move], attemptId: nextAttempt.attemptId, recommendation: recommended ? "mistakes" : null });
      }
      if (recommended && mounted.current) onRecommendationEarned();
      if (!mounted.current) return;
      setRecorded(result.duplicate ? "duplicate" : "saved");
      if (result.duplicate) {
        onSaved(item.id, nextAttempt.correct, false);
        return;
      }
      trackEvent("saved_puzzle_attempt", { correct: nextAttempt.correct }, null, { persist: false });
      onSaved(item.id, nextAttempt.correct, true, earned);
    } catch (_) { if (mounted.current) setSaveFailed(true); }
    finally { saving.current = false; if (mounted.current) setBusy(false); }
  }
  function move(from, to) {
    if (locked.current || !game || !from || !to || from === to) return;
    const board = new Chess(item.fen);
    const promotion = item.bestMove.length === 5 && from === item.bestMove.slice(0, 2) && to === item.bestMove.slice(2, 4) ? item.bestMove[4] : "q";
    const result = board.move({ from, to, promotion });
    if (!result) { setMessage("Illegal move"); playSound("illegal"); return; }
    const uci = result.from + result.to + (result.promotion || "");
    const isCorrect = uci === item.bestMove;
    locked.current = true;
    setLastMove(uci);
    setWrongMove(isCorrect ? null : uci);
    setHintShown(false);
    playSound(isCorrect ? (result.captured ? "capture" : "move") : "illegal");
    setMessage(isCorrect ? "Correct" : "Incorrect");
    setSelected(null); setResolved(true); setFen(board.fen());
    if (!attempt && !recorded) {
      const nextAttempt = { correct: isCorrect, assisted: usedHint.current, move: uci,
        attemptId: "attempt_" + Date.now() + "_" + Math.random().toString(36).slice(2, 10) };
      setAttempt(nextAttempt); save(nextAttempt);
    }
  }
  function showSolution() {
    const board = new Chess(item.fen);
    const result = board.move({ from: item.bestMove.slice(0, 2), to: item.bestMove.slice(2, 4), promotion: item.bestMove[4] || "q" });
    if (!result) return false;
    setFen(board.fen()); setLastMove(item.bestMove); setAnswerShown(true); setSelected(null);
    setSolutionSan(result.san);
    setHintShown(false);
    playSound(result.captured ? "capture" : "move");
    return true;
  }
  function reveal() {
    if (!game || locked.current) return;
    if (!showSolution()) return;
    setMessage("");
    locked.current = true;
    setResolved(true);
    if (!attempt && !recorded) {
      const nextAttempt = { correct: false, attemptId: "reveal_" + Date.now() + "_" + Math.random().toString(36).slice(2, 10) };
      setAttempt(nextAttempt); save(nextAttempt);
    }
  }
  function retryPosition(withHint = false) {
    // Keep the first attempt for scoring, scheduling and save retries.
    locked.current = false;
    setFen(item.fen);
    setSelected(null);
    setResolved(false);
    setMessage("");
    setAnswerShown(false);
    setLastMove(null);
    setWrongMove(null);
    setSolutionSan("");
    setHintShown(withHint);
    if (prompt.current) prompt.current.focus();
  }
  const orientation = game && game.turn() === "b" ? "black" : "white";
  const motionMove = useMemo(() => lastMove ? { from: lastMove.slice(0, 2), to: lastMove.slice(2, 4) } : null, [lastMove]);
  useTrainingPieceMotion(frame, motionMove, fen, orientation);
  function toggleHint() {
    if (!resolved || (wrongMove && !answerShown)) {
      if (resolved) retryPosition(true);
      else {
        if (!hintShown) usedHint.current = true;
        setHintShown((shown) => !shown);
      }
    }
  }
  const nextRef = useRef(onNext);
  nextRef.current = onNext;
  useEffect(() => {
    if ((shortRecommendation && (recommendationEarned || !canTryAnother)) || !autoNext || !resolved || !recorded || wrongMove || answerShown || !lastMove || busy) return undefined;
    const timeout = window.setTimeout(() => nextRef.current(), 850);
    return () => window.clearTimeout(timeout);
  }, [shortRecommendation, recommendationEarned, canTryAnother, autoNext, resolved, recorded, wrongMove, answerShown, lastMove, busy]);
  useEffect(() => {
    const handler = (event) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName)) return;
      if (event.code === "Space" || event.key === " ") { if (event.target?.closest?.("button, summary, a")) return; event.preventDefault(); toggleHint(); }
      else if (event.key === "ArrowRight") { event.preventDefault(); if (!shortRecommendation && !busy && (!attempt || recorded)) onNext(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); if (!shortRecommendation && !busy && (!attempt || recorded) && onPrevious) onPrevious(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });
  if (!game) return <section className="training-start">
    <h1>Personalized training</h1>
    <p role="alert">This position could not be loaded.</p>
    {shortRecommendation ? (canTryAnother && <button onClick={onNext}>Try another puzzle</button>) : <button onClick={onNext}>{index + 1 === total ? "Finish session" : "Next puzzle"}</button>}
  </section>;
  const correct = answerShown || (lastMove && !wrongMove);
  const hintSquare = hintShown ? item.bestMove.slice(0, 2) : null;
  const pieceTheme = Object.prototype.hasOwnProperty.call(PIECE_THEMES, settings.pieceTheme) ? PIECE_THEMES[settings.pieceTheme] : undefined;
  const squareStyles = selected ? { [selected]: { backgroundColor: "rgba(244,197,66,.55)" } } : lastMove ? {
    [lastMove.slice(0, 2)]: { backgroundColor: correct ? "rgba(86,196,130,.3)" : "rgba(224,106,106,.3)" },
    [lastMove.slice(2, 4)]: { backgroundColor: correct ? "rgba(86,196,130,.5)" : "rgba(224,106,106,.5)" }
  } : {};
  if (hintSquare) {
    squareStyles[hintSquare] = { ...squareStyles[hintSquare], boxShadow: "inset 0 0 0 4px #f4c542" };
  }
  if (selected && !resolved) {
    game.moves({ square: selected, verbose: true }).forEach(({ to }) => {
      squareStyles[to] = {
        boxShadow: "inset 0 0 0 3px rgba(255, 208, 96, 0.70)",
        backgroundColor: "rgba(255, 208, 96, 0.18)"
      };
    });
  }
  const label = index + 1 === total ? "Finish session" : "Next puzzle";
  const coachTone = answerShown ? "revealed" : resolved && wrongMove ? "wrong" : resolved && correct ? "correct" : hintSquare ? "hint" : "neutral";
  const lesson = resolved && correct && lastMove ? describePracticeMove(item.fen, lastMove) : "";
  return <article className="training-position training-position-saved">
    <div className="training-board-stage">
      <LiveEvaluationBar fen={fen} orientation={orientation} />
      <div ref={frame} className="training-board-frame">{width > 0 && <div className="training-board hint-motion-board piece-motion-board" data-hint-piece={(hintSquare && !selected && !resolved) ? hintSquare : undefined} style={{ width }}><HintPieceMotion square={hintSquare} enabled={Boolean(hintSquare && !selected && !resolved)} /><Chessboard width={width} position={fen} orientation={orientation}
        {...(BOARD_THEMES[settings.boardTheme] || BOARD_THEMES[DEFAULT_THEME])} pieceTheme={pieceTheme || undefined}
        transitionDuration={0} arePiecesDraggable={!resolved} onDrop={({ sourceSquare, targetSquare }) => move(sourceSquare, targetSquare)}
        onSquareClick={(square) => {
          if (resolved) return;
          if (square === selected) { setSelected(null); return; }
          const piece = game.get(square);
          if (piece && piece.color === game.turn()) setSelected(square);
          else if (selected) move(selected, square);
        }} onSquareRightClick={() => setSelected(null)} squareStyles={squareStyles} />
        {hintSquare && <HintMoveArrow move={item.bestMove} orientation={orientation} id="mistakes-hint" />}
        {wrongMove && <MoveArrow move={wrongMove} orientation={orientation} id={"training-wrong-" + item.id} />}
        {lastMove && correct && <MoveArrow move={lastMove} orientation={orientation} correct id={"training-answer-" + item.id} />}
      </div>}</div>
    </div>
    <div className="training-panel">
      <div className="training-prompt">
        <h1>Personalized training</h1>
        <PracticeCoach theme={settings.coachTheme} tone={coachTone} heading={<h2 ref={prompt} tabIndex={-1}>{game.turn() === "w" ? "White" : "Black"} to move</h2>}>
          <div className="cd-practice-coach-status" role="status">
            {solutionSan && <strong>Best move {solutionSan}</strong>}
            {message && !answerShown && <strong>{message}</strong>}
            {hintSquare && <span>Try the piece on {hintSquare}.</span>}
            {lesson && <span>{lesson}</span>}
            {recorded === "duplicate" && <small>Already recorded</small>}
            {busy && <small>Saving…</small>}
            {!message && !hintSquare && !solutionSan && !busy && recorded !== "duplicate" && <span>Find the best move.</span>}
          </div>
        </PracticeCoach>
        {shortRecommendation ? <div className="training-puzzle-count">First try, no hints</div> : <>
          <div className="training-puzzle-count">Puzzle {index + 1} of {total}</div>
          <div className="training-session-progress" role="progressbar" aria-label="Session progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={completed}>
            <span style={{ width: (completed / total * 100) + "%" }} />
          </div>
        </>}
      </div>
      <div className="training-controls">
        {(recommendationEarned || objectiveEarned) && <Link className="training-text-link" to="/training">✓ {recommendationEarned ? "Recommendation complete" : "Daily progress recorded"} · Back to Training</Link>}
        {shortRecommendation && !recommendationEarned && (usedHint.current || (attempt && (!attempt.correct || attempt.assisted)) || recorded === "duplicate") &&
          <small role="status">{usedHint.current || attempt?.assisted ? "Hint used" : recorded === "duplicate" ? "Attempt already recorded" : "First attempt incorrect"} · Practice only</small>}
        {saveFailed && <p role="alert">Attempt could not be saved.</p>}
        <div className="training-move-actions">
          {(!resolved || (wrongMove && !answerShown)) && <button aria-pressed={hintShown}
            onClick={toggleHint}>Hint</button>}
          {!resolved && <button className="training-action-secondary" onClick={reveal}>Show answer</button>}
          {attempt && !recorded && !busy && <button onClick={() => save(attempt)}>Retry saving attempt</button>}
          {resolved && wrongMove && !answerShown && <button className="training-action-secondary" onClick={showSolution}>Show solution</button>}
          {resolved && (wrongMove || answerShown) && <button className="training-action-secondary" onClick={() => retryPosition()}>Try again</button>}
          {recorded && shortRecommendation && !recommendationEarned && canTryAnother && <button className="training-action-secondary" onClick={onNext}>Try another puzzle</button>}
        </div>
        {!shortRecommendation && <div className="training-control-footer">
          <details className="training-options">
            <summary>Options</summary>
            <div className="training-option-actions">
              <button type="button" className="training-action-secondary" aria-pressed={autoNext} onClick={toggleAutoNext}>Auto next: {autoNext ? "On" : "Off"}</button>
            </div>
          </details>
          <div className="training-navigation training-navigation-saved">
            <button type="button" className="training-action-secondary" onClick={onPrevious} disabled={!onPrevious || busy || Boolean(attempt && !recorded)} aria-label="Previous puzzle">‹</button>
            <button type="button" className="training-action-secondary" onClick={onNext} disabled={busy || Boolean(attempt && !recorded)} aria-label="Next puzzle">›</button>
          </div>
          {recorded && <button className="training-next training-next-wide" onClick={onNext}>{label}<WorkspaceIcon name="arrow" /></button>}
        </div>}
      </div>
    </div>
  </article>;
}

function DailyPractice({ uid, dailyTraining, trainingAccounts, shortRecommendation = false }) {
  const [queue, setQueue] = useState(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [index, setIndex] = useState(0);
  const [autoNext, setAutoNext] = useState(true);
  const [results, setResults] = useState({});
  const [objectiveEarned, setObjectiveEarned] = useState(false);
  const [recommendationEarned, setRecommendationEarned] = useState(false);
  const [settings, setSettings] = useState(() => loadSettings(DEFAULT_THEME));
  const sounds = useRef({});
  const trainingAccountsRef = useRef(trainingAccounts);
  trainingAccountsRef.current = trainingAccounts;

  useEffect(() => {
    let cancelled = false;
    setError(false);
    loadDueTraining(uid, Date.now(), dailyWeaknessPriorities(null, uid, trainingAccountsRef.current)).then((items) => { if (!cancelled) setQueue(items); })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [uid, reload, shortRecommendation]);

  useEffect(() => {
    // Do not replace an active session; new priorities apply to the next session.
    if (queue && queue.length) return undefined;
    const refresh = () => setReload(value => value + 1);
    window.addEventListener("weakness:cloud-updated", refresh);
    return () => window.removeEventListener("weakness:cloud-updated", refresh);
  }, [queue]);

  const waitingForPositions = !queue || !queue.length;
  useEffect(() => {
    if (!waitingForPositions) return undefined;
    const refresh = (event) => {
      if (event.detail === uid) setReload((value) => value + 1);
    };
    window.addEventListener(TRAINING_POSITIONS_ADDED, refresh);
    return () => window.removeEventListener(TRAINING_POSITIONS_ADDED, refresh);
  }, [uid, waitingForPositions]);

  useEffect(() => {
    const sync = () => setSettings(loadSettings(DEFAULT_THEME));
    window.addEventListener("focus", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const hasPuzzle = !!(queue && queue[index]);
  useEffect(() => {
    if (!hasPuzzle || !settings.playSounds) return undefined;
    const sources = { move: "/sounds/move-self.mp3", capture: "/sounds/capture.mp3", illegal: "/sounds/illegal.mp3" };
    Object.entries(sources).forEach(([key, src]) => {
      const audio = new Audio(src); audio.volume = .35; audio.preload = "auto"; sounds.current[key] = audio;
    });
    return () => {
      Object.values(sounds.current).forEach((audio) => { audio.pause(); });
      sounds.current = {};
    };
  }, [hasPuzzle, settings.playSounds]);

  function playSound(key) {
    const audio = sounds.current[key];
    if (!settings.playSounds || !audio) return;
    try { audio.currentTime = 0; const pending = audio.play(); if (pending) pending.catch(() => {}); } catch (_) {}
  }

  const completed = Object.keys(results).length;
  const firstTry = Object.values(results).filter((result) => result.correct).length;
  const sessionComplete = !!(queue && queue.length && index >= queue.length);
  const cleanSession = !!(queue && queue.length && queue.every((item) => results[item.id] && results[item.id].correct && results[item.id].counted));
  const [celebrating, setCelebrating] = useState(false);
  useEffect(() => {
    if (!cleanSession || !settings.showConfetti || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) { setCelebrating(false); return undefined; }
    setCelebrating(true);
    const timer = window.setTimeout(() => setCelebrating(false), 1600);
    return () => { window.clearTimeout(timer); };
  }, [cleanSession, settings.showConfetti]);

  const nextFocus = useRef(null);
  useEffect(() => {
    if (index > 0 && nextFocus.current) nextFocus.current.focus();
  }, [index]);

  if (error) return <div className="training-start">
    <h1>Personalized training</h1>
    <p role="alert">Could not load puzzles.</p>
    <button onClick={() => setReload((value) => value + 1)}>Retry</button>
  </div>;
  if (!queue) return <TrainingPlaceholder />;
  return <>
    {celebrating && <div className="training-celebration" aria-hidden="true">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ left: (10 + (i * 17 % 80)) + "%", animationDelay: (i % 5 * .04) + "s", backgroundColor: ["#f4c542", "#56c482", "#e5e9ef"][i % 3] }} />)}</div>}
    {hasPuzzle ? <div ref={nextFocus} className="training-puzzle" tabIndex={-1} aria-label={"Puzzle " + (index + 1)}>
      <SavedPosition key={queue[index].id} item={queue[index]} uid={uid} dailyTraining={dailyTraining} index={index} total={queue.length}
        settings={settings} playSound={playSound} completed={completed}
        onNext={() => { if (!shortRecommendation || (!recommendationEarned && index + 1 < queue.length)) setIndex(index + 1); }}
        onPrevious={index > 0 ? () => setIndex(index - 1) : null}
        savedResult={results[queue[index].id]} objectiveEarned={objectiveEarned} recommendationEarned={recommendationEarned} onRecommendationEarned={() => setRecommendationEarned(true)} shortRecommendation={shortRecommendation} canTryAnother={index + 1 < queue.length} autoNext={autoNext} toggleAutoNext={() => setAutoNext((value) => !value)}
        onSaved={(id, correct, counted, earned) => {
           setResults((value) => ({ ...value, [id]: { correct, counted } }));
           if (earned) setObjectiveEarned(true);
         }} />
    </div> : sessionComplete ? <section className="training-start training-finish">
      <div className="training-finish-icon" aria-hidden="true">{(shortRecommendation ? recommendationEarned : completed === queue.length) ? "✓" : "→"}</div>
      <h2 ref={nextFocus} tabIndex={-1}>{shortRecommendation ? (recommendationEarned ? "Recommendation complete" : "Recommendation not completed") : completed === queue.length ? "Session complete" : "End of puzzle queue"}</h2>
      <div className="training-finish-score" aria-hidden="true">{firstTry}<span> / {queue.length}</span></div>
      <p>{shortRecommendation && !recommendationEarned ? "Solve a saved mistake on the first try without hints to complete this recommendation." : firstTry + " of " + queue.length + " correct on the first try"}</p>
      {!shortRecommendation && objectiveEarned && <p className="daily-objective-earned">✓ Daily progress recorded</p>}
      <div className="training-finish-results" aria-label="Puzzle results">
        {queue.map((item, i) => <span key={item.id} className={results[item.id] ? (results[item.id].correct ? "is-correct" : "is-retry") : "is-skipped"} aria-label={`Puzzle ${i + 1}: ${results[item.id] ? (results[item.id].correct ? "Correct" : "Needs practice") : "Skipped"}`}>{results[item.id] ? (results[item.id].correct ? "✓" : "↻") : "·"}</span>)}
      </div>
      <div className="training-finish-actions">
        <Link className="training-action" to="/training">Done <WorkspaceIcon name="arrow" /></Link>
        <button className="training-action-secondary" onClick={() => setIndex(Math.max(0, queue.length - 1))}>Previous puzzle</button>
      </div>
      <Link className="training-text-link" to="/profile">View my progress</Link>
    </section> : <section className="training-start">
      <h1>Personalized training</h1>
      <h2 ref={nextFocus} tabIndex={-1}>No puzzles due</h2>
      {hasTrainingAccounts(trainingAccounts) ? <>
        <p>Review one of your games to add mistakes automatically.</p>
        <Link className="training-action" to="/my-games">Review a game <WorkspaceIcon name="arrow" /></Link>
      </> : <>
        <p>Set your chess accounts to collect mistakes from your own games automatically.</p>
        <Link className="training-action" to="/profile#chess-accounts">Set my chess accounts <WorkspaceIcon name="arrow" /></Link>
        <Link className="training-text-link" to="/my-games">Review a game</Link>
      </>}
    </section>}
  </>;
}

function TrainingPlaceholder({ title = "Personalized training" }) {
  return <div className="training-position training-loading">
    <div className="training-board-stage" aria-hidden="true"><span className="training-board-frame" /></div>
    <div className="training-panel">
      <div className="training-prompt">
        <h1>{title}</h1>
        <p role="status">Loading puzzles…</p>
      </div>
    </div>
  </div>;
}

// Preserve the example position and move arrows while using the selected board appearance.
function MistakesPreview({ accessible, settings }) {
  const frame = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      if (frame.current) setWidth(Math.floor(frame.current.clientWidth / 8) * 8 || 96);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer && frame.current) observer.observe(frame.current);
    window.addEventListener("resize", measure);
    return () => { if (observer) observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  return <div className="mistakes-hub-board" ref={frame} role={accessible ? "img" : undefined}
    aria-label={accessible ? "Example Game Review position with the missed move marked." : undefined}>
    {width > 0 && <div className="mistakes-hub-board-inner" style={{ width }} aria-hidden="true">
      <Chessboard id="mistakes-hub-preview" width={width}
        position="r3k2r/ppq2Nbp/n1p1pnp1/3p4/3P1B2/2P1P2P/PP3PP1/RN1QKB1R w KQkq - 0 1"
        orientation="white" {...BOARD_THEMES[settings.boardTheme]} pieceTheme={PIECE_THEMES[settings.pieceTheme] || undefined} transitionDuration={0} arePiecesDraggable={false} />
      <MoveArrow move="e5f7" orientation="white" id="mistakes-preview-correct" correct />
      <MoveArrow move="a2a3" orientation="white" id="mistakes-preview-missed" correct={false} />
    </div>}
  </div>;
}

function TrainingHub({ preview = false, signedIn = false, uid, trainingAccounts }) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh(value => value + 1);
    window.addEventListener("weakness:cloud-updated", update);
    return () => window.removeEventListener("weakness:cloud-updated", update);
  }, []);
  const recommendationFocus = uid ? dailyWeaknessPriorities(null, uid, trainingAccounts)[0] : null;
  const focus = !preview ? recommendationFocus : null;
  const needsAccounts = !preview && Boolean(uid) && !hasTrainingAccounts(trainingAccounts);
  const visionSettings = useBoardPreviewSettings();
  return <>
    <h1 className="training-hub-title">Training</h1>
    {signedIn || uid ? <DailyObjectives weakness={recommendationFocus} checkDue={hasDueTraining} boardSettings={visionSettings} /> : <section className="daily-objectives" aria-labelledby="guest-objectives-title">
      <div className="daily-objectives-header">
        <div>
          <h2 id="guest-objectives-title">Daily objectives</h2>
          <p className="daily-objectives-description">Create a free account to track your daily Board Vision and opening practice.</p>
        </div>
        <div className="daily-objectives-guest-actions">
          <Link className="daily-objectives-continue" to="/signup?from=%2Ftraining">Create free account <WorkspaceIcon name="arrow" /></Link>
          <Link className="training-text-link" to={{ pathname: "/login", state: { from: "/training" } }}>Sign in</Link>
        </div>
      </div>
    </section>}
    <div className="training-hub-groups">
      <section className="training-hub-group" aria-labelledby="free-practice-title">
        <div className="training-group-heading">
          <h2 id="free-practice-title">Free practice</h2>
          <Link className="training-opening-link" to="/openings/library"><WorkspaceIcon name="openings" /> Opening library <WorkspaceIcon name="arrow" /></Link>
        </div>
        <div className="training-track-grid">
          <section className="training-track training-track-vision">
            <div className="training-track-copy">
              <div className="training-track-title">
                <span className="training-panel-icon"><WorkspaceIcon name="vision" /></span>
                <h3>Board Vision</h3>
              </div>
              <p>Spot hanging pieces, undefended pieces and direct threats.</p>
              <Link className="training-action" to="/training?mode=vision&start=1">Start Board Vision <WorkspaceIcon name="arrow" /></Link>
            </div>
            <div className="training-track-preview vision-hub-preview" aria-hidden="true">
              <Suspense fallback={null}><VisionPreview mode="threats" settings={visionSettings} id="vision-hub-preview" /></Suspense>
            </div>
          </section>
        </div>
      </section>
      <section className="training-hub-group" aria-labelledby="premium-practice-title">
        <div className="training-group-heading">
          <h2 id="premium-practice-title">Premium training</h2>
          <span>{preview ? "Requires Premium" : "Included with your membership"}</span>
        </div>
        <div className="training-track-grid training-track-grid-premium">
          <section className="training-track training-track-patterns">
            <div className="training-track-copy">
              <div className="training-track-title">
                <span className="training-panel-icon"><WorkspaceIcon name="patterns" /></span>
                <h3>Pattern Recognition</h3>
              </div>
              <p>Recognize common tactical patterns faster through short, focused puzzle sessions.</p>
              {preview ? <div className="training-preview-actions">
                <Link className="training-action" to={TRAINING_MEMBERSHIP_LINK}>{signedIn ? "Unlock Premium training" : "See Premium plans"} <WorkspaceIcon name="arrow" /></Link>
                <Link className="training-text-link" to="/training?mode=patterns">Watch the guide <WorkspaceIcon name="arrow" /></Link>
              </div> : <Link className="training-action" to="/training?mode=patterns&start=1">Start Pattern Recognition <WorkspaceIcon name="arrow" /></Link>}
            </div>
            <TrainingGuidePreview>
              <TrainingPatternPreview id="pattern-hub-preview" settings={visionSettings} />
            </TrainingGuidePreview>
          </section>
          <section className="training-track training-track-mistakes">
            <div className="training-track-copy">
              <div className="training-track-title">
                <span className="training-panel-icon"><WorkspaceIcon name="personalized" /></span>
                <h3>Personalized Training</h3>
              </div>
              <p>{needsAccounts ? "Set your chess accounts to train your own mistakes automatically." : "Practice your recurring weaknesses with exercises from your games, scheduled for review."}</p>
              {focus && <p><strong>Training focus:</strong> {focus.title}</p>}
              {preview ? <div className="training-preview-actions">
                <Link className="training-action training-action-secondary" to={TRAINING_MEMBERSHIP_LINK}>Unlock personalized training <WorkspaceIcon name="arrow" /></Link>
                <Link className="training-text-link" to="/my-games">Review a game free <WorkspaceIcon name="arrow" /></Link>
              </div> :
                needsAccounts ? <div className="training-preview-actions">
                  <Link className="training-action" to="/profile#chess-accounts">Set chess accounts <WorkspaceIcon name="arrow" /></Link>
                  <Link className="training-text-link" to="/training?mode=mistakes">Practice saved mistakes</Link>
                </div> : <Link className="training-action" to="/training?mode=mistakes">Start Personalized Training <WorkspaceIcon name="arrow" /></Link>}
            </div>
            <div className="training-track-preview" aria-hidden={preview ? undefined : true}>
              <MistakesPreview accessible={preview} settings={visionSettings} />
            </div>
          </section>
        </div>
      </section>
    </div>
    <details className="training-track-explainer">
      <summary>How to improve with daily training</summary>
      <div>
        <p>{PATTERN_INTRO}</p>
        <p><strong>Practice below your usual puzzle rating.</strong></p>
        <p>A difficult puzzle can take five minutes to solve. Easier puzzles let you practice the same tactical ideas across different positions.</p>
        <p>Imagine practicing knight forks every day for a week. In your next game, your opponent places their king and queen within reach of a knight fork. Instead of playing a routine developing move, you recognize the opportunity and win their queen.</p>
        <p>The same applies defensively. You recognize when your own pieces are vulnerable to a fork and prevent it before it happens.</p>
        <p>Harder puzzles develop calculation skills. Easier puzzles build the recognition skills that help you find those opportunities in real games.</p>
        <p><strong>Every tactic you learn to recognize faster is another opportunity to win material, prevent a blunder or save time on the clock.</strong></p>
        <p><em>Pattern Recognition training is included with Premium.</em></p>
      </div>
    </details>
  </>;
}

export default function TrainingPage() {
  const { user, userDoc, membershipActive, authLoading, userDocLoading } = useAuth();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const mode = params.get("mode");
  const recommendation = params.get("recommend");
  const directStart = params.get("start") === "1" && !recommendation;
  const dailyVision = Boolean(user?.uid && params.get("daily") === "1");
  const waiting = authLoading || (user && userDocLoading);
  const canPractice = Boolean(user && membershipActive);
  const dailyPatterns = dailyVision && canPractice;
  if (waiting) return <div className="training-page training-page-practice"><TrainingPlaceholder title="Training" /></div>;
  if (canPractice || mode === "patterns" || mode === "vision") {
    const training = mode === "patterns" || mode === "mistakes" || mode === "vision";
    return <div className={`training-page ${training ? "training-page-practice" : "training-page-hub"}`}>
      {training && <nav className="training-mode-nav" aria-label="Training modes">
        <Link to="/training"><span aria-hidden="true">←</span> Training</Link>
        <Link to={mode === "patterns" ? recommendation ? "/training?mode=patterns" : location.pathname + location.search : canPractice ? "/training?mode=patterns&start=1" : "/training?mode=patterns"} aria-current={mode === "patterns" ? "page" : undefined}>Pattern Recognition</Link>
        <Link to={mode === "vision" ? recommendation ? "/training?mode=vision" : dailyVision ? "/training?mode=vision&daily=1&start=1" : location.pathname + location.search : "/training?mode=vision&start=1"} aria-current={mode === "vision" ? "page" : undefined}>Board Vision</Link>
        {canPractice ? <Link to="/training?mode=mistakes" aria-current={mode === "mistakes" ? "page" : undefined}>Personalized training</Link> :
          <Link to="/my-games">Game Review</Link>}
      </nav>}
      {mode === "patterns" ? <Suspense fallback={<p role="status">Loading pattern puzzles…</p>}>
        <PatternTraining key={(canPractice ? user.uid : "preview") + ":" + (recommendation === "patterns") + ":" + directStart + ":" + dailyPatterns} daily={dailyPatterns} directStart={directStart} uid={canPractice ? user.uid : undefined} shortRecommendation={recommendation === "patterns"} dailyTraining={userDoc?.dailyTraining}
          membershipLink={{ ...TRAINING_MEMBERSHIP_LINK, state: { from: "/training?mode=patterns" } }} />
      </Suspense> : mode === "vision" ? <Suspense fallback={<p role="status">Loading Board Vision…</p>}>
        <BoardVision key={`${user?.uid || "guest"}:${dailyVision}:${recommendation || ""}:${directStart}`} directStart={directStart} uid={user?.uid} daily={dailyVision} recommendation={recommendation} dailyTraining={userDoc?.dailyTraining} recommendedMode={canPractice ? recommendedVisionMode(dailyWeaknessPriorities(null, user.uid, userDoc?.trainingAccounts)) : null} />
      </Suspense> : mode === "mistakes" ? <DailyPractice key={user.uid + ":" + (recommendation === "mistakes")} uid={user.uid} shortRecommendation={recommendation === "mistakes"} dailyTraining={userDoc?.dailyTraining} trainingAccounts={userDoc?.trainingAccounts} /> : <TrainingHub uid={user.uid} trainingAccounts={userDoc?.trainingAccounts} />}

    </div>;
  }
  return <div className="training-page training-page-hub">
    <TrainingHub preview signedIn={Boolean(user)} uid={user?.uid} trainingAccounts={userDoc?.trainingAccounts} />

  </div>;
}

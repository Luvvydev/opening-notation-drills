import { trainingDate } from "../training/trainingClock";
import { reportTrainingActivity } from "../utils/trainingActivity";
import { submitPracticeProgression } from "../training/progressionClient";
import { recordRecommendationActivity, readRecommendations } from "../training/recommendations";
import useVerifiedDailyProgress from "../training/useVerifiedDailyProgress";
import { readDailyPatterns, PATTERN_DAILY_TARGET, recordDailyPatternPosition } from "../training/dailyObjectives";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnnotatedChessboard } from "./OnlineBoardAnnotations";
import * as ChessModule from "chess.js";
import { Link, useHistory } from "react-router-dom";
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES } from "../theme/boardThemes";
import { loadSettings } from "./openingTrainer/otStorage";
import { preparePuzzle, moveMatchesUci, uciToMove } from "./openingTrainer/puzzleUtils";
import { createPatternQueue, PATTERN_THEMES, patternProgress, savePatternProgress, updatePatternProgress } from "../training/patternProgress";
import { PATTERN_LEVEL_THEMES } from "../data/patternPuzzleIndex";
import { LiveEvaluationBar } from "./EvaluationBar";
import { HintPieceMotion, HintMoveArrow, useTrainingPieceMotion } from "./HintMotion";
import PracticeCoach, { PracticeStats } from "./PracticeCoach";
import TrainingSessionDialog from "./TrainingSessionDialog";
import { readSessionPreferences, saveSessionPreferences } from "../training/sessionPreferences";
import { describePracticeMove } from "../review/reviewCoach";

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const LEVELS = Object.keys(PATTERN_LEVEL_THEMES).map(Number);
const GUIDE = (process.env.PUBLIC_URL || "") + "/media/pattern-recognition-guide";
const GUIDE_VERSION = "?v=6";
const GUIDE_POSTER = GUIDE + "-poster.jpg";
const SOUND_FILES = { move: "move-self", reply: "move-opponent", capture: "capture", illegal: "illegal", check: "move-check", promote: "promote" };

function PatternPosition({ raw, index, timeLeft, flipped, setFlipped, showEval, toggleEval, record, next, previous, autoNext, toggleAutoNext, finish, objectiveEarned, recommendationEarned, sessionResults, secondsRemaining, durationSeconds, onSessionSettings, dailyCount, dailyVerifying }) {
  const [id, sourceFen, moves, rating, tags] = raw;
  const puzzle = useMemo(() => preparePuzzle({ fen: sourceFen, moves: moves.split(" ") }), [sourceFen, moves]);
  const [settings] = useState(() => loadSettings(DEFAULT_THEME));
  const [fen, setFen] = useState(puzzle.startFen);
  const [ply, setPly] = useState(0);
  const [selected, setSelected] = useState(null);
  const [hint, setHint] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [status, setStatus] = useState("playing");
  const [celebrating, setCelebrating] = useState(false);
  const [answer, setAnswer] = useState("");
  const [lesson, setLesson] = useState("");
  const [lastMove, setLastMove] = useState(null);
  const assisted = useRef(false);
  const playedMoves = useRef([]);
  const locked = useRef(false);
  const timer = useRef(null);
  const sounds = useRef({});
  const frame = useRef(null);
  const title = useRef(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const measure = () => { if (frame.current) setWidth(frame.current.clientWidth || 240); };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer && frame.current) observer.observe(frame.current);
    window.addEventListener("resize", measure);
    return () => {
      if (observer) observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  useEffect(() => {
    const activeSounds = sounds.current;
    return () => {
      window.clearTimeout(timer.current);
      Object.values(activeSounds).forEach((audio) => audio.pause());
    };
  }, []);
  useEffect(() => {
    if (status !== "solved" || !settings.showConfetti ||
        (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return undefined;
    setCelebrating(true);
    const timeout = window.setTimeout(() => setCelebrating(false), 1350);
    return () => window.clearTimeout(timeout);
  }, [status, settings.showConfetti]);
  useEffect(() => { if (index > 0 && title.current) title.current.focus(); }, [index]);

  const board = useMemo(() => new Chess(fen), [fen]);
  const expected = puzzle.solution[ply];
  const hintSquare = hint && expected ? expected.slice(0, 2) : "";
  const squares = {};
  if (lastMove) {
    squares[lastMove.from] = { backgroundColor: "rgba(244,197,66,.24)" };
    squares[lastMove.to] = { backgroundColor: "rgba(244,197,66,.42)" };
  }
  if (selected) {
    squares[selected] = { backgroundColor: "rgba(244,197,66,.55)" };
    board.moves({ square: selected, verbose: true }).forEach(({ to }) => {
      squares[to] = { boxShadow: "inset 0 0 0 3px rgba(255,208,96,.65)" };
    });
  }
  if (hintSquare) squares[hintSquare] = { ...squares[hintSquare], boxShadow: "inset 0 0 0 4px #f4c542" };

  function playSound(kind) {
    if (!settings.playSounds) return;
    try {
      if (!sounds.current[kind]) {
        sounds.current[kind] = new Audio("/sounds/" + SOUND_FILES[kind] + ".mp3");
        sounds.current[kind].volume = .35;
      }
      const audio = sounds.current[kind];
      audio.currentTime = 0;
      const pending = audio.play();
      if (pending) pending.catch(() => {});
    } catch (_) {}
  }

  function move(from, to) {
    if (locked.current || !expected || !from || !to || from === to) return;
    const position = new Chess(fen);
    const promotion = expected.startsWith(from + to) ? expected[4] || "q" : "q";
    const played = position.move({ from, to, promotion });
    if (!played) { playSound("illegal"); return; }
    reportTrainingActivity("pattern_recognition");
    locked.current = true;
    setSelected(null);
    setHint(false);
    setLastMove(played);
    setFen(position.fen());
    if (!moveMatchesUci(played, expected) && !position.in_checkmate()) {
      playSound("illegal");
      assisted.current = true;
      record(id, false);
      setStatus("missed");
      setFeedback("That move misses the tactic.");
      return;
    }
    playedMoves.current.push(played.from + played.to + (played.promotion || ""));
    playSound(position.in_check() ? "check" : played.promotion ? "promote" : played.captured ? "capture" : "move");
    if (ply + 1 >= puzzle.solution.length || position.in_checkmate()) {
      record(id, !assisted.current, playedMoves.current.slice());
      setStatus("solved");
      setFeedback("Correct");
      setLesson(describePracticeMove(fen, played.from + played.to + (played.promotion || "")));
      return;
    }
    setStatus("reply");
    setFeedback("");
    timer.current = window.setTimeout(() => {
      const reply = position.move(uciToMove(puzzle.solution[ply + 1]));
      setFen(position.fen());
      setLastMove(reply);
      playSound(reply && position.in_check() ? "check" : reply?.promotion ? "promote" : reply?.captured ? "capture" : "reply");
      setPly(ply + 2);
      setStatus("playing");
      locked.current = false;
    }, 230);
  }

  function restart(withHint = false) {
    playedMoves.current = [];
    setFen(puzzle.startFen);
    setPly(0);
    setStatus("playing");
    setSelected(null);
    setFeedback("");
    setAnswer("");
    setLesson("");
    setLastMove(null);
    setHint(withHint);
    locked.current = false;
  }

  function showAnswer() {
    assisted.current = true;
    record(id, false);
    locked.current = true;
    const position = new Chess(puzzle.startFen);
    const line = puzzle.solution.map((uci) => position.move(uciToMove(uci)).san);
    const initial = new Chess(puzzle.startFen);
    const first = initial.move(uciToMove(puzzle.solution[0]));
    setLastMove(first);
    playSound(initial.in_check() ? "check" : first.promotion ? "promote" : first.captured ? "capture" : "move");
    setFen(initial.fen());
    setAnswer(line.join(" "));
    setLesson(describePracticeMove(puzzle.startFen, puzzle.solution[0]));
    setHint(false);
    setSelected(null);
    setFeedback("");
    setStatus("revealed");
  }

  const orientation = (puzzle.playerColor === "w") !== flipped ? "white" : "black";
  const allowed = status === "playing";
  const complete = status === "solved" || status === "revealed";
  useTrainingPieceMotion(frame, lastMove, fen, orientation);
  function toggleHint() {
    if (!allowed && status !== "missed") return;
    if (!hint) assisted.current = true;
    if (status === "missed") restart(true);
    else setHint(!hint);
  }
  function advance() {
    if (status === "playing") record(id, false);
    next();
  }
  const nextRef = useRef(next);
  nextRef.current = advance;
  useEffect(() => {
    if (!autoNext || status !== "solved") return undefined;
    const timeout = window.setTimeout(() => nextRef.current(), 850);
    return () => window.clearTimeout(timeout);
  }, [autoNext, status]);
  useEffect(() => {
    const handler = (event) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName)) return;
      if (event.code === "Space" || event.key === " ") { if (event.target?.closest?.("button, summary, a")) return; event.preventDefault(); toggleHint(); }
      else if (event.key === "ArrowRight" && status !== "reply") { event.preventDefault(); advance(); }
      else if (event.key === "ArrowLeft" && status !== "reply") { event.preventDefault(); if (previous) previous(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });
  const motif = tags.map((tag) => PATTERN_THEMES[tag]).filter(Boolean).join(", ");
  const results = sessionResults();
  const correctCount = results.filter(Boolean).length;
  const accuracy = results.length ? Math.round(correctCount / results.length * 100) : 0;
  let streak = 0;
  for (let i = results.length - 1; i >= 0 && results[i]; i--) streak++;
  const coachTone = status === "solved" ? "correct" : status === "revealed" ? "revealed" : status === "missed" ? "wrong" : hintSquare ? "hint" : "neutral";
  return <article className="training-position training-position-pattern">
    {celebrating && <div className="training-celebration" aria-hidden="true">
      {Array.from({ length: 24 }, (_, index) => <i key={index} style={{
        left: (8 + (index * 17 % 84)) + "%",
        animationDelay: (index % 4 * .035) + "s",
        backgroundColor: ["#f4c542", "#56c482", "#e5e9ef"][index % 3]
      }} />)}
    </div>}
    <div className={`training-board-stage${showEval ? "" : " training-pattern-board"}`}>
      {showEval && <LiveEvaluationBar fen={fen} orientation={orientation} paused={status === "reply"} />}
      <div className="training-board-frame" ref={frame}>
        {width > 0 && <div className="training-board hint-motion-board piece-motion-board" data-hint-piece={(hintSquare && !selected && allowed) ? hintSquare : undefined} style={{ width }}><HintPieceMotion square={hintSquare} enabled={Boolean(hintSquare && !selected && allowed)} />
          <AnnotatedChessboard width={width} position={fen} orientation={orientation}
            {...(BOARD_THEMES[settings.boardTheme] || BOARD_THEMES[DEFAULT_THEME])} pieceTheme={PIECE_THEMES[settings.pieceTheme] || undefined}
            transitionDuration={0} arePiecesDraggable={allowed} squareStyles={squares}
            onDrop={({ sourceSquare, targetSquare }) => move(sourceSquare, targetSquare)}
            onSquareRightClick={() => setSelected(null)}
            onSquareClick={(square) => {
              if (!allowed) return;
              if (square === selected) { setSelected(null); return; }
              const piece = board.get(square);
              if (piece && piece.color === puzzle.playerColor) setSelected(square);
              else if (selected) move(selected, square);
            }} />
          {hintSquare && <HintMoveArrow move={expected} orientation={orientation} id="pattern-hint" />}
        </div>}
      </div>
    </div>
    <div className="training-panel">
      <header className="training-prompt">
        <h1 ref={title} tabIndex={-1}>Pattern recognition</h1>
        <PracticeCoach theme={settings.coachTheme} tone={coachTone} heading={<h2>{puzzle.playerColor === "w" ? "White" : "Black"} to move</h2>}>
          <div className="cd-practice-coach-status" role="status">
            {feedback && <strong>{feedback}</strong>}
            {hintSquare && <span>Try the piece on {hintSquare}.</span>}
            {answer && <span>Solution {answer}</span>}
            {complete && lesson && <span>{lesson}</span>}
            {complete && <small>{motif} · {rating} puzzle rating</small>}
            {!feedback && !hintSquare && !complete && <span>{status === "reply" ? "Watch the reply." : "Find the best move."}</span>}
            {flipped && <small>Board flipped. Find the tactic for the side to move.</small>}
          </div>
        </PracticeCoach>
        <div className="pattern-session-meta">
          <span>Puzzle {index + 1}</span>
          {dailyCount !== undefined ? <span>Daily {dailyCount}/{PATTERN_DAILY_TARGET}{dailyVerifying ? " · Verifying" : ""}</span> : <span className={`training-timer${secondsRemaining <= 30 ? " is-low" : ""}`} role="timer" aria-label="Session time remaining">{timeLeft}</span>}
        </div>
        <div className={`training-session-progress${dailyCount === undefined ? " training-timed-progress" : ""}`} role="progressbar" aria-label={dailyCount === undefined ? "Time remaining" : "Daily objective progress"} aria-valuemin={0} aria-valuemax={dailyCount === undefined ? durationSeconds : PATTERN_DAILY_TARGET} aria-valuenow={dailyCount === undefined ? secondsRemaining : dailyCount}>
          <span style={{ width: ((dailyCount === undefined ? secondsRemaining / durationSeconds : dailyCount / PATTERN_DAILY_TARGET) * 100) + "%" }} />
        </div>
      </header>
      <div className="training-controls">
        <PracticeStats values={[["First try", correctCount], ["Accuracy", accuracy + "%"], ["Streak", streak]]} />
        <div className="training-move-actions">
          {(allowed || status === "missed") && <button aria-pressed={hint} onClick={toggleHint}>Hint</button>}
          {(allowed || status === "missed") && <button className="training-action-secondary" onClick={showAnswer}>Show answer</button>}
          {(status === "missed" || status === "revealed") && <button className="training-action-secondary" onClick={() => restart()}>Try again</button>}
        </div>
        {(recommendationEarned || objectiveEarned) && <Link className="training-text-link" to="/training">✓ {recommendationEarned ? "Recommendation complete" : "Daily progress recorded"} · Back to Training</Link>}
        {complete && <a className="training-text-link" href={`https://lichess.org/training/${id}`} target="_blank" rel="noopener noreferrer">Source puzzle on Lichess</a>}
        <div className="training-control-footer">
          <details className="training-options">
            <summary>Options</summary>
            <div className="training-option-actions">
              <button type="button" className="training-action-secondary" aria-pressed={autoNext} onClick={toggleAutoNext}>Auto next: {autoNext ? "On" : "Off"}</button>
              <button type="button" className="training-action-secondary" aria-pressed={showEval} onClick={toggleEval}>Stockfish bar</button>
              <button className="training-action-secondary" aria-pressed={flipped} onClick={() => setFlipped(!flipped)}>Flip board</button>
            </div>
          </details>
          {onSessionSettings && <button type="button" className="training-action-secondary" onClick={onSessionSettings}>Session settings</button>}
          <div className="training-navigation">
            <button type="button" className="training-action-secondary" onClick={previous} disabled={!previous || status === "reply"} aria-label="Previous puzzle">‹</button>
            <button type="button" className="training-action-secondary" onClick={advance} disabled={status === "reply"} aria-label={status === "playing" ? "Skip puzzle" : "Next puzzle (arrow)"}>›</button>
            <button className="training-action-secondary training-finish-session" onClick={finish}>Finish session</button>
          </div>
          {(complete || status === "missed") && <button className="training-next training-next-wide" onClick={next}>Next puzzle <span aria-hidden="true">→</span></button>}
        </div>
      </div>
    </div>
  </article>;
}

function PatternSessionSettings({ initial, onClose, onApply }) {
  const [draft, setDraft] = useState(initial);
  return <TrainingSessionDialog title="Session settings" onClose={onClose}>
    <form className="pattern-form training-session-form" onSubmit={event => { event.preventDefault(); onApply(draft); }}>
      <label>Difficulty<select value={draft.level} onChange={event => setDraft({ ...draft, level: Number(event.target.value), theme: "mixed" })}>
        {LEVELS.map(value => <option key={value} value={value}>{value} to {value + 99}</option>)}
      </select></label>
      <label>Session length<select value={draft.minutes} onChange={event => setDraft({ ...draft, minutes: Number(event.target.value) })}>
        <option value={5}>5 minutes</option><option value={10}>10 minutes</option><option value={20}>20 minutes</option>
      </select></label>
      <label>Tactic<select value={draft.theme} onChange={event => setDraft({ ...draft, theme: event.target.value })}>
        {Object.entries(PATTERN_THEMES).filter(([key]) => key === "mixed" || (PATTERN_LEVEL_THEMES[draft.level] || []).includes(key)).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
      <p className="training-session-note">Starting a new session saves your current results and resets the timer.</p>
      <div className="pattern-actions"><button type="submit">Start new session</button></div>
    </form>
  </TrainingSessionDialog>;
}

export default function PatternTraining({ uid, membershipLink, shortRecommendation = false, dailyTraining, directStart = false, daily = false }) {
  const canPractice = Boolean(uid);
  const history = useHistory();
  const [progress, setProgress] = useState(() => canPractice ? patternProgress(uid, LEVELS[0]) : { level: LEVELS[0], days: 0 });
  const [preferences] = useState(() => !daily && !shortRecommendation && directStart ? readSessionPreferences(uid, "patterns") : {});
  const [level, setLevel] = useState(LEVELS.includes(preferences.level) ? preferences.level : LEVELS.includes(progress.level) ? progress.level : LEVELS[0]);
  const [minutes, setMinutes] = useState(shortRecommendation ? 5 : [5, 10, 20].includes(preferences.minutes) ? preferences.minutes : 20);
  const [theme, setTheme] = useState(() => (PATTERN_LEVEL_THEMES[level] || []).includes(preferences.theme) ? preferences.theme : "mixed");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const directPending = useRef(directStart && canPractice && !shortRecommendation);
  const [session, setSession] = useState(null);
  const [summary, setSummary] = useState(null);
  const [objectiveEarned, setObjectiveEarned] = useState(false);
  const [recommendationEarned, setRecommendationEarned] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [autoNext, setAutoNext] = useState(true);
  const [loadingPuzzles, setLoadingPuzzles] = useState(false);
  const [puzzleLoadError, setPuzzleLoadError] = useState(false);
  const startPending = useRef(false);
  const mounted = useRef(true);
  const evalKey = "chessdrills.pattern.eval." + uid;
  const [showEval, setShowEval] = useState(() => {
    if (!canPractice) return false;
    try { return window.localStorage.getItem(evalKey) === "true"; } catch (_) { return false; }
  });
  const actions = useRef({});
  const ending = useRef(false);
  const earned = useRef(false);
  const recommendationRecorded = useRef(false);
  const summaryHeading = useRef(null);
  const deadline = session && session.deadline;
  const verified = useVerifiedDailyProgress(uid, daily);
  const localCount = readDailyPatterns(uid, trainingDate(uid), dailyTraining?.[trainingDate(uid)]).count;
  const dailyCount = verified.ready ? verified.patternCount : localCount;
  const dailyComplete = verified.ready ? verified.completed.tactics : verified.disabled && localCount >= PATTERN_DAILY_TARGET;
  const finishRef = useRef(null);
  const sessionActive = Boolean(session);
  useEffect(() => {
    if (!daily || !dailyComplete || !sessionActive) return undefined;
    const timer = window.setTimeout(() => finishRef.current(), 850);
    return () => window.clearTimeout(timer);
  }, [daily, dailyComplete, sessionActive]);

  useEffect(() => {
    if (!deadline || daily) return undefined;
    const tick = () => setRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [deadline, daily]);
  useEffect(() => { if (summary && summaryHeading.current) summaryHeading.current.focus(); }, [summary]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function start(config = { level, minutes, theme }) {
    if (!canPractice || startPending.current) return;
    startPending.current = true;
    setLoadingPuzzles(true);
    setPuzzleLoadError(false);
    let patterns;
    try {
      patterns = (await import("../data/patternPuzzles")).default;
    } catch (_) {
      if (mounted.current) setPuzzleLoadError(true);
      return;
    } finally {
      startPending.current = false;
      if (mounted.current) setLoadingPuzzles(false);
    }
    if (!mounted.current) return;
    const latest = patternProgress(uid, LEVELS[0]);
    const queue = createPatternQueue(patterns[config.level] || [], config.theme, latest.recent);
    if (!queue.length) { setPuzzleLoadError(true); return; }
    if (!daily && !shortRecommendation && directStart) saveSessionPreferences(uid, "patterns", config);
    setLevel(config.level);
    setMinutes(config.minutes);
    setTheme(config.theme);
    ending.current = false;
    actions.current = {};
    earned.current = false;
    recommendationRecorded.current = false;
    setObjectiveEarned(false);
    setRecommendationEarned(false);
    setRemaining(config.minutes * 60);
    setFlipped(false);
    setSummary(null);
    setSession({ queue, index: 0, level: config.level, minutes: config.minutes, theme: config.theme, deadline: daily ? 0 : directStart && !shortRecommendation ? 0 : Date.now() + config.minutes * 60000,
      progressionSession: Date.now().toString(36) + "_" + Math.random().toString(36).slice(2) });
  }

  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (!directPending.current) return;
    directPending.current = false;
    startRef.current();
  }, []);
  useEffect(() => {
    if (!daily && session && !session.deadline) {
      setSession(current => current && !current.deadline ? { ...current, deadline: Date.now() + current.minutes * 60000 } : current);
    }
  }, [session, daily]);

  function record(id, correct, moves) {
    if (!mounted.current || ending.current || !session) return;
    if (!Object.prototype.hasOwnProperty.call(actions.current, id)) {
      actions.current[id] = correct;
      // Save the attempted position and daily credit immediately; only the
      // session-level difficulty score still depends on the session summary.
      const date = trainingDate(uid);
      const last = patternProgress(uid, LEVELS[0]);
      savePatternProgress(uid, updatePatternProgress(last, { level: session.level, levels: LEVELS, results: { [id]: correct }, date }));
      if (correct) {
        const result = recordDailyPatternPosition(uid, id, dailyTraining?.[date]);
        if (result.earned) { earned.current = true; setObjectiveEarned(true); }
      }
      if (correct && moves?.length && session && (daily || Date.now() < session.deadline)) {
        const choice = shortRecommendation ? readRecommendations(uid) : null;
        void submitPracticeProgression(uid, { category: "pattern", id, moves,
          sessionId: session.progressionSession,
          recommendation: choice?.selected === "patterns" && choice.status === "selected" ? "patterns" : null });
      }
      if (correct && !recommendationRecorded.current && session.minutes <= 5 && Object.values(actions.current).filter(Boolean).length >= 3) {
        if (recordRecommendationActivity(uid, "patterns")) setRecommendationEarned(true);
        recommendationRecorded.current = true;
      }
    }
  }

  function finish(returnToHub = true) {
    if (!mounted.current || ending.current || !session) return;
    ending.current = true;
    const last = patternProgress(uid, LEVELS[0]);
    const results = Object.values(actions.current);
    const date = trainingDate(uid);
    const nextProgress = updatePatternProgress(last, { level: session.level, levels: LEVELS, results: actions.current, date });
    const saved = !results.length || savePatternProgress(uid, nextProgress);
    setProgress(nextProgress);
    if (results.length && LEVELS.includes(nextProgress.level)) setLevel(nextProgress.level);
    const correct = results.filter(Boolean).length;
    if (results.length && !recommendationRecorded.current) recordRecommendationActivity(uid, "patterns", { qualified: false });
    setSettingsOpen(false);
    if (daily && dailyComplete && returnToHub && saved && history) {
      history.replace("/training");
      return;
    }
    setSummary({ correct, total: results.length, level: session.level, saved, objectiveEarned: earned.current });
    setSession(null);
  }

  finishRef.current = finish;

  if (session) {
    const puzzle = session.queue[session.index];
    return <><PatternPosition key={session.progressionSession + ":" + puzzle[0]} raw={puzzle} index={session.index} flipped={flipped} setFlipped={setFlipped}
      showEval={showEval} toggleEval={() => {
        setShowEval(!showEval);
        try { window.localStorage.setItem(evalKey, String(!showEval)); } catch (_) {}
      }}
      sessionResults={() => Object.values(actions.current)} secondsRemaining={remaining} durationSeconds={session.minutes * 60} dailyCount={daily ? dailyCount : undefined} dailyVerifying={!verified.ready && !verified.disabled} onSessionSettings={directStart && !daily && !shortRecommendation ? () => setSettingsOpen(true) : undefined}
      timeLeft={remaining > 0 ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}` : "Time is up"}
      record={record} finish={finish} objectiveEarned={objectiveEarned} recommendationEarned={recommendationEarned} autoNext={autoNext} toggleAutoNext={() => setAutoNext((value) => !value)}
      previous={session.index > 0 ? () => {
        if (!mounted.current || ending.current) return;
        setSession(current => current && current.progressionSession === session.progressionSession && current.index === session.index ? { ...current, index: Math.max(0, current.index - 1) } : current);
      } : null} next={() => {
        if (!mounted.current || ending.current) return;
        if (daily && dailyComplete) finish();
        else if ((!daily && Date.now() >= session.deadline) || session.index + 1 >= session.queue.length) finish();
        else setSession(current => current && current.progressionSession === session.progressionSession && current.index === session.index && current.index + 1 < current.queue.length ? { ...current, index: current.index + 1 } : current);
      }} />
      {settingsOpen && <PatternSessionSettings initial={{ level: session.level, minutes: session.minutes, theme: session.theme }} onClose={() => setSettingsOpen(false)}
        onApply={config => { setSettingsOpen(false); finish(false); start(config); }} />}
    </>;
  }

  if (directStart && canPractice && !shortRecommendation && (!summary || loadingPuzzles) && !puzzleLoadError) return <div className="training-position training-loading">
    <div className="training-board-stage" aria-hidden="true"><span className="training-board-frame" /></div>
    <div className="training-panel"><h1>Pattern recognition</h1><p role="status">Loading puzzles…</p></div>
  </div>;

  return <>
    {summary && <section className="training-start pattern-summary">
      <h2 ref={summaryHeading} tabIndex={-1}>Session complete</h2>
      <p>{summary.correct} of {summary.total} solved on the first try without a hint</p>
      {progress.level > summary.level && summary.total > 0 && <p>Next difficulty {progress.level} to {progress.level + 99}</p>}
      {(recommendationEarned || summary.objectiveEarned) && <Link className="training-text-link" to="/training">✓ {recommendationEarned ? "Recommendation complete" : "Daily progress recorded"} · Back to Training</Link>}
      {!(recommendationEarned || summary.objectiveEarned) && <Link className="training-text-link" to="/training">Back to Training</Link>}
      {!summary.saved && <p role="alert">This browser could not save your training progress.</p>}
    </section>}
    <section className="pattern-setup" aria-labelledby="pattern-setup-title">
      <header className="pattern-setup-heading">
        <h1 id="pattern-setup-title">Pattern recognition</h1>
        <p className="pattern-quick-start">Drill easy tactics until you spot them faster in your own games.</p>
      </header>
      <div className="pattern-setup-workspace">
        <div className="pattern-guide">
          <video id="pattern-guide-video" className="pattern-guide-video" controls playsInline preload="none" poster={GUIDE_POSTER} aria-label="How to train pattern recognition">
            <source src={GUIDE + ".mp4" + GUIDE_VERSION} type="video/mp4" />
            <a href={GUIDE + ".mp4" + GUIDE_VERSION}>Download the guide</a>
          </video>
        </div>
        <div className="pattern-setup-main">
          <h2 id="pattern-session-settings">Session settings</h2>
          <form className="pattern-form" aria-labelledby="pattern-session-settings" onSubmit={(event) => { event.preventDefault(); start(); }}>
            <label>Difficulty
              <select value={level} disabled={!canPractice || loadingPuzzles} onChange={(event) => {
                setLevel(Number(event.target.value));
                setTheme("mixed");
              }}>{LEVELS.map((value) => <option key={value} value={value}>{value} to {value + 99}</option>)}</select>
            </label>
            <label>Session length
              <select value={minutes} disabled={!canPractice || loadingPuzzles || shortRecommendation} onChange={(event) => setMinutes(Number(event.target.value))}>
                <option value={5}>5 minutes</option><option value={10}>10 minutes</option><option value={20}>20 minutes</option>
              </select>
            </label>
            <label>Tactic
              <select value={theme} disabled={!canPractice || loadingPuzzles} onChange={(event) => setTheme(event.target.value)}>
                {Object.entries(PATTERN_THEMES).filter(([key]) => key === "mixed" || (PATTERN_LEVEL_THEMES[level] || []).includes(key))
                  .map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select>
            </label>
            <div className="pattern-actions">
              {canPractice ? <button type="submit" disabled={loadingPuzzles}>{loadingPuzzles ? "Loading puzzles…" : "Start practice"}</button> :
                <Link className="training-action" to={membershipLink}>Unlock practice with Premium</Link>}
            </div>
          </form>
          {puzzleLoadError && <p className="pattern-load-error" role="alert">Could not load puzzles. Try again.</p>}
        </div>
      </div>
    </section>
  </>;
}

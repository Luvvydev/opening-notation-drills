import useVerifiedDailyProgress from "../training/useVerifiedDailyProgress";
import { reportTrainingActivity } from "../utils/trainingActivity";
import { submitVisionProgression, startRushProgression, finishRushProgression } from "../training/progressionClient";
import { recordRecommendationActivity, readRecommendations } from "../training/recommendations";
import { readDailyVision, recordDailyVisionPosition, VISION_DAILY_TARGET } from "../training/dailyObjectives";
import { trainingDate } from "../training/trainingClock";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useHistory } from "react-router-dom";
import Chessboard from "chessboardjsx";
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES } from "../theme/boardThemes";
import { loadSettings } from "./openingTrainer/otStorage";
import TrainingSessionDialog from "./TrainingSessionDialog";
import { readSessionPreferences, saveSessionPreferences } from "../training/sessionPreferences";
import PracticeCoach, { PracticeStats } from "./PracticeCoach";
import { VISION_MODES, createVisionQueue, visionBoardSquares, newVisionScore, visionAccuracy, visionRushScore,
  recordVisionSelection, recordVisionSkip, readVisionProgress, saveVisionProgress } from "../training/boardVision";

const PRACTICE_LENGTH = 20;
const RUSH_SECONDS = 60;
const RUSH_LENGTH = 250;
const colorName = color => color === "w" ? "White" : "Black";
const oppositeColor = color => color === "w" ? "b" : "w";
export const visionInstruction = (mode, turn) => {
  const target = colorName(mode === "threats" ? turn : oppositeColor(turn)).toLowerCase();
  const attacker = colorName(mode === "threats" ? oppositeColor(turn) : turn);
  if (mode === "undefended") return { title: `Click undefended ${target} pieces`, hint: "Pieces with no defender." };
  return { title: `Click ${mode === "threats" ? "threatened" : "hanging"} ${target} pieces`, hint: `${attacker} ${mode === "threats" ? "could" : "can"} win material.` };
};

const VISION_PREVIEWS = {
  hanging: { description: "Find enemy pieces you can capture for a gain.", fen: "r1bqk2r/ppp2ppp/2n5/4p3/2B1P3/5Nn1/PPPP1PPP/RNBQK2R w KQkq - 0 1", target: "g3" },
  undefended: { description: "Find enemy pieces with no defender.", fen: "r1bqk2r/ppp2ppp/2n2n2/3p4/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 1", target: "a8" },
  threats: { description: "Find your pieces the opponent could win.", fen: "r1bqk2r/ppp2ppp/2n2n2/3p4/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 1", target: "c4" }
};

export function VisionPreview({ mode, settings, id = `vision-preview-${mode}` }) {
  const { fen, target } = VISION_PREVIEWS[mode];
  const frame = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => { if (frame.current) setWidth(Math.floor(frame.current.clientWidth / 8) * 8 || 96); };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer && frame.current) observer.observe(frame.current);
    window.addEventListener("resize", measure);
    return () => { if (observer) observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  return <span className="vision-preview" ref={frame} aria-hidden="true">
    {width > 0 && <Chessboard id={id} width={width} position={fen} orientation="white"
      {...(BOARD_THEMES[settings.boardTheme] || BOARD_THEMES[DEFAULT_THEME])}
      pieceTheme={PIECE_THEMES[settings.pieceTheme] || undefined} showNotation={false}
      squareStyles={{ [target]: { backgroundColor: "rgba(244,197,66,.55)", boxShadow: "inset 0 0 0 3px #f4c542" } }}
      transitionDuration={0} arePiecesDraggable={false} />}
  </span>;
}

function VisionBoard({ entry, correct, wrong, revealed, onSelect, locked, settings }) {
  const frame = useRef(null);
  const buttons = useRef([]);
  const [width, setWidth] = useState(0);
  const [focus, setFocus] = useState(0);
  const orientation = entry.turn === "w" ? "white" : "black";
  const squares = useMemo(() => visionBoardSquares(entry.fen, orientation), [entry.fen, orientation]);
  useLayoutEffect(() => {
    const measure = () => {
      if (frame.current) setWidth(frame.current.clientWidth || 240);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer && frame.current) observer.observe(frame.current);
    window.addEventListener("resize", measure);
    return () => { if (observer) observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  function moveFocus(event, index) {
    const step = { ArrowUp: -8, ArrowDown: 8, ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = index + step;
    if (next < 0 || next >= 64 || (step === -1 && index % 8 === 0) || (step === 1 && index % 8 === 7)) return;
    setFocus(next);
    if (buttons.current[next]) buttons.current[next].focus();
  }
  return <div className="training-board-stage training-pattern-board">
    <div className="training-board-frame" ref={frame}>
      {width > 0 && <div className="training-board vision-board" style={{ width }}>
        <div aria-hidden="true"><Chessboard width={width} position={entry.fen} orientation={orientation}
          {...(BOARD_THEMES[settings.boardTheme] || BOARD_THEMES[DEFAULT_THEME])}
          pieceTheme={PIECE_THEMES[settings.pieceTheme] || undefined} transitionDuration={0} arePiecesDraggable={false} /></div>
        <div className="vision-square-grid" role="group" aria-label="Select squares. Use arrow keys to navigate, Enter or Space to select.">
          {squares.map(({ square, label }, index) => {
            const status = correct.includes(square) ? "correct" : wrong.includes(square) ? "wrong" : revealed.includes(square) ? "revealed" : "";
            return <button key={index} type="button" className={`vision-square${status ? " vision-square-" + status : ""}`}
              ref={node => { buttons.current[index] = node; }} tabIndex={index === focus ? 0 : -1}
              aria-label={label + (status ? ", " + status : "")} aria-pressed={status === "correct"}
              aria-disabled={locked || undefined} onFocus={() => setFocus(index)} onKeyDown={event => moveFocus(event, index)}
              onClick={() => { if (!locked) onSelect(square); }} />;
          })}
        </div>
      </div>}
    </div>
  </div>;
}

function VisionSessionSettings({ initial, settings, onClose, onApply }) {
  const [draft, setDraft] = useState(initial);
  return <TrainingSessionDialog title="Session settings" wide onClose={onClose}>
    <form className="pattern-form vision-form training-session-form" onSubmit={event => { event.preventDefault(); onApply(draft); }}>
      <fieldset className="vision-exercises">
        <legend className="vision-sr-only">Exercise</legend>
        {Object.entries(VISION_MODES).map(([key, value]) => <label key={key} className="vision-exercise-card">
          <input type="radio" name="vision-settings-exercise" value={key} checked={draft.mode === key} onChange={() => setDraft({ ...draft, mode: key })} />
          <span className="vision-card-content">
            <VisionPreview mode={key} settings={settings} id={`vision-settings-${key}`} />
            <strong>{value.label}</strong>
            <span className="vision-card-description">{VISION_PREVIEWS[key].description}</span>
          </span>
        </label>)}
      </fieldset>
      <fieldset className="vision-session-options">
        <legend className="vision-sr-only">Session length</legend>
        {[{ value: "short", label: "5 positions" }, { value: "practice", label: "20 positions" }, { value: "rush", label: "60 second rush" }].map(option => <label key={option.value}>
          <input type="radio" name="vision-settings-session" value={option.value} checked={option.value === (draft.timed ? "rush" : draft.shortPractice ? "short" : "practice")}
            onChange={() => setDraft({ ...draft, timed: option.value === "rush", shortPractice: option.value === "short" })} />
          <span>{option.label}</span>
        </label>)}
      </fieldset>
      <p className="training-session-note">Starting a new session saves your current results.</p>
      <div className="pattern-actions"><button type="submit">Start new session</button></div>
    </form>
  </TrainingSessionDialog>;
}

export default function BoardVision({ uid, recommendedMode, daily = false, dailyTraining, recommendation, directStart = false }) {
  const autoStart = directStart && !recommendation;
  const ordinaryDirect = autoStart && !daily;
  const history = useHistory();
  const [preferences] = useState(() => ordinaryDirect ? readSessionPreferences(uid, "vision") : {});
  const [mode, setMode] = useState(recommendation === "threats" ? "threats" : ordinaryDirect && Object.prototype.hasOwnProperty.call(VISION_MODES, preferences.mode) ? preferences.mode : recommendedMode || "hanging");
  const [timed, setTimed] = useState(recommendation === "rush" || (ordinaryDirect && preferences.timed === true));
  const [shortPractice, setShortPractice] = useState(() => ordinaryDirect ? preferences.shortPractice === true : recommendation === "threats" || Boolean(uid && readDailyVision(uid, trainingDate(uid), dailyTraining?.[trainingDate(uid)]).count < VISION_DAILY_TARGET));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const directPending = useRef(autoStart);
  const [settings] = useState(() => loadSettings(DEFAULT_THEME));
  const [progress, setProgress] = useState(() => readVisionProgress(uid));
  const [session, setSession] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [seconds, setSeconds] = useState(RUSH_SECONDS);
  const [feedback, setFeedback] = useState("");
  const [correct, setCorrect] = useState([]);
  const [wrong, setWrong] = useState([]);
  const [revealed, setRevealed] = useState([]);
  const [score, setScore] = useState(newVisionScore);
  const active = useRef(null);
  const pending = useRef(false);
  const mounted = useRef(true);
  const advanceTimer = useRef(null);
  const actions = useRef({});
  const summaryHeading = useRef(null);
  const progressKey = mode + (timed ? ".rush" : ".practice");
  const previous = progress[progressKey] || {};
  const verified = useVerifiedDailyProgress(uid);
  const dailyProgress = readDailyVision(uid, trainingDate(uid), dailyTraining?.[trainingDate(uid)]);
  const dailyCount = verified.ready ? verified.visionCount : dailyProgress.count;
  const verifiedLabel = verified.ready || verified.disabled ? "" : " · Verifying";
  const dailyComplete = verified.ready ? verified.completed.vision : verified.disabled && dailyProgress.count >= VISION_DAILY_TARGET;
  const dailyStatus = useRef({ count: dailyCount, complete: dailyComplete });
  dailyStatus.current = { count: dailyCount, complete: dailyComplete };
  const sessionActive = Boolean(session);
  useEffect(() => {
    if (!daily || !dailyComplete || !sessionActive) return undefined;
    const timer = window.setTimeout(() => actions.current.finish("Daily objective complete"), 220);
    return () => window.clearTimeout(timer);
  }, [daily, dailyComplete, sessionActive]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; active.current = null; window.clearTimeout(advanceTimer.current); };
  }, []);
  useLayoutEffect(() => {
    const current = active.current;
    if (!session || !session.deadline || !current) return undefined;
    const tick = () => {
      // A queued tick can outlive its board or be replaced by a new session.
      if (!mounted.current || active.current !== current) return;
      const remaining = Math.max(0, Math.ceil((session.deadline - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) actions.current.finish("Time is up");
    };
    tick();
    if (!mounted.current || active.current !== current) return undefined;
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [session]);
  useEffect(() => { if (summary && summaryHeading.current) summaryHeading.current.focus(); }, [summary]);

  async function start(config = { mode, timed, shortPractice }) {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError(false);
    try {
      const pack = (await import("../data/patternPuzzles")).default;
      if (!mounted.current) return;
      const today = readDailyVision(uid, trainingDate(uid), dailyTraining?.[trainingDate(uid)]);
      const count = verified.ready ? verified.visionCount : today.count;
      const { mode, timed, shortPractice } = config;
      const length = daily ? VISION_DAILY_TARGET - count || VISION_DAILY_TARGET : timed ? RUSH_LENGTH : shortPractice ? VISION_DAILY_TARGET : PRACTICE_LENGTH;
      // Local flags can include older assisted positions. Exclude them only
      // when they do not exceed the server's verified solve count.
      const recent = (daily || shortPractice) && count < VISION_DAILY_TARGET && today.count <= count ? Object.keys(today.positions) : readVisionProgress(uid)[mode + (timed ? ".rush" : ".practice")]?.recent;
      const queue = createVisionQueue(pack, mode, length, Math.random, recent);
      if (!queue.length) throw new Error("No eligible positions");
      const startedAt = Date.now();
      if (ordinaryDirect) saveSessionPreferences(uid, "vision", config);
      setMode(mode); setTimed(timed); setShortPractice(shortPractice);
      const next = { queue, mode, timed, shortPractice, startedAt, deadline: timed && !ordinaryDirect ? startedAt + RUSH_SECONDS * 1000 : 0 };
      active.current = { ...next, pack, dailyCompleteAtStart: dailyComplete, index: 0, correct: [], wrong: [], score: newVisionScore(), locked: false, recent: [queue[0].id] };
      const choice = recommendation === "rush" && timed ? readRecommendations(uid) : null;
      if (choice?.selected === "rush" && choice.status === "selected") active.current.rushProgression = startRushProgression(uid);
      setScore(active.current.score);
      setCorrect([]);
      setWrong([]);
      setRevealed([]);
      setFeedback("");
      setSeconds(RUSH_SECONDS);
      setSummary(null);
      setSession({ ...next, index: 0 });
    } catch (_) { if (mounted.current) setError(true); }
    finally { pending.current = false; if (mounted.current) setLoading(false); }
  }

  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (!directPending.current) return;
    directPending.current = false;
    startRef.current();
  }, []);
  useEffect(() => {
    if (ordinaryDirect && session?.timed && !session.deadline && active.current) {
      const startedAt = Date.now();
      const deadline = startedAt + RUSH_SECONDS * 1000;
      Object.assign(active.current, { startedAt, deadline });
      setSession(current => current ? { ...current, startedAt, deadline } : current);
    }
  }, [ordinaryDirect, session]);

  function finish(reason, returnToHub = true) {
    const current = active.current;
    if (!current) return;
    active.current = null;
    window.clearTimeout(advanceTimer.current);
    const now = Date.now();
    const expired = current.timed && Boolean(current.deadline) && now >= current.deadline;
    const elapsed = Math.max(0, Math.round((Math.min(now, current.deadline || now) - current.startedAt) / 1000));
    const result = saveVisionProgress(uid, current.mode, current.timed, current.score, current.recent.slice().reverse(), undefined, !current.timed || expired || reason !== "Session finished");
    if (current.rushProgression && result.saved && expired && current.score.solved > 0) void finishRushProgression(uid, current.rushProgression);
    if (current.timed && current.score.correct + current.score.wrong + current.score.missed > 0) current.recommendationEarned = recordRecommendationActivity(uid, "rush", { qualified: result.saved && expired && current.score.solved > 0 });
    if (!current.threatRecorded && !current.timed && current.mode === "threats" && current.score.correct + current.score.wrong + current.score.missed > 0) current.recommendationEarned = recordRecommendationActivity(uid, "threats", { qualified: result.saved && current.score.solved >= 5 });
    const objectiveEarned = Boolean(current.objectiveEarned);
    setProgress(readVisionProgress(uid));
    setSettingsOpen(false);
    if (daily && dailyStatus.current.complete && returnToHub && result.saved && history) {
      history.replace("/training");
      return;
    }
    setSummary({ ...current.score, ...result, objectiveEarned, dailyCompleteAtStart: current.dailyCompleteAtStart, recommendationEarned: current.recommendationEarned, timed: current.timed, elapsed, reason: expired ? "Time is up" : reason });
    setSession(null);
  }
  actions.current.finish = finish;

  function advance() {
    const current = active.current;
    if (!current) return;
    if (current.deadline && Date.now() >= current.deadline) { finish("Time is up"); return; }
    if (daily && dailyStatus.current.complete) { finish("Daily objective complete"); return; }
    if (current.index + 1 >= current.queue.length) {
      if (!daily) { finish("Session complete"); return; }
      const seen = new Set([...current.recent, ...Object.keys(readDailyVision(uid, trainingDate(uid), dailyTraining?.[trainingDate(uid)]).positions)]);
      const extra = createVisionQueue(current.pack, current.mode, Math.max(1, VISION_DAILY_TARGET - dailyStatus.current.count), Math.random, [...seen])
        .filter(entry => !seen.has(entry.id));
      if (!extra.length) { finish("No more positions available"); return; }
      current.queue = [...current.queue, ...extra];
    }
    current.index += 1;
    current.recent.push(current.queue[current.index].id);
    current.correct = [];
    current.wrong = [];
    current.locked = false;
    setCorrect([]);
    setWrong([]);
    setRevealed([]);
    setFeedback("");
    setSession(value => value && active.current === current ? { ...value, queue: current.queue, index: current.index } : value);
  }
  function creditPosition(current) {
    const result = recordDailyVisionPosition(uid, current.queue[current.index].id, dailyTraining?.[trainingDate(uid)]);
    if (uid) reportTrainingActivity("board_vision", uid);
    current.objectiveEarned = current.objectiveEarned || result.earned;
  }
  function select(square) {
    const current = active.current;
    if (!current || current.locked || current.correct.includes(square) || current.wrong.includes(square)) return;
    if (current.deadline && Date.now() >= current.deadline) { finish("Time is up"); return; }
    const targets = current.queue[current.index].targets;
    const hit = targets.includes(square);
    if (hit) {
      current.correct = [...current.correct, square];
      setCorrect(current.correct);
    } else {
      current.wrong = [...current.wrong, square];
      setWrong(current.wrong);
    }
    const complete = hit && current.correct.length === targets.length;
    current.score = recordVisionSelection(current.score, hit, complete);
    setScore(current.score);
    setFeedback(complete ? "All targets found" : hit ? "Correct" : "Not a target");
    if (complete) {
      current.locked = true;
      creditPosition(current);
      const choice = recommendation === "threats" && !current.timed ? readRecommendations(uid) : null;
      if (choice?.selected === "threats" && choice.status === "selected") {
        void submitVisionProgression(uid, current.queue[current.index].id, current.mode, current.correct, "threats");
      } else if (current.rushProgression) {
        void submitVisionProgression(uid, current.queue[current.index].id, current.mode, current.correct, undefined, current.rushProgression);
      } else {
        void submitVisionProgression(uid, current.queue[current.index].id, current.mode, current.correct);
      }
      if (!current.timed && current.mode === "threats" && current.score.solved >= 5 && !current.threatRecorded) {
        current.threatRecorded = true;
        current.recommendationEarned = recordRecommendationActivity(uid, "threats");
      }
      // Give the final daily claim time to reach the verified snapshot before showing another board.
      advanceTimer.current = window.setTimeout(advance, daily && dailyStatus.current.count >= VISION_DAILY_TARGET - 1 ? 1200 : 220);
    }
  }
  function skip() {
    const current = active.current;
    if (!current || current.locked) return;
    if (current.deadline && Date.now() >= current.deadline) { finish("Time is up"); return; }
    current.score = recordVisionSkip(current.score, current.queue[current.index].targets.length - current.correct.length);
    setScore(current.score);
    if (current.timed) { advance(); return; }
    current.locked = true;
    if (uid) reportTrainingActivity("board_vision", uid);
    setRevealed(current.queue[current.index].targets.filter(square => !current.correct.includes(square)));
    setFeedback("Answers shown");
  }

  if (session) {
    // Finishing can clear the active ref before React renders the next route.
    const current = active.current;
    const entry = session.queue[session.index];
    const completed = correct.length === entry.targets.length;
    const instruction = visionInstruction(session.mode, entry.turn);
    const coachTone = feedback === "Not a target" ? "wrong" : revealed.length ? "revealed" : feedback ? "correct" : "neutral";
    // Describe only targets the player has found or explicitly revealed. The
    // timed rush retains its fast feedback and never exposes other targets.
    const explainedSquares = session.timed ? [] : revealed.length ? revealed : feedback === "Correct" || completed ? correct.slice(-1) : [];
    const explanation = explainedSquares.map(square => {
      const target = visionBoardSquares(entry.fen, "white").find(item => item.square === square);
      const piece = target?.label.split(", ")[1];
      if (!piece || piece === "empty") return "";
      return session.mode === "undefended"
        ? `The ${piece} on ${square} has no friendly defender.`
        : `The ${piece} on ${square} can be won in a direct exchange.`;
    }).filter(Boolean).join(" ");
    return <><article className="training-position vision-position">
      <VisionBoard entry={entry} correct={correct} wrong={wrong} revealed={revealed} locked={completed || revealed.length > 0} onSelect={select} settings={settings} />
      <div className="training-panel">
        <header className="training-prompt">
          <h1>{VISION_MODES[session.mode].label}</h1>
          <PracticeCoach theme={settings.coachTheme} tone={coachTone} heading={<h2>{instruction.title}</h2>}>
            <p className="cd-practice-coach-body">{instruction.hint}</p>
            <div className="cd-practice-coach-status" role="status">
              {feedback && <strong>{feedback}</strong>}
              {explanation && <span>{explanation}</span>}
            </div>
          </PracticeCoach>
          <div className="vision-session-meta"><span className={session.timed ? `training-timer${seconds <= 10 ? " is-low" : ""}` : undefined}>{session.timed ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : daily ? `Position ${session.index + 1}` : `Position ${session.index + 1}/${session.queue.length}`}</span><span>{session.timed ? `${visionRushScore(score)} points` : uid ? `Daily ${dailyCount}/${VISION_DAILY_TARGET}${verifiedLabel}` : `${score.solved} solved`}</span></div>
          {session.timed ? <div className="training-session-progress training-timed-progress" role="progressbar" aria-label="Time remaining" aria-valuemin={0} aria-valuemax={RUSH_SECONDS} aria-valuenow={seconds}><span style={{ width: `${seconds / RUSH_SECONDS * 100}%` }} /></div> :
            <div className="training-session-progress" role="progressbar" aria-label={daily ? "Daily objective progress" : "Session progress"} aria-valuemin={0} aria-valuemax={daily ? VISION_DAILY_TARGET : session.queue.length} aria-valuenow={daily ? dailyCount : session.index + Number(completed || revealed.length > 0)}><span style={{ width: `${daily ? dailyCount / VISION_DAILY_TARGET * 100 : (session.index + Number(completed || revealed.length > 0)) / session.queue.length * 100}%` }} /></div>}
          <p className="training-puzzle-count vision-found">{correct.length} / {entry.targets.length} found</p>
          <div className="training-target-progress" aria-label="Targets found" role="progressbar" aria-valuemin={0} aria-valuemax={entry.targets.length} aria-valuenow={correct.length}>
            {entry.targets.map((square, i) => <span key={square} className={i < correct.length ? "is-found" : ""} />)}
          </div>
        </header>
        <div className="training-controls vision-controls">
          <PracticeStats values={[["Correct", score.correct], ["Accuracy", visionAccuracy(score) + "%"], ["Streak", score.streak]]} />
          {current && (current.objectiveEarned || (dailyComplete && !current.dailyCompleteAtStart && score.solved > 0) || current.recommendationEarned) && <Link className="training-text-link" to="/training">✓ {current.recommendationEarned ? "Recommendation complete" : dailyComplete ? "Daily objective complete" : "Daily progress recorded"} · Back to Training</Link>}
          <div className="training-control-footer">
            {ordinaryDirect && <button type="button" className="training-action-secondary" onClick={() => setSettingsOpen(true)}>Session settings</button>}
            <div className="training-move-actions">
              <button className={revealed.length ? "training-next" : "training-action-secondary"} type="button" disabled={completed} onClick={revealed.length ? advance : skip}>{session.timed ? "Skip position" : revealed.length ? "Next position" : "Show targets"}</button>
              <button className="training-action-secondary" type="button" onClick={() => finish("Session finished")}>Finish session</button>
            </div>
          </div>
        </div>
      </div>
    </article>
      {settingsOpen && <VisionSessionSettings settings={settings} initial={{ mode: session.mode, timed: session.timed, shortPractice: session.shortPractice }} onClose={() => setSettingsOpen(false)}
        onApply={config => { setSettingsOpen(false); finish("Session finished", false); start(config); }} />}
    </>;
  }

  if (autoStart && (!summary || loading) && !error) return <div className="training-position training-loading">
    <div className="training-board-stage" aria-hidden="true"><span className="training-board-frame" /></div>
    <div className="training-panel"><h1>Board Vision</h1><p role="status">Loading positions…</p></div>
  </div>;

  return <section className="training-start vision-setup">
    {summary && <div className="vision-summary">
      <h2 ref={summaryHeading} tabIndex={-1}>{summary.reason}</h2>
      <div className="vision-stats"><div><strong>{summary.correct}</strong><small>Correct</small></div><div><strong>{visionAccuracy(summary)}%</strong><small>Accuracy</small></div><div><strong>{summary.solved}</strong><small>Solved</small></div></div>
      <p>Streak: {summary.bestStreak} · Skipped: {summary.skipped} · Time: {Math.floor(summary.elapsed / 60)}:{String(summary.elapsed % 60).padStart(2, "0")}</p>
      {summary.timed && <p>Rush score: {visionRushScore(summary)} points · Personal best: {summary.best} points</p>}
      {((summary.objectiveEarned || (dailyComplete && !summary.dailyCompleteAtStart && summary.solved > 0)) || summary.recommendationEarned) && <Link className="training-text-link" to="/training">✓ {summary.recommendationEarned ? "Recommendation complete" : dailyComplete ? "Daily objective complete" : "Daily progress recorded"} · Back to Training</Link>}
      {history && !(summary.objectiveEarned || (dailyComplete && !summary.dailyCompleteAtStart && summary.solved > 0) || summary.recommendationEarned) && <Link className="training-text-link" to="/training">Back to Training</Link>}
      {!summary.saved && <p role="alert">Your browser could not save this session.</p>}
    </div>}
    <h1>Board Vision</h1>
    <p>Train yourself to spot hanging pieces, undefended pieces and threats.</p>
    <form className="pattern-form vision-form" onSubmit={event => { event.preventDefault(); start(); }}>
      <fieldset className="vision-exercises" disabled={loading}>
        <legend className="vision-sr-only">Exercise</legend>
        {Object.entries(VISION_MODES).map(([key, value]) => <label key={key} className="vision-exercise-card">
          <input type="radio" name="vision-exercise" value={key} checked={mode === key} onChange={() => setMode(key)} />
          <span className="vision-card-content">
            <VisionPreview mode={key} settings={settings} />
            <strong>{value.label}</strong>
            <span className="vision-card-description">{VISION_PREVIEWS[key].description}</span>
          </span>
        </label>)}
      </fieldset>
      {daily ? <p className="vision-recommendation">Daily objective: {dailyCount}/{VISION_DAILY_TARGET} positions{verifiedLabel}</p> : <fieldset className="vision-session-options" disabled={loading}>
        <legend className="vision-sr-only">Session</legend>
        {[{ value: "short", label: "5 positions" }, { value: "practice", label: "20 positions" }, { value: "rush", label: "60 second rush" }].map(option => <label key={option.value}>
          <input type="radio" name="vision-session" value={option.value} checked={option.value === (timed ? "rush" : shortPractice ? "short" : "practice")} onChange={() => { setTimed(option.value === "rush"); setShortPractice(option.value === "short"); }} />
          <span>{option.label}</span>
        </label>)}
      </fieldset>}
      {recommendedMode && <p className="vision-recommendation">Recommended: {VISION_MODES[recommendedMode].label}</p>}
      {timed && <p className="vision-best">Best: {previous.best || 0} points · Streak: {previous.bestStreak || 0}</p>}
      <div className="pattern-actions"><button type="submit" disabled={loading}>{loading ? "Loading positions…" : "Start Board Vision"}</button></div>
    </form>
    {error && <p role="alert" className="pattern-load-error">Could not load positions. Try again.</p>}
  </section>;
}

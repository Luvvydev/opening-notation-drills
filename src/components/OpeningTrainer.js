import { reportTrainingActivity } from "../utils/trainingActivity";
import React, { Component } from "react";
import Chessboard from "chessboardjsx";
import { AnnotatedChessboard } from "./OnlineBoardAnnotations";
import * as ChessModule from "chess.js";
import { OPENING_SETS as CATALOG_OPENING_SETS } from "../openings/openingCatalog";
import { buildMoveFeedback } from "../openings/feedback";
import { useAuth } from "../auth/AuthProvider";
import TopNav from "./TopNav";
import SEO from "./SEO";
import { getRouteSeo, site } from "../seoRoutes";
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES } from "../theme/boardThemes";
import "./OpeningTrainer.css";
import { HintPieceMotion, HintMoveArrow } from "./HintMotion";
import { LiveEvaluationBar } from "./EvaluationBar";
import { submitPracticeProgression } from "../training/progressionClient";
import { recordDailyObjective } from "../training/dailyObjectives";
import { getStreakState, markLineCompletedTodayDetailed } from "../utils/streak";
import { getActivityDays, markActivityToday, touchActivityToday } from "../utils/activityDays";
import { X_SVG_DATA_URI, pickRandomLineId, countMovesForSide, countDoneMovesForSide, groupLines, detectCustomInputFormat, parseCustomLineInput, lineToSanText, lineToPgn, encodeSharedCustomLine, decodeSharedCustomLine, getLineStartFen } from "./openingTrainer/otUtils";
import { getOrderedLineIds } from "../utils/lineIndex";
import { pickNextPracticeLineId } from "./openingTrainer/practicePicker";
import { getOpeningPuzzleTagHints } from "./openingTrainer/openingPuzzleTags";
import { preparePuzzle, moveMatchesUci, getLegalTargets, getSquarePieceColor } from "./openingTrainer/puzzleUtils";
import { getCoachConfig } from "./openingTrainer/coachConfig";

import { loadProgress, saveProgress, loadLearnProgress, saveLearnProgress, loadSettings, saveSettings, loadCustomLines, saveCustomLines, deleteCustomLineById, makeCustomId, ensureOpening, getLineStats, isCompleted, ensureLearnOpening, getLearnLineStats, getOpeningPrestigeCount, getOpeningCompletionSummary, prestigeOpeningCourse } from "./openingTrainer/otStorage";
import OpeningTrainerCustomModal from "./openingTrainer/OpeningTrainerCustomModal";
import OpeningTrainerConfetti from "./openingTrainer/OpeningTrainerConfetti";
import { db } from "../firebase";
import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import { dayKeyFromDate, isoWeekKeyFromDate, monthKeyFromDate } from "../utils/periodKeys";
import { trackEvent } from "../utils/trackEvent";

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const OPENING_REPLY_DELAY_MS = 70;
const OPENING_MOVE_MOTION = {
  duration: 185,
  easing: "cubic-bezier(0.33, 0.04, 0.57, 1)",
  fill: "forwards"
};

class BoardErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // swallow; parent can remount via key
  }

  handleReload = () => {
    this.setState({ hasError: false });
    if (this.props.onReset) this.props.onReset();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="ot-board ot-board-error">
          <div className="ot-board-error-title">Board crashed</div>
          <button className="ot-button ot-button-small" onClick={this.handleReload}>Reload board</button>
        </div>
      );
    }
    return this.props.children;
  }
}



const OPENING_SETS = CATALOG_OPENING_SETS;

function toRomanNumeral(value) {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  if (!n) return "0";

  const table = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"]
  ];

  let remaining = n;
  let out = "";

  for (let i = 0; i < table.length; i += 1) {
    const [amount, label] = table[i];
    while (remaining >= amount) {
      out += label;
      remaining -= amount;
    }
  }

  return out || String(n);
}

// Free samples use fixed course line IDs, never a completion quota.
const DEMO_OPENING_KEY = "london";
const FREE_SAMPLE_OPENINGS = new Set(["london", "sicilian"]);
const FREE_SAMPLE_LINES = 5;


function pickDefaultLearnLineId(openingKey, lines, preferredId = null) {
  const safeLines = Array.isArray(lines) ? lines.filter(Boolean) : [];
  if (!safeLines.length) return "";

  if (preferredId && safeLines.find((line) => line && line.id === preferredId)) {
    return String(preferredId);
  }

  const orderedIds = getOrderedLineIds(openingKey) || [];
  for (let i = 0; i < orderedIds.length; i += 1) {
    const candidateId = String(orderedIds[i] || "");
    if (candidateId && safeLines.find((line) => line && line.id === candidateId)) {
      return candidateId;
    }
  }

  return safeLines[0] && safeLines[0].id ? String(safeLines[0].id) : "";
}

function getOrderedLineIdsForLines(openingKey, lines) {
  const safeLines = Array.isArray(lines) ? lines.filter(Boolean) : [];
  if (!safeLines.length) return [];

  const lineIds = safeLines.map((line) => String(line.id || "")).filter(Boolean);
  const available = new Set(lineIds);
  const orderedRaw = getOrderedLineIds(openingKey) || [];
  const seen = new Set();
  const ordered = [];

  for (let i = 0; i < orderedRaw.length; i += 1) {
    const candidateId = String(orderedRaw[i] || "");
    if (!candidateId || !available.has(candidateId) || seen.has(candidateId)) continue;
    ordered.push(candidateId);
    seen.add(candidateId);
  }

  for (let i = 0; i < lineIds.length; i += 1) {
    const candidateId = lineIds[i];
    if (!candidateId || seen.has(candidateId)) continue;
    ordered.push(candidateId);
    seen.add(candidateId);
  }

  return ordered;
}

function getLineNumberForLines(openingKey, lines, lineId) {
  const ids = getOrderedLineIdsForLines(openingKey, lines);
  const targetId = String(lineId || "");
  if (!targetId || !ids.length) return null;
  const idx = ids.indexOf(targetId);
  return idx >= 0 ? idx + 1 : null;
}

function getLearnDiscoveredCountForLines(openingKey, lines, learnProgress) {
  const ids = getOrderedLineIdsForLines(openingKey, lines);
  if (!ids.length) return 0;

  let count = 0;
  for (let i = 0; i < ids.length; i += 1) {
    const stats = getLearnLineStats(learnProgress, openingKey, ids[i]);
    if ((Number(stats && stats.timesClean) || 0) >= 1) count += 1;
  }
  return count;
}

function pickNextOrderedLearnLineId({ openingKey, lines, learnProgress, currentLineId = null, advancePastCurrent = false, preferredId = null }) {
  const ids = getOrderedLineIdsForLines(openingKey, lines);
  if (!ids.length) return "";

  const preferred = String(preferredId || "");
  if (preferred && ids.includes(preferred)) return preferred;

  const currentId = String(currentLineId || "");
  const currentIdx = currentId ? ids.indexOf(currentId) : -1;

  if (advancePastCurrent && currentIdx >= 0) {
    for (let i = currentIdx + 1; i < ids.length; i += 1) {
      const stats = getLearnLineStats(learnProgress, openingKey, ids[i]);
      if ((Number(stats && stats.timesClean) || 0) < 1) return ids[i];
    }
    for (let i = 0; i < currentIdx; i += 1) {
      const stats = getLearnLineStats(learnProgress, openingKey, ids[i]);
      if ((Number(stats && stats.timesClean) || 0) < 1) return ids[i];
    }
  }

  for (let i = 0; i < ids.length; i += 1) {
    const stats = getLearnLineStats(learnProgress, openingKey, ids[i]);
    if ((Number(stats && stats.timesClean) || 0) < 1) return ids[i];
  }

  if (currentIdx >= 0) return ids[currentIdx];
  return ids[0];
}

function shouldStartLearnFromIntro(openingKey, lines, progress, learnProgress) {
  const safeLines = Array.isArray(lines) ? lines.filter(Boolean) : [];
  if (!safeLines.length) return true;

  const progressLines = (progress && progress.lines && progress.lines[openingKey]) || {};
  const learnLines =
    (learnProgress &&
      learnProgress.openings &&
      learnProgress.openings[openingKey] &&
      learnProgress.openings[openingKey].lines) ||
    {};

  for (let i = 0; i < safeLines.length; i += 1) {
    const line = safeLines[i];
    const lineId = String((line && line.id) || "");
    if (!lineId) continue;

    const practiceStats = progressLines[lineId] || {};
    const learnStats = learnLines[lineId] || {};

    const hasPracticeProgress =
      (Number(practiceStats.timesSeen) || 0) > 0 ||
      (Number(practiceStats.timesCompleted) || 0) > 0 ||
      (Number(practiceStats.timesClean) || 0) > 0 ||
      (Number(practiceStats.timesFailed) || 0) > 0;

    const hasLearnProgress =
      (Number(learnStats.timesSeen) || 0) > 0 ||
      (Number(learnStats.timesCompleted) || 0) > 0 ||
      (Number(learnStats.timesClean) || 0) > 0 ||
      (Number(learnStats.timesFailed) || 0) > 0;

    if (hasPracticeProgress || hasLearnProgress) return false;
  }

  return true;
}

function normalizeFenKey(fen) {
  const raw = String(fen || "").trim();
  if (!raw || raw === "start") return "start";
  const parts = raw.split(/\s+/);
  return parts.slice(0, 4).join(" ");
}

function findTranspositionMatch({ lines, fen, minStepIndex, preferredLineId }) {
  const safeLines = Array.isArray(lines) ? lines.filter(Boolean) : [];
  if (!safeLines.length) return null;

  const targetFenKey = normalizeFenKey(fen);
  if (!targetFenKey || targetFenKey === "start") return null;

  const safeMinStepIndex = Math.max(0, Number(minStepIndex) || 0);
  const preferredId = preferredLineId ? String(preferredLineId) : "";
  let best = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let lineIdx = 0; lineIdx < safeLines.length; lineIdx += 1) {
    const line = safeLines[lineIdx];
    const moves = Array.isArray(line && line.moves) ? line.moves : [];
    if (!moves.length || !line || !line.id) continue;

    const startFen = getLineStartFen(line);
    const game = startFen && startFen !== "start" ? new Chess(startFen) : new Chess();

    for (let moveIdx = 0; moveIdx < moves.length; moveIdx += 1) {
      const applied = game.move(moves[moveIdx], { sloppy: true });
      if (!applied) break;

      const nextStepIndex = moveIdx + 1;
      if (nextStepIndex < safeMinStepIndex) continue;
      if (normalizeFenKey(game.fen()) !== targetFenKey) continue;

      const sameLinePenalty = preferredId && String(line.id) === preferredId ? 0 : 1000;
      const stepDistance = Math.max(0, nextStepIndex - safeMinStepIndex);
      const score = sameLinePenalty + stepDistance;

      if (score < bestScore) {
        best = {
          lineId: String(line.id),
          stepIndex: nextStepIndex,
          matchedMoveIndex: moveIdx,
          matchedSan: moves[moveIdx]
        };
        bestScore = score;
      }

      if (score === 0) return best;
      break;
    }
  }

  return best;
}

class OpeningTrainer extends Component {
  constructor(props) {
    super(props);

    this._openCustomOnMount = false;
    this.game = new Chess();

    this._settingsAnchorEl = null;
    this._linePickerAnchorEl = null;
    let firstSetKey = "london";
    let sharedCustomLine = null;
    let demoMode = false;
    try {
      const search = (props && props.location && props.location.search) || "";
      const params = new URLSearchParams(search);
      
      this._openCustomOnMount = params.get("custom") === "1";
      demoMode = params.get("demo") === "1";
      const fromHome = params.get("opening");
      if (demoMode && OPENING_SETS[DEMO_OPENING_KEY]) firstSetKey = DEMO_OPENING_KEY;
      else if (fromHome && OPENING_SETS[fromHome]) firstSetKey = fromHome;
      sharedCustomLine = decodeSharedCustomLine(params.get("customRep"), firstSetKey);
      if (sharedCustomLine && sharedCustomLine.openingKey && OPENING_SETS[sharedCustomLine.openingKey]) firstSetKey = sharedCustomLine.openingKey;
    } catch (_) {
      // ignore
    }

    const initialIsMobile = (() => {
      try {
        return typeof window !== "undefined" && window.innerWidth <= (this._mobileBreakpointPx || 560);
      } catch (_) {
        return false;
      }
    })();

    const firstLinesBuiltIn = OPENING_SETS[firstSetKey].lines;
    const customAll = loadCustomLines();
    if (sharedCustomLine && !customAll.find((l) => l && l.id === sharedCustomLine.id)) customAll.push(sharedCustomLine);
    const customForFirst = customAll.filter((l) => l && l.openingKey === firstSetKey);
    const firstLines = firstLinesBuiltIn.concat(customForFirst);

    this._openingBoardRef = React.createRef();
    this._openingMoveAnimations = null;
    this._openingReplyTimer = null;
    this._autoNextTimer = null;
    this._confettiTimer = null;
    this._puzzleWrongTimer = null;
    this._puzzleMoveRun = 0;
    this._streakToastTimer = null;
    this._shareStatusTimer = null;
    this._transpositionNoticeTimer = null;

    const progress = loadProgress();
    const learnProgress = loadLearnProgress();
    const settings = loadSettings(DEFAULT_THEME);
    const shouldStartFromIntro = !demoMode && !sharedCustomLine && shouldStartLearnFromIntro(firstSetKey, firstLines, progress, learnProgress);
    let firstId = demoMode
      ? pickDefaultLearnLineId(firstSetKey, firstLines)
      : sharedCustomLine
        ? pickDefaultLearnLineId(firstSetKey, firstLines, sharedCustomLine.id)
        : shouldStartFromIntro
          ? pickDefaultLearnLineId(firstSetKey, firstLines)
          : pickNextOrderedLearnLineId({
              openingKey: firstSetKey,
              lines: firstLines,
              learnProgress
            });

    const requested = new URLSearchParams((props.location && props.location.search) || "");
    const requestedMode = requested.get("mode");
    const sampleIds = getOrderedLineIdsForLines(firstSetKey, firstLinesBuiltIn).slice(0, FREE_SAMPLE_LINES);
    const requestedLine = firstLines.find((line) => line.id === requested.get("line"));
    const initialMode = !demoMode && ["practice", "drill"].includes(requestedMode)
      && (props.membershipActive || FREE_SAMPLE_OPENINGS.has(firstSetKey)) ? requestedMode : "learn";
    if (initialMode !== "learn") {
      firstId = requestedLine && (props.membershipActive || sampleIds.includes(requestedLine.id))
        ? requestedLine.id : props.membershipActive ? firstId : sampleIds[0];
    }

    const drillStats = this.loadDrillStats();

    this.state = {
      openingKey: firstSetKey,
      lineId: firstId,
      demoMode: demoMode,
      sessionLineId: null,
      practiceForceRepeat: false,
      prevPracticeLineId: null,
      prevLearnLineId: null,
      learnRecentLineIds: [],
      linePicker: requestedLine && initialMode !== "learn" ? firstId : "random",
      gameMode: initialMode,
      modePanelVisible: !demoMode,
      userHasPlayedThisLine: false,
      helpUsed: false,
      drillStreak: 0,
      drillBestAllTime: (drillStats && drillStats.bestAllTime) || 0,
      drillRunDead: false,
      fen: "start",
      boardRenderToken: 0,
      stepIndex: 0,
      mistakeUnlocked: false,
      lastMistake: null,
      lastMoveFeedback: null,
      feedbackExpanded: false,
      completed: false,
      confettiActive: false,
      wrongAttempt: null,
      wrongAttemptCount: 0,
      progress: progress,
      learnProgress: learnProgress,
      learnStartFromIntroPending: shouldStartFromIntro,
      learnForceRepeat: false,
      showHint: false,
      settingsOpen: false,
      lineMenuOpen: false,
      settings: settings,
      transpositionNotice: null,
      customLines: customAll,
      customModalOpen: false,
      customName: "",
      customMovesText: "",
      customError: "",
      customDetectedFormat: "empty",
      shareStatus: "",
      shareStatusError: false,
      viewing: false,
      viewIndex: 0,
      viewFen: "start",
      hintFromSquare: null,
      hintToSquare: null,
      solveArmed: false,
      selectedSquare: null,
      coachHighlight: null,
      legalTargets: [],
      streakToastOpen: false,
      streakToastText: "",
      lastMove: null, // { from, to }
      memberGateOpen: false,
      memberGateMode: "",
      isMobile: initialIsMobile,
      mobileBoardSize: null,
      boardSize: 500,
      trainingBoardMaxSize: null,
      mobileHeaderMenu: null,
      learnRewardPending: false,
      learnNextReady: false,
      feedbackPreview: null,
      feedbackPreviewPosition: "before",
      prestigeJustUnlocked: false,
      puzzlePackSize: 0,
      puzzleDataState: "",
      puzzleIndex: 0,
      puzzleRawId: "",
      puzzleSource: "",
      puzzleRating: 0,
      puzzleThemes: [],
      puzzleFen: "start",
      puzzlePlayerColor: "w",
      puzzleSolution: [],
      puzzleMoveIndex: 0,
      puzzleSolved: false,
      puzzleStatus: "",
      puzzleMistakes: 0,
      puzzleWrongAttempt: null,
      puzzleLastMove: null,
      puzzleMovePending: false,
      puzzleSelectedSquare: null,
      puzzleLegalTargets: [],
      puzzleHintArmed: false,
      puzzleBoardMaxSize: null
    
    };
    this._handleResize = () => {
      const size = this.computeBoardSize();
      // avoid setState storms during resize
      if (size && size !== this.state.boardSize) {
        this.setState({ boardSize: size });
      }
      this.measureTrainingBoard();
      this.measurePuzzleBoard();
    };

    // set an initial deterministic board size (prevents chessboardjsx internal null coord map)
    this.state.boardSize = this.computeBoardSize();
    
    // Mobile layout measurement refs (used only when isMobile)
    this._mobileTopbarRef = React.createRef();
    this._mobilePillsRef = React.createRef();
    this._mobileCoachRef = React.createRef();
    this._mobileDockRef = React.createRef();
this._countedSeenForRun = false;

    const base = "";
    this.sfx = {
      capture: new Audio(base + "/sounds/capture.mp3"),
      check: new Audio(base + "/sounds/move-check.mp3"),
      promote: new Audio(base + "/sounds/promote.mp3"),
      illegal: new Audio(base + "/sounds/illegal.mp3"),
      moveSelf: new Audio(base + "/sounds/move-self.mp3"),
      moveOpponent: new Audio(base + "/sounds/move-opponent.mp3")
    };

    Object.values(this.sfx).forEach((a) => {
      if (!a) return;
      a.preload = "auto";
      a.volume = 0.55;
    });
  }

  _backfillActivityFromStreak = () => {
    // Heatmap uses activity_days, streak uses daily_streak.
    // Older users may have streak data but no activity history, so backfill 1 square.
    try {
      const s = getStreakState();
      const last = s && s.lastCompletedDate ? String(s.lastCompletedDate) : "";
      if (!last) return;

      const days = getActivityDays();
      if (days && Object.prototype.hasOwnProperty.call(days, last)) return;

      const next = { ...(days || {}) };
      next[last] = Math.max(1, Number(next[last]) || 0);

      try {
        window.localStorage.setItem("chessdrills.activity_days.v1", JSON.stringify(next));
      } catch (_) {}

      try {
        window.dispatchEvent(new Event("activity:updated"));
      } catch (_) {}
    } catch (_) {
      // ignore
    }
  };


  isOpeningLocked = (openingKey) => {
    const set = OPENING_SETS[openingKey];
    if (!set) return false;

    // "New" openings are gated behind a free account signup.
    if (set.access === "signup" && !this.props.user) return true;

    // Member-only openings.
    if (set.access === "member" && !this.props.isMember) return true;

    // Time-based early access for members.
    if (set.earlyAccessUntil && !this.props.isMember) {
      try {
        const until = new Date(set.earlyAccessUntil);
        if (!Number.isNaN(until.getTime()) && Date.now() < until.getTime()) return true;
      } catch (_) {}
    }

    return false;
  };

  maybeRedirectForLockedOpening = (openingKey) => {
    if (this.props.authLoading) return false;
    if (!this.isOpeningLocked(openingKey)) return false;

    const set = OPENING_SETS[openingKey];
    const pathname = this.props && this.props.location ? this.props.location.pathname : "/openings";
    const search = this.props && this.props.location ? this.props.location.search : "";
    const from = `${pathname}${search}`;

    const reason = set && set.access === "member" ? "member_opening" : "new_opening";

    // Account required gates to signup, membership gates to About upgrade.
    if (set && set.access === "signup" && !this.props.user) {
      if (this.props && this.props.history && this.props.history.replace) {
        this.props.history.replace({
          pathname: "/signup",
          state: { from, reason }
        });
      }
      return true;
    }

    if (this.props && this.props.history && this.props.history.replace) {
      this.props.history.replace({
        pathname: "/about",
        state: { from, reason }
      });
    }

    return true;
  };

  canTrainOpening = () => {
    return !!this.props.membershipActive || FREE_SAMPLE_OPENINGS.has(this.state.openingKey);
  };

  enforceLearnGate = () => {
    if (this.props.authLoading || this.state.demoMode) return false;
    const mode = this.state.gameMode || "learn";
    if ((mode === "practice" || mode === "drill") && !this.canTrainOpening()) {
      this.setState({ gameMode: "learn", memberGateOpen: true, memberGateMode: mode }, () => this.resetLine(false));
      return true;
    }
    return false;
  };

  computeBoardSize = () => {
    try {
      const viewportWidth = (window && window.innerWidth) ? window.innerWidth : 360;
      const workspace = document.querySelector(".workspace-main");
      const vw = (workspace && workspace.clientWidth) || viewportWidth;
      const usable = Math.max(260, vw - 100);
      if (viewportWidth < 550) return usable;
      if (viewportWidth <= 1100) return Math.min(500, usable);

      // Match Game Review's desktop sizing while leaving room for the trainer panel.
      // The desktop board card also caps this preferred size to its content width.
      const viewportHeight = Number(window.innerHeight) || 800;
      const reviewPanelWidth = viewportWidth >= 1700 ? 490 : viewportWidth >= 1500 ? 460 : 380;
      const desktopSpace = Math.min(vw - reviewPanelWidth - 82, viewportWidth - 520);
      return Math.max(260, Math.floor(Math.min(viewportHeight - 175, desktopSpace))) + 28;
    } catch (_) {
      return 500;
    }
  };

  componentDidMount() {
    this._puzzleUnmounted = false;
    // keep chessboard width deterministic across renders
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this._handleResize);
    }

    window.addEventListener("mousedown", this.onWindowClick);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("resize", this._onResizeMobileLayout);
    this._onResizeMobileLayout();
    if (this.maybeRedirectForLockedOpening(this.state.openingKey)) return;
    if (this.enforceLearnGate()) return;
    this._backfillActivityFromStreak();
    this.resetLine(false);
    if ((this.state.gameMode || "learn") === "puzzles") this.loadPuzzleForOpening(this.state.openingKey, { resetIndex: true });
  
    if (this._openCustomOnMount) {
      this._openCustomOnMount = false;
      this.openCustomModal();
    }
}

  
  componentDidUpdate(prevProps, prevState) {
    if (prevState.gameMode === "puzzles" && (this.state.gameMode !== "puzzles" || prevState.openingKey !== this.state.openingKey)) {
      this.cancelPuzzlePlayback();
      if (this.state.gameMode !== "puzzles" && (this.state.confettiActive || this.state.puzzleMovePending || this.state.puzzleWrongAttempt)) {
        this.setState({ confettiActive: false, puzzleMovePending: false, puzzleWrongAttempt: null });
      }
    }
    if (prevState.openingKey !== this.state.openingKey ||
        prevState.lineId !== this.state.lineId ||
        prevState.gameMode !== this.state.gameMode) {
      this.cancelOpeningMoveMotion();
    }

    if (this.state.feedbackPreview && (
      prevState.lastMoveFeedback !== this.state.lastMoveFeedback ||
      prevState.fen !== this.state.fen ||
      this.state.viewing ||
      prevState.gameMode !== this.state.gameMode
    )) {
      this.closeFeedbackPreview();
    }

    if (prevProps.membershipActive && !this.props.membershipActive && this.state.gameMode !== "learn") {
      this.setState({ gameMode: "learn", linePicker: "random" }, () => this.resetLine(false));
      return;
    }
    if (prevProps.authLoading && !this.props.authLoading) {
      this.maybeRedirectForLockedOpening(this.state.openingKey);
    }

    if (!this.props.authLoading) {
      if (this.enforceLearnGate()) return;
    }

    if (prevState.gameMode !== this.state.gameMode) {
      if (this.enforceLearnGate()) return;
      if (this.state.gameMode === "puzzles") {
        this.loadPuzzleForOpening(this.state.openingKey, { resetIndex: true });
      }
    }

    if (prevState.openingKey !== this.state.openingKey) {
      this.maybeRedirectForLockedOpening(this.state.openingKey);
      if ((this.state.gameMode || "learn") === "puzzles") {
        this.loadPuzzleForOpening(this.state.openingKey, { resetIndex: true });
      }
    }

    if (this.state.coachHighlight) {
      const coachContextChanged =
        prevState.openingKey !== this.state.openingKey ||
        prevState.lineId !== this.state.lineId ||
        prevState.gameMode !== this.state.gameMode ||
        prevState.stepIndex !== this.state.stepIndex ||
        prevState.fen !== this.state.fen ||
        prevState.viewFen !== this.state.viewFen ||
        prevState.viewing !== this.state.viewing ||
        prevState.boardRenderToken !== this.state.boardRenderToken;

      if (coachContextChanged) {
        this.setState({ coachHighlight: null });
        return;
      }
    }
 
    // Mobile board sizing depends on actual rendered heights (coach text can change as you advance).
    if (this.state.isMobile) {
      const lineChanged = prevState.lineId !== this.state.lineId;
      const stepChanged = prevState.stepIndex !== this.state.stepIndex;
      const menuChanged = prevState.mobileHeaderMenu !== this.state.mobileHeaderMenu;
      if (lineChanged || stepChanged || menuChanged) {
        try {
          window.requestAnimationFrame(() => this._onResizeMobileLayout());
        } catch (_) {
          // ignore
        }
      }
    }

  }

componentWillUnmount() {
    this._puzzleLoadRequest = (this._puzzleLoadRequest || 0) + 1;
    this._puzzleUnmounted = true;
    this.cancelPuzzlePlayback();
    this.cancelOpeningMoveMotion();
    this.clearFeedbackPreviewTimers();

    if (typeof window !== "undefined" && this._handleResize) {
      window.removeEventListener("resize", this._handleResize);
    }

    if (this._autoNextTimer) clearTimeout(this._autoNextTimer);
    if (this._confettiTimer) clearTimeout(this._confettiTimer);
    if (this._streakToastTimer) clearTimeout(this._streakToastTimer);
    if (this._shareStatusTimer) clearTimeout(this._shareStatusTimer);
    if (this._transpositionNoticeTimer) clearTimeout(this._transpositionNoticeTimer);
    window.removeEventListener("mousedown", this.onWindowClick);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("resize", this._onResizeMobileLayout);
  }

  _mobileBreakpointPx = 560;

  _isMobileViewport = () => {
    try {
      return typeof window !== "undefined" && window.innerWidth <= this._mobileBreakpointPx;
    } catch (_) {
      return false;
    }
  };

  _computeMobileBoardSize = () => {
    try {
      if (typeof window === "undefined") return null;

      const w = Number(window.innerWidth) || 0;
      const h = Number(window.innerHeight) || 0;

      // Measure real rendered heights so the board can take the remaining space.
      const getH = (ref) => {
        try {
          const el = ref && ref.current;
          if (!el) return 0;
          const r = el.getBoundingClientRect();
          return Math.ceil(r.height || 0);
        } catch (_) {
          return 0;
        }
      };

      const topbarH = getH(this._mobileTopbarRef);
      const pillsH = getH(this._mobilePillsRef);
      const coachH = getH(this._mobileCoachRef);
      const dockH = getH(this._mobileDockRef) || 56;

      // Keep a little slack for borders and iOS safe areas.
      const safety = 10 + (typeof window !== "undefined" ? 0 : 0);

      const workspaceHeader = document.querySelector(".workspace-header");
      const workspaceHeaderH = workspaceHeader ? Math.ceil(workspaceHeader.getBoundingClientRect().height) : 0;
      const availH = Math.max(0, h - workspaceHeaderH - topbarH - pillsH - coachH - dockH - safety);
      const stageSidePad = 20; // matches .ot-mobile-stage padding: 0 10px
      const boardPad = 6; // prevents piece clipping against rounded containers
      const availW = Math.max(0, w - stageSidePad - boardPad * 2);
      const availH2 = Math.max(0, availH - boardPad * 2);

      const size = Math.floor(Math.max(0, Math.min(availW, availH2)));
      if (!size) return null;

      return size;
    } catch (_) {
      return null;
    }
  };

  _onResizeMobileLayout = () => {
    const isMobile = this._isMobileViewport();
    const mobileBoardSize = isMobile ? this._computeMobileBoardSize() : null;

    if (this.state.isMobile === isMobile && this.state.mobileBoardSize === mobileBoardSize) return;

    this.setState({ isMobile, mobileBoardSize });
  };

  onWindowClick = (e) => {
    if (!this.state.settingsOpen && !this.state.lineMenuOpen && !this.state.mobileHeaderMenu) return;

    let t = e && e.target;

    // On some mobile browsers the target can be a Text node, which breaks closest().
    if (t && t.nodeType === 3) t = t.parentElement;

    // Clicking pill buttons should not auto-close (otherwise open then instantly close).
    try {
      if (t && t.closest && (t.closest(".ot-pill-btn") || t.closest(".ot-mobile-pill-btn"))) return;
    } catch (_) {}

    // Clicking inside the mobile header menu should not auto-close it.
    try {
      if (t && t.closest && t.closest(".ot-mobile-menu")) return;
    } catch (_) {}

    if (this._settingsAnchorEl && t && this._settingsAnchorEl.contains(t)) return;
    if (this._linePickerAnchorEl && t && this._linePickerAnchorEl.contains(t)) return;
    if (this._desktopMenuEl && t && this._desktopMenuEl.contains(t)) return;

    this.setState({ settingsOpen: false, lineMenuOpen: false, mobileHeaderMenu: null });
  };

  onKeyDown = (e) => {
    const t = e && e.target;
    const tag = t && t.tagName;
    const editable = t && t.isContentEditable;

    if (editable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    const key = e.key;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (this.state.gameMode === "puzzles") {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "Left", "Right", "Up", " ", "Spacebar"].includes(key) || e.code === "Space") {
        e.preventDefault();
        if (e.repeat) return;
        if (key === "ArrowLeft" || key === "Left") this.prevPuzzle();
        else if (key === "ArrowRight" || key === "Right") this.nextPuzzle();
        else if (key === "ArrowUp" || key === "Up") this.retryPuzzle();
        else this.onPuzzleHintOrSolve();
      }
      return;
    }

    if (key === "ArrowUp" || key === "Up") {
      e.preventDefault();
      this.viewLive();
      return;
    }

    if (key === "ArrowLeft" || key === "Left") {
      e.preventDefault();
      this.viewBack();
      return;
    }

    if (key === "ArrowRight" || key === "Right") {
      e.preventDefault();
      this.viewForward();
      return;
    }

    const isSpace = e.code === "Space" || key === " " || key === "Spacebar";
    if (isSpace) {
      if (e.repeat) return;
      e.preventDefault();

      if (this.state.solveArmed) {
        this.playMoveForMe();
      } else {
        this.onHint();
      }
    }
  };


  getOpeningSet = () => {
    return OPENING_SETS[this.state.openingKey] || OPENING_SETS.london;
  };
openCustomModal = () => {
  this.setState({
    customModalOpen: true,
    customName: "",
    customMovesText: "",
    customError: "",
    customDetectedFormat: "empty"
  });
};

closeCustomModal = () => {
  this.setState({ customModalOpen: false, customError: "", customDetectedFormat: "empty" });
};

setCustomMovesText = (value) => {
  this.setState({
    customMovesText: value,
    customDetectedFormat: detectCustomInputFormat(value),
    customError: ""
  });
};

setShareStatus = (message, isError) => {
  if (this._shareStatusTimer) clearTimeout(this._shareStatusTimer);
  this.setState({ shareStatus: message || "", shareStatusError: !!isError });
  if (!message) return;
  this._shareStatusTimer = setTimeout(() => {
    this.setState({ shareStatus: "", shareStatusError: false });
  }, 2400);
};

clearTranspositionNotice = () => {
  if (this._transpositionNoticeTimer) clearTimeout(this._transpositionNoticeTimer);
  this._transpositionNoticeTimer = null;
  this.setState({ transpositionNotice: null });
};

showTranspositionNotice = (notice) => {
  if (this._transpositionNoticeTimer) clearTimeout(this._transpositionNoticeTimer);
  this.setState({ transpositionNotice: notice || null });
  if (!notice) {
    this._transpositionNoticeTimer = null;
    return;
  }
  this._transpositionNoticeTimer = setTimeout(() => {
    this._transpositionNoticeTimer = null;
    this.setState({ transpositionNotice: null });
  }, 3200);
};

copyTextToClipboard = async (text, successMessage) => {
  const value = String(text || "");
  if (!value) {
    this.setShareStatus("Nothing to copy.", true);
    return;
  }

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "readonly");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.focus();
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
    }
    this.setShareStatus(successMessage || "Copied.", false);
  } catch (_) {
    this.setShareStatus("Copy failed.", true);
  }
};

getShareUrlForLine = (line) => {
  if (!line) return "";
  const encoded = encodeSharedCustomLine(line, this.state.openingKey);
  if (!encoded) return "";
  const origin = window.location.origin || "";
  const base = "";
  const path = `${base}/openings`;
  return `${origin}${path}?opening=${encodeURIComponent(this.state.openingKey)}&customRep=${encodeURIComponent(encoded)}`;
};

copySanText = () => {
  this.copyTextToClipboard(lineToSanText(this.getLine()), "SAN copied.");
};

copyPgnText = () => {
  this.copyTextToClipboard(lineToPgn(this.getLine()), "PGN copied.");
};

copyFenText = () => {
  const fen = this.state.viewing ? this.state.viewFen : this.state.fen;
  this.copyTextToClipboard(fen || "", "FEN copied.");
};

shareCurrentRep = async () => {
  const line = this.getLine();
  const shareUrl = this.getShareUrlForLine(line);
  if (!shareUrl) {
    this.setShareStatus("Share link unavailable.", true);
    return;
  }

  try {
    if (navigator.share) {
      await navigator.share({
        title: line.name || "ChessDrills rep",
        text: line.name || "ChessDrills rep",
        url: shareUrl
      });
      this.setShareStatus("Share ready.", false);
      return;
    }
  } catch (_) {
    // fall through
  }

  this.copyTextToClipboard(shareUrl, "Share link copied.");
};

isCurrentLineCustom = () => {
  const lineId = String(this.state.lineId || "");
  if (!lineId) return false;
  return (this.state.customLines || []).some((line) => line && String(line.id || "") === lineId);
};

deleteCurrentCustomRep = () => {
  const line = this.getLine();
  if (!line || !this.isCurrentLineCustom()) return;

  const lineName = String(line.name || "this custom rep");
  const confirmed = window.confirm(`Delete "${lineName}"?`);
  if (!confirmed) return;

  const nextCustomLines = deleteCustomLineById(line.id);
  const remainingForOpening = nextCustomLines.filter((entry) => entry && entry.openingKey === this.state.openingKey);
  const builtInLines = ((this.getOpeningSet() || {}).lines || []).slice();
  const nextLines = builtInLines.concat(remainingForOpening);
  const fallbackLineId = pickRandomLineId(nextLines, line.id) || (nextLines[0] ? nextLines[0].id : "");
  const nextPicker = fallbackLineId || "random";

  this.setState({
    customLines: nextCustomLines,
    settingsOpen: false,
    lineMenuOpen: false,
    shareStatus: "",
    shareStatusError: false,
    lineId: fallbackLineId,
    linePicker: nextPicker,
    sessionLineId: null,
    practiceForceRepeat: false,
    learnForceRepeat: false,
    prevPracticeLineId: null,
    prevLearnLineId: null,
    learnRecentLineIds: []
  }, () => {
    if (fallbackLineId) this.resetLine(false);
  });
};

saveCustomModal = () => {
  const openingKey = this.state.openingKey;
  const nameRaw = String(this.state.customName || "").trim();
  const parsed = parseCustomLineInput(this.state.customMovesText);

  if (!parsed.ok) {
    this.setState({ customError: parsed.error || "Could not parse that input." });
    return;
  }

  const name = nameRaw || (parsed.format === "fen" ? "My saved position" : `My rep (${parsed.moves.length} moves)`);
  const nextLine = {
    id: makeCustomId(),
    openingKey: openingKey,
    category: "My Reps",
    name: name,
    description: "",
    moves: parsed.moves,
    explanations: parsed.moves.map(() => ""),
    sourceType: parsed.format
  };

  if (parsed.startFen) nextLine.startFen = parsed.startFen;
  if (parsed.sourcePgn) nextLine.sourcePgn = parsed.sourcePgn;

  const existing = (this.state.customLines || []).slice();
  const next = existing.concat([nextLine]);
  saveCustomLines(next);

  this.setState(
    {
      customLines: next,
      customModalOpen: false,
      customError: "",
      customDetectedFormat: "empty",
      linePicker: nextLine.id,
      lineId: nextLine.id,
      lineMenuOpen: false
    },
    () => this.resetLine(false)
  );
};


  getLines = () => {
    const set = this.getOpeningSet();
    const builtIn = (set && set.lines) || [];

    const openingKey = this.state.openingKey;
    const customAll = this.state.customLines || [];
    const customForOpening = customAll.filter((l) => l && l.openingKey === openingKey);

    if (!this.props.membershipActive && (this.state.gameMode === "practice" || this.state.gameMode === "drill")) {
      const ids = getOrderedLineIdsForLines(openingKey, builtIn).slice(0, FREE_SAMPLE_LINES);
      return FREE_SAMPLE_OPENINGS.has(openingKey) ? ids.map((id) => builtIn.find((line) => line.id === id)).filter(Boolean) : [];
    }
    return builtIn.concat(customForOpening);
  };

  getPlayerColor = () => {
    const set = this.getOpeningSet();
    return (set && set.playerColor) || "w";
  };

  getLine = () => {
    const lines = this.getLines();
    return lines.find((l) => l.id === this.state.lineId) || lines[0];
  };

  getTranspositionMatchForFen = (fen, minStepIndex) => {
    const currentLine = this.getLine();
    return findTranspositionMatch({
      lines: this.getLines(),
      fen,
      minStepIndex,
      preferredLineId: currentLine && currentLine.id ? currentLine.id : this.state.lineId
    });
  };

  getHintFromSquare = (expectedSan) => {
    if (!expectedSan) return null;

    try {
      const fen = this.state.fen;
      const g = !fen || fen === "start" ? new Chess() : new Chess(fen);
      const mv = g.move(expectedSan, { sloppy: true });
      if (!mv) return null;
      return mv.from || null;
    } catch (_) {
      return null;
    }
  };

  onHint = () => {
    if (this.state.completed || this._openingMoveAnimations) return;
    if (this.state.gameMode === "drill") return;

    const line = this.getLine();
    if (!line) return;

    const expected = line.moves[this.state.stepIndex];
    if (!expected) return;

    const mode = this.state.gameMode || "learn";
    if (mode === "drill") return;

    const playerColor = this.getPlayerColor();
    if (this.game.turn() !== playerColor) return;

    const hintPreview = this.getExpectedMovePreview(expected);

    this.setState({
      showHint: true,
      solveArmed: true,
      hintFromSquare: hintPreview && hintPreview.from ? hintPreview.from : this.getHintFromSquare(expected),
      hintToSquare: hintPreview && hintPreview.to ? hintPreview.to : null,
      helpUsed: true
    });
  };

  playMoveForMe = () => {
    if (this.state.completed || this._openingMoveAnimations) return;

    const line = this.getLine();
    if (!line) return;

    const playerColor = this.getPlayerColor();
    if (this.game.turn() !== playerColor) return;

    const expected = line.moves[this.state.stepIndex];
    if (!expected) return;

    const mode = this.state.gameMode || "learn";
    if (mode === "drill") return;

    if (this.state.viewing) this.viewLive();

    const mv = this.game.move(expected, { sloppy: true });
    if (!mv) return;

    const flags = typeof mv.flags === "string" ? mv.flags : "";
    const isCapture = flags.includes("c") || flags.includes("e");
    const nextStep = this.state.stepIndex + 1;

    this.animateOpeningMove(mv, () => {
      this.playSfx(this.game.in_check() ? "check" : /=([QRBN])/.test(this.game.history().slice(-1)[0] || "") ? "promote" : isCapture ? "capture" : "moveSelf");
      this.setState(
        {
          fen: this.game.fen(),
          stepIndex: nextStep,
          viewing: false,
          viewIndex: nextStep,
          viewFen: this.game.fen(),
          lastMistake: null,
          lastMoveFeedback: null,
          wrongAttempt: null,
          wrongAttemptCount: 0,
          showHint: false,
          solveArmed: false,
          hintFromSquare: null,
          hintToSquare: null,
          // Solve breaks clean completion
          helpUsed: true,
          lastMove: { from: mv.from, to: mv.to }
        },
        this.queueOpeningReply
      );
    });
  };

  toggleSettingsOpen = (e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    this.setState({ settingsOpen: !this.state.settingsOpen });
  };

  toggleLineMenuOpen = (e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    this.setState({ lineMenuOpen: !this.state.lineMenuOpen });
  };


  getLineOptionLabel = (line, symbol, lineNumber) => {
    if (!line) return symbol || "";
    const prefix = lineNumber ? `#${lineNumber}` : "#?";
    const status = symbol ? `${symbol} ` : "";
    return `${status}${prefix} ${line.name || "Untitled line"}`;
  };

  renderLineSelectOptions = () => {
    const lines = this.getLines();
    const grouped = groupLines(lines);
    const orderedIds = getOrderedLineIdsForLines(this.state.openingKey, lines);
    const lineNumbers = new Map(orderedIds.map((id, index) => [id, index + 1]));

    return grouped.cats.map((cat) => {
      const arr = grouped.map[cat] || [];
      return (
        <optgroup key={cat} label={cat}>
          {arr.map((l) => {
            const s = getLineStats(this.state.progress, this.state.openingKey, l.id);
            const symbol = isCompleted(s) ? "✓" : s.timesSeen > 0 ? "•" : "○";
            return (
              <option key={l.id} value={l.id}>
                {this.getLineOptionLabel(l, symbol, lineNumbers.get(String(l.id || "")))}
              </option>
            );
          })}
        </optgroup>
      );
    });
  };


  setTrainingBoardElement = (element) => {
    if (this._trainingBoardObserver) this._trainingBoardObserver.disconnect();
    this._trainingBoardElement = element;
    if (!element) return;

    this.measureTrainingBoard();
    if (typeof ResizeObserver !== "undefined") {
      this._trainingBoardObserver = new ResizeObserver(this.measureTrainingBoard);
      this._trainingBoardObserver.observe(element);
    }
  };

  measureTrainingBoard = () => {
    const element = this._trainingBoardElement;
    if (!element || !element.clientWidth) return;

    const style = window.getComputedStyle(element);
    const availableWidth = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const trainingBoardMaxSize = Math.max(1, Math.floor(availableWidth));
    if (trainingBoardMaxSize !== this.state.trainingBoardMaxSize) this.setState({ trainingBoardMaxSize });
  };

  getTrainingBoardWidth = () => {
    const { isMobile, mobileBoardSize, boardSize, trainingBoardMaxSize } = this.state;
    const preferredWidth = isMobile ? mobileBoardSize || boardSize : boardSize;
    const width = !isMobile && trainingBoardMaxSize ? Math.min(preferredWidth, trainingBoardMaxSize) : preferredWidth;
    // Leave room for the evaluation rail and its gap.
    return Math.max(1, width - (isMobile ? 20 : 28));
  };

  getBoardSquareCenter = (square, orientation, boardSize) => {
    if (!square || square.length < 2 || !boardSize) return null;
    const file = square.charCodeAt(0) - 97;
    const rank = parseInt(square[1], 10);
    if (Number.isNaN(file) || Number.isNaN(rank)) return null;

    const col = orientation === "white" ? file : 7 - file;
    const row = orientation === "white" ? 8 - rank : rank - 1;
    const cellSize = boardSize / 8;

    return {
      x: (col + 0.5) * cellSize,
      y: (row + 0.5) * cellSize
    };
  };

  renderHintArrowOverlay = (playerColor) => {
    if (this.state.viewing || this.state.completed) return null;
    const manual = this.state.showHint || this.state.solveArmed;
    const auto = this.state.gameMode === "learn" && this.state.settings.showLearnArrows !== false;
    const boardTurn = (this.state.fen || "").split(" ", 2)[1] || "w";
    const line = this.getLine();
    const preview = auto && boardTurn === playerColor && !this._openingMoveAnimations && !this.state.wrongAttempt
      ? this.getExpectedMovePreview(line && line.moves[this.state.stepIndex]) : null;
    const fromSquare = manual ? this.state.hintFromSquare : preview?.from;
    const toSquare = manual ? this.state.hintToSquare : preview?.to;
    if (!fromSquare || !toSquare) return null;
    if (this.state.isMobile && !this.state.mobileBoardSize) return null;

    const boardSize = this.getTrainingBoardWidth();
    const orientation = playerColor === "b" ? "black" : "white";
    const from = this.getBoardSquareCenter(fromSquare, orientation, boardSize);
    const to = this.getBoardSquareCenter(toSquare, orientation, boardSize);
    if (!from || !to) return null;

    const markerId = `otHintArrow-${this.state.boardRenderToken || 0}-${this.state.stepIndex || 0}`;

    // Animate revealed manual hints as well as automatic Learn previews.
    if (manual || (auto && preview)) {
      const cell = boardSize / 8;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const knight = Math.abs(dx * dy) > 0 && Math.abs(Math.abs(dx) - Math.abs(dy)) > cell * 0.5;
      const corner = Math.abs(dx) > Math.abs(dy) ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
      const direction = (a, b) => {
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
      };
      const first = direction(from, knight ? corner : to);
      const last = direction(knight ? corner : from, to);
      const start = { x: from.x + first.x * cell * 0.30, y: from.y + first.y * cell * 0.30 };
      const end = { x: to.x - last.x * cell * 0.12, y: to.y - last.y * cell * 0.12 };
      const r = cell * 0.16;
      const path = knight
        ? `M${start.x},${start.y} L${corner.x - first.x * r},${corner.y - first.y * r} Q${corner.x},${corner.y} ${corner.x + last.x * r},${corner.y + last.y * r} L${end.x},${end.y}`
        : `M${start.x},${start.y} L${end.x},${end.y}`;
      const animatePiece = !this.state.selectedSquare && /^[a-h][1-8]$/.test(fromSquare);
      const hintKey = `${markerId}-${fromSquare}-${toSquare}-${orientation}`;
      return (
        <div key={hintKey} className="ot-hint-arrow-overlay ot-learn-hint" style={{ width: boardSize, height: boardSize }}>
          {animatePiece && <style>{`
            @media (prefers-reduced-motion: no-preference) {
              .ot-opening-board-motion:not(:active) [data-squareid="${fromSquare}"] [data-testid$="-${fromSquare}"]:not(.ot-opening-piece-moving) {
                --ot-hint-x: ${first.x * 7}%; --ot-hint-y: ${first.y * 7}%;
                animation: ot-learn-piece-nudge 2.4s ease-in-out infinite;
              }
            }
          `}</style>}
          <svg viewBox={`0 0 ${boardSize} ${boardSize}`} className="ot-hint-arrow-svg" aria-hidden="true">
            <defs>
              <marker id={markerId} markerWidth="3" markerHeight="3" refX="2.5" refY="1.5" orient="auto" markerUnits="strokeWidth">
                <path d="M0,0 L3,1.5 L0,3 z" />
              </marker>
            </defs>
            <g className="ot-learn-arrow-motion" style={{ "--ot-arrow-x": `${last.x * cell * 0.09}px`, "--ot-arrow-y": `${last.y * cell * 0.09}px` }}>
              <path className="ot-learn-arrow-shaft" d={path} strokeWidth={Math.max(3, cell * 0.09)} markerEnd={`url(#${markerId})`} />
            </g>
          </svg>
        </div>
      );
    }

    return (
      <div className="ot-hint-arrow-overlay" style={{ width: boardSize, height: boardSize }}>
        <svg viewBox={`0 0 ${boardSize} ${boardSize}`} className="ot-hint-arrow-svg" aria-hidden="true">
          <defs>
            <marker id={markerId} markerWidth="10" markerHeight="10" refX="7" refY="5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L10,5 L0,10 z" />
            </marker>
          </defs>
          <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} markerEnd={`url(#${markerId})`} />
        </svg>
      </div>
    );
  };

  renderWrongMoveMarker = (square, orientation, boardSize) => {
    const center = this.getBoardSquareCenter(square, orientation, boardSize);
    if (!center) return null;

    const cellSize = boardSize / 8;
    return (
      <span
        className="ot-wrong-move-marker"
        aria-hidden="true"
        style={{
          left: center.x + cellSize * 0.3,
          top: center.y - cellSize * 0.3,
          width: cellSize * 0.32,
          height: cellSize * 0.32,
          backgroundImage: `url("${X_SVG_DATA_URI}")`
        }}
      />
    );
  };

  setSetting = (key, value) => {
    const next = { ...(this.state.settings || {}) };
    next[key] = value;
    saveSettings(next);

    if (key === "allowTranspositions" && !value) {
      if (this._transpositionNoticeTimer) clearTimeout(this._transpositionNoticeTimer);
      this._transpositionNoticeTimer = null;
      this.setState({ settings: next, transpositionNotice: null });
      return;
    }

    this.setState({ settings: next });
  };

  getPieceThemeUrl = () => {
    const k = (this.state.settings && this.state.settings.pieceTheme) ? String(this.state.settings.pieceTheme) : "default";
    const url = PIECE_THEMES && Object.prototype.hasOwnProperty.call(PIECE_THEMES, k) ? PIECE_THEMES[k] : null;
    if (!url) return undefined;
    const v = this.state.boardRenderToken || 0;
    // Cache-bust on remount to avoid stale piece images on some mobile browsers.
    const sep = url.includes("?") ? "&" : "?";
    return url + sep + "v=" + encodeURIComponent(String(v));
  };

  _sfxLastAt = {};

  playSfx = (key) => {
    if (!this.state.settings || !this.state.settings.playSounds) return;

    const a = this.sfx && this.sfx[key];
    if (!a) return;

    const now = Date.now();
    const last = this._sfxLastAt[key] || 0;

    if (now - last < 80) return;
    this._sfxLastAt[key] = now;

    try {
      if (!a.paused) a.pause();
      a.currentTime = 0;

      const p = a.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (_) {
      // ignore
    }
  };

  showStreakToast = (text) => {
    if (this._streakToastTimer) clearTimeout(this._streakToastTimer);

    this.setState({ streakToastOpen: true, streakToastText: text });

    this._streakToastTimer = setTimeout(() => {
      this.setState({ streakToastOpen: false, streakToastText: "" });
    }, 2200);
  };


  openMemberGate = (mode) => {
    // Unified UX: even if buttons look disabled, explain why.
    const m = String(mode || "");
    this.setState({ memberGateOpen: true, memberGateMode: m });
  };

  closeMemberGate = () => {
    this.setState({ memberGateOpen: false, memberGateMode: "" });
  };

  goToUpgrade = () => {
    const pathname = this.props && this.props.location ? this.props.location.pathname : "/openings";
    const search = this.props && this.props.location ? this.props.location.search : "";
    const from = `${pathname}${search}`;

    // Prefer router state when available, fall back to hash.
    if (this.props && this.props.history && this.props.history.push) {
      this.props.history.push({
        pathname: "/about",
        state: { from, reason: "membership_required" }
      });
      return;
    }

    try {
      window.location.href = "/about";
    } catch (_) {}
  };


  goHome = () => {
    // Close any open mobile menus before navigating.
    if (this.state && (this.state.mobileHeaderMenu || this.state.lineMenuOpen || this.state.settingsOpen)) {
      this.setState({ mobileHeaderMenu: null, lineMenuOpen: false, settingsOpen: false });
    }

    // Prefer router navigation if available.
    if (this.props && typeof this.props.navigate === "function") {
      this.props.navigate("/");
      return;
    }
    if (this.props && this.props.history && typeof this.props.history.push === "function") {
      this.props.history.push("/");
      return;
    }

    try {
      window.location.href = "/";
    } catch (_) {}
  };


  closeMobileHeaderMenu = () => {
    if (!this.state.mobileHeaderMenu) return;
    this.setState({ mobileHeaderMenu: null });
  };

  toggleMobileHeaderMenu = (which) => {
    const next = this.state.mobileHeaderMenu === which ? null : which;
    this.setState({
      mobileHeaderMenu: next,
      lineMenuOpen: false,
      settingsOpen: false
    });
  };

  getFenAtIndex = (index) => {
    const line = this.getLine();
    if (!line) return "start";

    const g = new Chess();
    const startFen = getLineStartFen(line);
    if (startFen !== "start") {
      try {
        g.load(startFen);
      } catch (_) {
        return "start";
      }
    }

    const n = Math.max(0, Math.min(index || 0, line.moves.length));

    for (let i = 0; i < n; i += 1) {
      const mv = g.move(line.moves[i]);
      if (!mv) break;
    }

    return g.fen();
  };

  getViewIndex = () => {
    return this.state.viewing ? this.state.viewIndex : this.state.stepIndex;
  };

  goToViewIndex = (nextIndex) => {
    if (this._openingMoveAnimations || this._openingReplyTimer !== null) return;
    const line = this.getLine();
    if (!line) return;

    const clamped = Math.max(0, Math.min(nextIndex, this.state.stepIndex));

    if (clamped === this.state.stepIndex) {
      this.setState({
        viewing: false,
        viewIndex: clamped,
        viewFen: this.state.fen
      });
      return;
    }

    this.setState({
      viewing: true,
      viewIndex: clamped,
      viewFen: this.getFenAtIndex(clamped),
      showHint: false
    });
  };

  viewBack = () => {
    const i = this.getViewIndex();
    if (i <= 0) return;
    this.goToViewIndex(i - 1);
  };

  viewForward = () => {
    const i = this.getViewIndex();
    if (i >= this.state.stepIndex) return;
    this.goToViewIndex(i + 1);
  };

  viewLive = () => {
    this.goToViewIndex(this.state.stepIndex);
  };

  undoMistake = () => {
    if (this._openingMoveAnimations || (!this.state.lastMistake && !this.state.wrongAttempt)) return;
    this.setState({
      fen: this.game.fen(),
      wrongAttempt: null,
      lastMistake: null,
      lastMoveFeedback: null,
      feedbackExpanded: false,
      completed: false,
      showHint: false,
      solveArmed: false,
      hintFromSquare: null,
      hintToSquare: null
    });
  };

  resetLine = (keepUnlocked) => {
    this.cancelOpeningMoveMotion();
    const line = this.getLine();
    const startFen = getLineStartFen(line);

    if (startFen !== "start") {
      try {
        this.game.load(startFen);
      } catch (_) {
        this.game.reset();
      }
    } else {
      this.game.reset();
    }

    // Prepare the first playable position before mounting a fresh board.
    // Black courses must not animate a scripted move while chessboardjsx is initializing.
    let initialStep = 0;
    let initialMove = null;
    const playerColor = this.getPlayerColor();
    while (line && initialStep < line.moves.length && this.game.turn() !== playerColor) {
      const move = this.game.move(line.moves[initialStep]);
      if (!move) break;
      initialMove = { from: move.from, to: move.to };
      initialStep += 1;
    }
    const currentFen = this.game.fen();

    this.setState(
      (prev) => ({
        fen: currentFen,
        boardRenderToken: (prev.boardRenderToken || 0) + 1,
        stepIndex: initialStep,
        viewing: false,
        viewIndex: initialStep,
        viewFen: currentFen,
        completed: false,
        mistakeUnlocked: keepUnlocked ? prev.mistakeUnlocked : false,
        lastMistake: null,
        lastMoveFeedback: null,
        feedbackExpanded: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        hintToSquare: null,
        lastMove: initialMove,
        selectedSquare: null,
        legalTargets: [],
        userHasPlayedThisLine: false,
        modePanelVisible: prev.demoMode ? false : true,
        helpUsed: false,
        learnRewardPending: false,
        learnNextReady: false,
        transpositionNotice: null
      }),
      () => {
        this._countedSeenForRun = false;
        this.bumpSeenForMode();
        this.playAutoMovesIfNeeded();
      }
    );
  };

  startRandomLine = () => {
    const lines = this.getLines();
    const nextId = pickRandomLineId(lines, this.state.lineId);
    if (!nextId) return;
    this.setState(
      {
        lineId: nextId,
        sessionLineId: nextId,
        practiceForceRepeat: false,
        linePicker: "random",
        mistakeUnlocked: false,
        lastMistake: null,
        lastMoveFeedback: null,
        completed: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        hintToSquare: null,
        lastMove: null,
        userHasPlayedThisLine: false,
        modePanelVisible: true,
        helpUsed: false,
        drillRunDead: false,
        transpositionNotice: null,
        prestigeJustUnlocked: false
      },
      () => {
        const mode = this.state.gameMode || "learn";
        if (mode === "practice" && this.state.linePicker === "random") {
          this.startPracticeLine({ reason: "next" });
          return;
        }
        if (mode === "learn" && this.state.linePicker === "random") {
          this.startLearnLine({ reason: "next" });
          return;
        }
        this.resetLine(false);
      }
    );
  };



nextLine = () => {
  const mode = this.state.gameMode || "learn";

  // Practice: Next always advances to the next practice-picked line
  if (mode === "practice") {
    this.startPracticeLine({ reason: "next_button" });
    return;
  }

  // Learn: only use the learn picker when Random is selected
  if (this.state.linePicker === "random" && mode === "learn") {
    this.startLearnLine({ reason: "next_button" });
    return;
  }

  // Drill and fixed-line selections fall back to random selection
  this.startRandomLine();
};



  startPracticeLine = (opts) => {
    const _reason = opts && opts.reason ? String(opts.reason) : "";
    if (_reason) {
      // reserved for future analytics hooks
    }
    const openingKey = this.state.openingKey;
    const lineIds = getOrderedLineIdsForLines(openingKey, this.getLines());
    const shouldExcludeRecent = (_reason === "clean_complete" || _reason === "next_button")
      && !this.state.practiceForceRepeat;

    const excludeLineIds = shouldExcludeRecent
      ? [this.state.lineId, this.state.prevPracticeLineId].filter(Boolean).map(String)
      : [];

    const nextId = pickNextPracticeLineId({
      openingKey,
      lineIds,
      progress: this.state.progress,
      getLineStats,
      lastLineId: this.state.lineId,
      forceRepeatLineId: this.state.practiceForceRepeat ? this.state.lineId : null,
      excludeLineIds
    });

    const safeNextId = nextId || (lineIds && lineIds.length ? lineIds[0] : null);
    if (!safeNextId) return;

    this.setState(
      {
        lineId: safeNextId,
        sessionLineId: safeNextId,
        linePicker: "random",
        practiceForceRepeat: false,
        prevPracticeLineId: this.state.lineId,
        mistakeUnlocked: false,
        lastMistake: null,
        lastMoveFeedback: null,
        completed: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        hintToSquare: null,
        lastMove: null,
        userHasPlayedThisLine: false,
        modePanelVisible: true,
        helpUsed: false,
        learnRewardPending: false,
        learnNextReady: false,
        drillRunDead: false,
        transpositionNotice: null
      },
      () => {
        this.resetLine(false);
      }
    );
  };

  startLearnLine = (opts) => {
    const _reason = opts && opts.reason ? String(opts.reason) : "";
    if (_reason) {
      // reserved for future analytics hooks
    }

    const openingKey = this.state.openingKey;
    const lines = this.getLines();
    const orderedIds = getOrderedLineIdsForLines(openingKey, lines);
    const shouldAdvancePastCurrent = _reason === "next_button" || _reason === "mode_continue" || _reason === "mode_reselect";

    const shouldStartFromIntro = !!this.state.learnStartFromIntroPending;

    let nextId = "";
    if (this.state.learnForceRepeat && this.state.lineId && !shouldAdvancePastCurrent) {
      nextId = String(this.state.lineId);
    } else if (shouldStartFromIntro) {
      nextId = pickDefaultLearnLineId(openingKey, lines);
    } else {
      nextId = pickNextOrderedLearnLineId({
        openingKey,
        lines,
        learnProgress: this.state.learnProgress,
        currentLineId: shouldAdvancePastCurrent ? this.state.lineId : null,
        advancePastCurrent: shouldAdvancePastCurrent
      });
    }

    const safeNextId = nextId || (orderedIds && orderedIds.length ? orderedIds[0] : null);
    if (!safeNextId) return;

    this.setState(
      {
        lineId: safeNextId,
        sessionLineId: safeNextId,
        linePicker: "random",
        learnStartFromIntroPending: false,
        learnForceRepeat: false,
        prevLearnLineId: this.state.lineId,
        learnRecentLineIds: [],
        mistakeUnlocked: false,
        lastMistake: null,
        lastMoveFeedback: null,
        completed: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        hintToSquare: null,
        lastMove: null,
        userHasPlayedThisLine: false,
        modePanelVisible: true,
        helpUsed: false,
        learnRewardPending: false,
        learnNextReady: false,
        drillRunDead: false,
        transpositionNotice: null
      },
      () => {
        this.resetLine(false);
      }
    );
  };
  startLine = () => {
    this.resetLine(true);
  };

  retryLine = () => {
    this.resetLine(true);
  };

  setOpeningKey = (e) => {
    const nextKey = e && e.target ? e.target.value : "london";
    if (this.maybeRedirectForLockedOpening(nextKey)) return;
    const nextSet = OPENING_SETS[nextKey] || OPENING_SETS.london;
    const nextLines = !this.props.membershipActive && ["practice", "drill"].includes(this.state.gameMode)
      ? (FREE_SAMPLE_OPENINGS.has(nextKey) ? getOrderedLineIdsForLines(nextKey, nextSet.lines || []).slice(0, FREE_SAMPLE_LINES).map((id) => nextSet.lines.find((line) => line.id === id)) : [])
      : nextSet.lines || [];
    const shouldStartFromIntro = shouldStartLearnFromIntro(nextKey, nextLines, this.state.progress, this.state.learnProgress);

const orderedIds = getOrderedLineIdsForLines(nextKey, nextLines);

let nextId = "";

if (this.state.linePicker === "random" && this.state.gameMode === "practice") {
  nextId = pickNextPracticeLineId({
    openingKey: nextKey,
    lineIds: orderedIds,
    progress: this.state.progress,
    getLineStats,
    lastLineId: null,
    forceRepeatLineId: null
  }) || "";
} else if (this.state.linePicker === "random" && this.state.gameMode === "learn") {
  nextId = shouldStartFromIntro
    ? pickDefaultLearnLineId(nextKey, nextLines)
    : pickNextOrderedLearnLineId({
        openingKey: nextKey,
        lines: nextLines,
        learnProgress: this.state.learnProgress
      });
} else {
  nextId = pickRandomLineId(nextLines, null) || "";
}

if (!nextId) nextId = nextLines[0] ? nextLines[0].id : "";

    this.setState(
      {
        openingKey: nextKey,
        lineId: nextId,
        linePicker: "random",
        learnStartFromIntroPending: shouldStartFromIntro,
        prevPracticeLineId: null,
        prevLearnLineId: null,
        learnRecentLineIds: [],
        mistakeUnlocked: false,
        lastMistake: null,
        lastMoveFeedback: null,
        completed: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        hintToSquare: null,
        lastMove: null,
        userHasPlayedThisLine: false,
        modePanelVisible: true,
        helpUsed: false,
        drillRunDead: false,
        transpositionNotice: null,
        prestigeJustUnlocked: false
      },
      () => {
        this.resetLine(false);
      }
    );
  };

  setLinePicker = (e) => {
    const val = e && e.target ? e.target.value : "random";
    if (!val) return;
    if (val === "__divider__") return;

    if (val === "random") {
      this.setState({ linePicker: "random", practiceForceRepeat: false }, () => {
        const mode = this.state.gameMode || "learn";
        if (mode === "practice") {
          this.startPracticeLine({ reason: "picker_random" });
          return;
        }
        if (mode === "learn") {
          this.startLearnLine({ reason: "picker_random" });
          return;
        }
        this.startRandomLine();
      });
      return;
    }

    this.setState(
      {
        linePicker: val,
        lineId: val,
        sessionLineId: val,
        practiceForceRepeat: false,
        prevPracticeLineId: this.state.lineId,
        prevLearnLineId: this.state.lineId,
        learnRecentLineIds: [],
        mistakeUnlocked: false,
        lastMistake: null,
        lastMoveFeedback: null,
        completed: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        hintToSquare: null,
        lastMove: null,
        userHasPlayedThisLine: false,
        modePanelVisible: true,
        helpUsed: false,
        drillRunDead: false,
        transpositionNotice: null
      },
      () => {
        this.resetLine(false);
      }
    );
  };

  bumpSeen = () => {
    if (this._countedSeenForRun) return;
    const openingKey = this.state.openingKey;
    const lineId = this.state.lineId;
    if (!openingKey || !lineId) return;

    const progress = { ...this.state.progress };
    ensureOpening(progress, openingKey);
    progress.openings[openingKey].lastPlayedAt = Date.now();
    const s = getLineStats(progress, openingKey, lineId);
    s.timesSeen += 1;
    s.lastSeenAt = Date.now();

    saveProgress(progress);
    this._countedSeenForRun = true;
    this.setState({ progress });
  };

  bumpMistake = () => {
    const openingKey = this.state.openingKey;
    const lineId = this.state.lineId;
    if (!openingKey || !lineId) return;

    const progress = { ...this.state.progress };
    const s = getLineStats(progress, openingKey, lineId);
    s.lastResult = "fail";
    s.timesFailed = (Number(s.timesFailed) || 0) + 1;
    s.lastFailedAt = Date.now();
    saveProgress(progress);

    const patch = { progress };
    if ((this.state.gameMode || "learn") === "practice") {
      patch.practiceForceRepeat = true;
    }

    this.setState(patch);
  };

  bumpCompleted = (wasClean) => {
    const openingKey = this.state.openingKey;
    const lineId = this.state.lineId;
    if (!openingKey || !lineId) return;

    const progress = { ...this.state.progress };
    ensureOpening(progress, openingKey);
    const o = progress.openings[openingKey];
    const s = getLineStats(progress, openingKey, lineId);

    s.timesCompleted += 1;
    s.lastResult = wasClean ? "success" : "fail";
    s.lastSeenAt = Date.now();

    o.totalCompleted = (o.totalCompleted || 0) + 1;
    o.completedToday = (o.completedToday || 0) + 1;

    if (wasClean) {
      s.timesClean += 1;
      o.totalClean = (o.totalClean || 0) + 1;
      o.streak = (o.streak || 0) + 1;
      o.bestStreak = Math.max(o.bestStreak || 0, o.streak);
    } else {
      o.streak = 0;
      s.timesFailed = (Number(s.timesFailed) || 0) + 1;
      s.lastFailedAt = Date.now();
    }

    saveProgress(progress);
    this.setState({ progress });
    return progress;
  };

  bumpLearnSeen = () => {
    if (this._countedSeenForRun) return;
    const openingKey = this.state.openingKey;
    const lineId = this.state.lineId;
    if (!openingKey || !lineId) return;

    const learnProgress = { ...this.state.learnProgress };
    ensureLearnOpening(learnProgress, openingKey);
    learnProgress.openings[openingKey].lastPlayedAt = Date.now();

    const s = getLearnLineStats(learnProgress, openingKey, lineId);
    s.timesSeen += 1;
    s.lastSeenAt = Date.now();

    saveLearnProgress(learnProgress);
    this._countedSeenForRun = true;
    this.setState({ learnProgress });
  };

  bumpLearnMistake = () => {
    const openingKey = this.state.openingKey;
    const lineId = this.state.lineId;
    if (!openingKey || !lineId) return;

    const learnProgress = { ...this.state.learnProgress };
    const s = getLearnLineStats(learnProgress, openingKey, lineId);
    s.lastResult = "fail";
    s.timesFailed = (Number(s.timesFailed) || 0) + 1;
    s.lastFailedAt = Date.now();

    saveLearnProgress(learnProgress);
    this.setState({ learnProgress, learnForceRepeat: true });
  };

  bumpLearnCompleted = (wasClean) => {
    const openingKey = this.state.openingKey;
    const lineId = this.state.lineId;
    if (!openingKey || !lineId) return;

    const learnProgress = { ...this.state.learnProgress };
    ensureLearnOpening(learnProgress, openingKey);
    const s = getLearnLineStats(learnProgress, openingKey, lineId);

    s.timesCompleted += 1;
    s.lastResult = wasClean ? "success" : "fail";
    s.lastSeenAt = Date.now();

    if (wasClean) {
      s.timesClean += 1;
    }

    saveLearnProgress(learnProgress);
    this.setState({ learnProgress });
    return learnProgress;
  };

  bumpSeenForMode = () => {
    const mode = this.state.gameMode || "learn";
    if (mode === "drill") return;
    if (mode === "learn") {
      this.bumpLearnSeen();
    } else {
      this.bumpSeen();
    }
  };

  bumpMistakeForMode = () => {
    const mode = this.state.gameMode || "learn";
    if (mode === "drill") return;
    if (mode === "learn") {
      this.bumpLearnMistake();
    } else {
      this.bumpMistake();
    }
  };

  bumpCompletedForMode = (wasClean) => {
    const mode = this.state.gameMode || "learn";
    if (mode === "learn") {
      return { progress: this.state.progress, learnProgress: this.bumpLearnCompleted(wasClean) || this.state.learnProgress };
    }
    return { progress: this.bumpCompleted(wasClean) || this.state.progress, learnProgress: this.state.learnProgress };
  };



  cancelOpeningMoveMotion = () => {
    clearTimeout(this._openingReplyTimer);
    this._openingReplyTimer = null;
    const animations = this._openingMoveAnimations;
    this._openingMoveAnimations = null;
    if (animations) this.releaseOpeningPieceAnimations(animations);
  };

  releaseOpeningPieceAnimations = (animations) => {
    animations.forEach(({ animation, piece }) => {
      animation.cancel();
      piece.classList.remove("ot-opening-piece-moving");
    });
  };

  animateOpeningMove = (move, onLand, board = this._openingBoardRef.current) => {
    if (!board || (this.state.gameMode !== "puzzles" && this.state.viewing) ||
        (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      onLand();
      return;
    }

    // Keep the original position visible until the moving piece reaches its square.
    const animations = [];
    const animatePiece = (from, to) => {
      const source = board.querySelector(`[data-squareid="${from}"]`);
      const target = board.querySelector(`[data-squareid="${to}"]`);
      const piece = source && source.querySelector(`[data-testid$="-${from}"]`);
      if (!piece || !target || typeof piece.animate !== "function") return;

      const sourceRect = source.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      if (!sourceRect.width || !sourceRect.height) return;
      const dx = Math.round((targetRect.left - sourceRect.left) / sourceRect.width) * 100;
      const dy = Math.round((targetRect.top - sourceRect.top) / sourceRect.height) * 100;
      if (!dx && !dy) return;

      piece.classList.add("ot-opening-piece-moving");
      const animation = piece.animate([
        { transform: "translate3d(0, 0, 0)" },
        { transform: `translate3d(${dx}%, ${dy}%, 0)` }
      ], OPENING_MOVE_MOTION);
      animations.push({ animation, piece });
    };

    animatePiece(move.from, move.to);
    if (/[kq]/.test(move.flags)) {
      const rank = move.from[1];
      const kingSide = move.flags.includes("k");
      animatePiece(`${kingSide ? "h" : "a"}${rank}`, `${kingSide ? "f" : "d"}${rank}`);
    }
    if (!animations.length) {
      onLand();
      return;
    }

    this._openingMoveAnimations = animations;
    const land = () => {
      if (this._openingMoveAnimations !== animations) return;
      this._openingMoveAnimations = null;
      try {
        onLand();
      } finally {
        this.releaseOpeningPieceAnimations(animations);
      }
    };
    Promise.all(animations.map(({ animation }) => animation.finished)).then(land, land);
  };

  queueOpeningReply = () => {
    const line = this.getLine();
    if (!line || this.state.stepIndex >= line.moves.length || this.game.turn() === this.getPlayerColor()) {
      this.playAutoMovesIfNeeded();
      return;
    }
    if (this._openingReplyTimer !== null) return;

    this._openingReplyTimer = setTimeout(() => {
      this._openingReplyTimer = null;
      this.playAutoMovesIfNeeded();
    }, OPENING_REPLY_DELAY_MS);
  };

  playAutoMovesIfNeeded = () => {
    const line = this.getLine();
    if (!line || this.state.completed || this._openingMoveAnimations || this._openingReplyTimer !== null) return;

    const { stepIndex } = this.state;
    if (stepIndex >= line.moves.length) {
      this.setState({ completed: true }, this.onCompletedLine);
      return;
    }
    if (this.game.turn() === this.getPlayerColor()) return;

    const move = this.game.move(line.moves[stepIndex]);
    if (!move) return;

    this.animateOpeningMove(move, () => {
      this.playSfx(/[+#]$/.test(move.san || "") ? "check" : move.promotion ? "promote" : move.captured ? "capture" : "moveOpponent");
      this.setState({
        fen: this.game.fen(),
        stepIndex: stepIndex + 1,
        lastMove: { from: move.from, to: move.to }
      }, this.playAutoMovesIfNeeded);
    });
  };

onCompletedLine = () => {
  if (this._autoNextTimer) clearTimeout(this._autoNextTimer);
  if (this._confettiTimer) clearTimeout(this._confettiTimer);

  if (this.state.demoMode) {
    const wantsConfetti = !!(this.state.settings && this.state.settings.showConfetti);
    const line = this.getLine();

    trackEvent(
      "demo_complete",
      {
        opening: this.state.openingKey || "london",
        line_id: line && line.id ? line.id : "",
        clean: !this.state.mistakeUnlocked && !this.state.helpUsed
      },
      this.props.user
    );

    this.setState({
      modePanelVisible: true,
      learnNextReady: false,
      learnRewardPending: false,
      prestigeJustUnlocked: false,
      confettiActive: wantsConfetti
    });

    if (wantsConfetti) {
      this._confettiTimer = setTimeout(() => {
        this.setState({ confettiActive: false });
      }, 1200);
    }

    return;
  }

  const streakResult = markLineCompletedTodayDetailed();
  if (streakResult && streakResult.didMarkToday && streakResult.state) {
    const s = streakResult.state;
    this.showStreakToast(`🔥 ${s.current}`);
  }

  // Mark daily activity for every completed line (heatmap counts lines per day)
  try { markActivityToday(); } catch (_) {}

  const mode = this.state.gameMode || "learn";

  const wasClean = mode === "learn"
    ? !this.state.mistakeUnlocked
    : !this.state.mistakeUnlocked && !this.state.helpUsed;

  const prestigeWasReady = this.getOpeningPrestigeSummary().isComplete;
  const completionState = this.bumpCompletedForMode(wasClean) || {};
  // Record the moves actually played, not the expected course line.
  // Custom lines, assisted runs and unfinished or transposed transcripts
  // are not authoritative reward evidence in this pilot.
  const completedLine = this.getLine();
  if (this.props.user?.uid && completedLine && !this.isCurrentLineCustom() &&
      !this.state.helpUsed && !this.state.mistakeUnlocked && this.state.userHasPlayedThisLine) {
    recordDailyObjective(this.props.user.uid, "opening");
    const moves = this.game.history({ verbose: true }).map(move => move.from + move.to + (move.promotion || ""));
    void submitPracticeProgression(this.props.user.uid, { category: "opening", id: completedLine.id,
      opening: this.state.openingKey, moves });
  }
  const nextProgressForPrestige = completionState.progress || this.state.progress;
  const nextLearnProgressForPrestige = completionState.learnProgress || this.state.learnProgress;
  const prestigeIsReady = this.getOpeningPrestigeSummaryFor(nextProgressForPrestige, nextLearnProgressForPrestige, this.state.openingKey).isComplete;
  const prestigeJustUnlocked = !prestigeWasReady && prestigeIsReady;

  trackEvent("opening_line_completed", { opening: this.state.openingKey, mode, clean: wasClean }, this.props.user, { persist: false });
  if (this.props.user?.uid) reportTrainingActivity("openings", this.props.user.uid);

  if (mode === "practice" && !wasClean) {
    // Practice still advances, but unclean completions will be prioritized again soon.
    this.setState({ modePanelVisible: true, prestigeJustUnlocked });
  }

  if (mode === "learn" && !wasClean) {
    // Learn repeats until clean completion.
    this.setState({ learnForceRepeat: true, modePanelVisible: true, prestigeJustUnlocked: false });

    if (this._autoNextTimer) clearTimeout(this._autoNextTimer);
    this._autoNextTimer = setTimeout(() => {
      this.resetLine(false);
      this.playAutoMovesIfNeeded();
    }, 700);

    return;
  }

  if (mode === "drill") {
    const nextStreak = this.state.drillRunDead ? 0 : (Number(this.state.drillStreak) || 0) + 1;
    const nextBest = Math.max(Number(this.state.drillBestAllTime) || 0, nextStreak);

    const statsNow = this.loadDrillStats();
    const todayKey = this.getTodayKey();
    const weekKey = this.getIsoWeekKey();
    const monthKey = this.getMonthKey();

    let bestDay = Number(statsNow.bestDay) || 0;
    let bestWeek = Number(statsNow.bestWeek) || 0;
    let bestMonth = Number(statsNow.bestMonth) || 0;

    if (statsNow.dayKey !== todayKey) bestDay = 0;
    if (statsNow.weekKey !== weekKey) bestWeek = 0;
    if (statsNow.monthKey !== monthKey) bestMonth = 0;

    bestDay = Math.max(bestDay, nextStreak);
    bestWeek = Math.max(bestWeek, nextStreak);
    bestMonth = Math.max(bestMonth, nextStreak);

    const nextStats = {
      bestAllTime: Math.max(Number(statsNow.bestAllTime) || 0, nextStreak),
      dayKey: todayKey,
      bestDay,
      weekKey,
      bestWeek,
      monthKey,
      bestMonth
    };

    this.saveDrillStats(nextStats);
    this.maybeWriteDrillStatsToFirestore(nextStats);

    this.setState({
      drillStreak: nextStreak,
      drillBestAllTime: nextBest,
      drillRunDead: false,
      modePanelVisible: true,
      prestigeJustUnlocked
    });
  } else {
    this.setState({ modePanelVisible: true, prestigeJustUnlocked });
  }

  // Confetti + Learn reward gating for Next
  const wantsConfetti = !!(this.state.settings && this.state.settings.showConfetti);

  // Next is a Learn only reward, reset it on every completion
  if (mode === "learn") {
    this.setState({
      learnNextReady: false,
      learnRewardPending: wasClean,
      learnForceRepeat: wasClean ? false : this.state.learnForceRepeat
    });
  }

  if (wantsConfetti) {
    this.setState({ confettiActive: true });

    this._confettiTimer = setTimeout(() => {
      this.setState((prev) => {
        const next = { confettiActive: false };

        // If Learn just completed cleanly, unlock Next after confetti ends
        if (prev.gameMode === "learn" && prev.learnRewardPending) {
          next.learnNextReady = true;
          next.learnRewardPending = false;
        }

        return next;
      });
    }, 1200);
  } else {
    this.setState((prev) => {
      const next = { confettiActive: false };

      // If confetti is disabled, unlock Next immediately on clean Learn completion
      if (mode === "learn" && wasClean) {
        next.learnNextReady = true;
        next.learnRewardPending = false;
      }

      return next;
    });
  }

  if (mode === "practice") {
    this._autoNextTimer = setTimeout(() => {
      this.startPracticeLine({ reason: "clean_complete" });
    }, 900);
    return;
  }

  if (mode === "drill") {
    this._autoNextTimer = setTimeout(() => {
      this.startRandomLine();
    }, 900);
  }
};

  onDrop = ({ sourceSquare, targetSquare, piece }) => {
    if (this.state.completed || this.state.viewing || this._openingMoveAnimations) return;

    // A small pointer movement can turn a piece click into a drop on the same square.
    if (sourceSquare && sourceSquare === targetSquare) {
      this.onSquareClick(sourceSquare);
      return;
    }

    const line = this.getLine();
    if (!line) return;

    const playerColor = this.getPlayerColor();
    if (this.game.turn() !== playerColor) return;

    const expected = line.moves[this.state.stepIndex];
    if (!expected) return;

    const mode = this.state.gameMode || "learn";

    const move = this.game.move({
      from: sourceSquare,
      to: targetSquare,
      promotion: "q"
    });

    if (!move) {
      this.clearSelection();
      return;
    }

    // Let the first frame paint before updating activity storage and listeners.
    window.requestAnimationFrame(() => {
      setTimeout(() => {
        try { touchActivityToday(); } catch (_) {}
      }, 0);
    });

    const playedSAN = move.san;
    const flags = typeof move.flags === "string" ? move.flags : "";
    const isCapture = flags.includes("c") || flags.includes("e");
    // The drag layer has already moved a dropped piece to the target square.
    const landMove = (onLand) => {
      if (piece) onLand();
      else this.animateOpeningMove(move, onLand);
    };

    if (playedSAN !== expected) {
      const allowTranspositions = !!(this.state.settings && this.state.settings.allowTranspositions);
      const transpositionMatch = allowTranspositions ? this.getTranspositionMatchForFen(this.game.fen(), this.state.stepIndex + 1) : null;

      if (transpositionMatch) {
        const matchedLine = this.getLines().find((entry) => entry && entry.id === transpositionMatch.lineId) || line;
        const matchedExpected = (matchedLine && matchedLine.moves && matchedLine.moves[transpositionMatch.matchedMoveIndex]) || transpositionMatch.matchedSan || playedSAN;
        const matchedFeedback = this.resolveMoveFeedback({
          line: matchedLine,
          index: transpositionMatch.matchedMoveIndex,
          expectedSan: matchedExpected,
          playedSan: playedSAN,
          isCorrect: true
        });
        const nextLinePicker = this.state.linePicker === "random" ? "random" : transpositionMatch.lineId;
        const previousLineId = line && line.id ? String(line.id) : "";
        const nextLineId = transpositionMatch.lineId ? String(transpositionMatch.lineId) : "";
        const nextLineNumber = nextLineId ? getLineNumberForLines(this.state.openingKey, this.getLines(), nextLineId) : null;
        const showLineNotice = previousLineId && nextLineId && previousLineId !== nextLineId;
        const transpositionNotice = showLineNotice
          ? {
              text: `You transposed into ${nextLineNumber ? `line #${nextLineNumber}` : "another line"}.`
            }
          : null;

        landMove(() => this.setState(
          {
            fen: this.game.fen(),
            lineId: transpositionMatch.lineId,
            sessionLineId: transpositionMatch.lineId,
            linePicker: nextLinePicker,
            stepIndex: transpositionMatch.stepIndex,
            completed: false,
            lastMistake: null,
            lastMoveFeedback: matchedFeedback,
            feedbackExpanded: false,
            wrongAttempt: null,
            wrongAttemptCount: 0,
            showHint: false,
            solveArmed: false,
            hintFromSquare: null,
            hintToSquare: null,
            selectedSquare: null,
            legalTargets: [],
            lastMove: { from: sourceSquare, to: targetSquare },
            userHasPlayedThisLine: true,
            modePanelVisible: false,
            transpositionNotice: transpositionNotice
          },
          () => {
            if (showLineNotice) {
              this.showTranspositionNotice(transpositionNotice);
            } else if (this.state.transpositionNotice) {
              this.clearTranspositionNotice();
            }
            this.playSfx(this.game.in_check() ? "check" : /=([QRBN])/.test(this.game.history().slice(-1)[0] || "") ? "promote" : isCapture ? "capture" : "moveSelf");
            this.queueOpeningReply();
          }
        ));

        return;
      }

      this.playSfx("illegal");

      this.game.undo();
      this.bumpMistakeForMode();

      const wrongFeedback = this.resolveMoveFeedback({
        line,
        index: this.state.stepIndex,
        expectedSan: expected,
        playedSan: playedSAN,
        isCorrect: false
      });

      const nextWrongAttemptCount = (Number(this.state.wrongAttemptCount) || 0) + 1;
      const fallbackUnlocked = mode !== "drill" && nextWrongAttemptCount >= 2;
      const fallbackPreview = fallbackUnlocked ? this.getExpectedMovePreview(expected) : null;

      if (mode === "drill") {
        this.setState({
          fen: this.game.fen(),
          completed: false,
          showHint: false,
          solveArmed: false,
          hintFromSquare: null,
          lastMistake: {
            expected: expected,
            played: playedSAN,
            explanation: wrongFeedback.text
          },
          lastMoveFeedback: wrongFeedback,
          feedbackExpanded: false,
          wrongAttempt: {
            from: sourceSquare,
            to: targetSquare
          },
          wrongAttemptCount: nextWrongAttemptCount,
          selectedSquare: null,
          legalTargets: [],
          userHasPlayedThisLine: true,
          modePanelVisible: false,
          drillStreak: 0,
          drillRunDead: true
        });

        return;
      }

      this.setState({
        fen: this.game.fen(),
        completed: false,
        mistakeUnlocked: true,
        showHint: fallbackUnlocked,
        solveArmed: fallbackUnlocked,
        hintFromSquare: fallbackPreview && fallbackPreview.from ? fallbackPreview.from : null,
        hintToSquare: fallbackPreview && fallbackPreview.to ? fallbackPreview.to : null,
        helpUsed: fallbackUnlocked ? true : this.state.helpUsed,
        lastMistake: {
          expected: expected,
          played: playedSAN,
          explanation: wrongFeedback.text
        },
        lastMoveFeedback: wrongFeedback,
        feedbackExpanded: false,
        wrongAttempt: {
          from: sourceSquare,
          to: targetSquare
        },
        wrongAttemptCount: nextWrongAttemptCount,
        selectedSquare: null,
        legalTargets: [],
        userHasPlayedThisLine: true,
        modePanelVisible: false
      });

      return;
    }

    const nextStep = this.state.stepIndex + 1;

    const correctFeedback = this.resolveMoveFeedback({
      line,
      index: this.state.stepIndex,
      expectedSan: expected,
      playedSan: playedSAN,
      isCorrect: true
    });

    landMove(() => {
      this.playSfx(this.game.in_check() ? "check" : /=([QRBN])/.test(this.game.history().slice(-1)[0] || "") ? "promote" : isCapture ? "capture" : "moveSelf");
      this.setState({
        fen: this.game.fen(),
        stepIndex: nextStep,
        lastMistake: null,
        lastMoveFeedback: correctFeedback,
        feedbackExpanded: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        solveArmed: false,
        hintFromSquare: null,
        hintToSquare: null,
        selectedSquare: null,
        legalTargets: [],
        lastMove: { from: sourceSquare, to: targetSquare },
        userHasPlayedThisLine: true,
        modePanelVisible: false
      }, this.queueOpeningReply);
    });
  };

  allowDrag = ({ piece }) => {
    if (this.state.completed || this._openingMoveAnimations) return false;
    if (this.state.viewing) return false;

    const playerColor = this.getPlayerColor();
    if (this.game.turn() !== playerColor) return false;

    return piece && piece.charAt(0) === playerColor;
  };

  clearSelection = () => {
    if (this.state.selectedSquare || (this.state.legalTargets && this.state.legalTargets.length)) {
      this.setState({ selectedSquare: null, legalTargets: [] });
    }
  };

  getLegalTargets = (fromSquare) => {
    if (!fromSquare) return [];
    try {
      const moves = this.game.moves({ square: fromSquare, verbose: true });
      if (!moves || !moves.length) return [];
      return moves.map((m) => m.to);
    } catch (_) {
      return [];
    }
  };

  onSquareClick = (square) => {
    if (this.state.completed || this._openingMoveAnimations) return;
    if (this.state.viewing) return;

    const line = this.getLine();
    if (!line) return;

    const playerColor = this.getPlayerColor();
    if (this.game.turn() !== playerColor) return;

    const piece = this.game.get(square);

    if (!this.state.selectedSquare) {
      if (!piece || piece.color !== playerColor) return;

      const targets = this.getLegalTargets(square);
      this.setState({ selectedSquare: square, legalTargets: targets });
      return;
    }

    if (square === this.state.selectedSquare) {
      this.clearSelection();
      return;
    }

    if (piece && piece.color === playerColor) {
      const targets = this.getLegalTargets(square);
      this.setState({ selectedSquare: square, legalTargets: targets });
      return;
    }

    const from = this.state.selectedSquare;
    const to = square;

    this.onDrop({ sourceSquare: from, targetSquare: to });
  };

  onSquareRightClick = () => {
    this.clearSelection();
  };

  stripMovePrefix = (text) => {
  if (!text) return "";
  const s = String(text).trim();

  const idx = s.indexOf(":");
  if (idx > 0 && idx <= 8) {
    const head = s.slice(0, idx).trim();
    const isSAN =
      head === "O-O" ||
      head === "O-O-O" ||
      /^[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?[+#]?$/.test(head) ||
      /^[a-h][1-8](=[QRBN])?[+#]?$/.test(head);

    if (isSAN) return s.slice(idx + 1).trim();
  }

  return s;
};

sanitizeExplanation = (text, expectedSan) => {
  let s = this.stripMovePrefix(text);
  if (!s) return "";

  if (expectedSan) {
    const esc = String(expectedSan).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const reSan = new RegExp("\\b" + esc + "\\b", "g");
    s = s.replace(reSan, "this move");
  }

  return s;
};

parseSquareLabel = (label) => {
  const match = String(label || "").match(/(?<=\{\{square )[a-h][1-8](?=\}\})/i);
  return match ? match[0].toLowerCase() : null;
};

parsePieceLabel = (label) => {
  const match = String(label || "").match(/(?<=\{\{)(king|queen|rook|bishop|knight|pawn) ([a-h][1-8])( full)?(?=\}\})/i);
  if (!match) return null;

  return {
    role: String(match[1] || "").toLowerCase(),
    square: String(match[2] || "").toLowerCase(),
    full: !!match[3]
  };
};

tokenizeExplanation = (text) => {
  if (!text) return [];

  return String(text)
    .split(/((?:[KQRBN](?:[a-h]?[1-8]?x?)?\{\{square [a-h][1-8]\}\}(?:[+#])?)|\{\{.+?\}\})/)
    .filter((part) => part !== "")
    .map((part) => {
      const square = this.parseSquareLabel(part);
      if (square) return { type: "square", square, label: part.replace(/\{\{square ([a-h][1-8])\}\}/i, "$1") };

      const piece = this.parsePieceLabel(part);
      if (piece) return { type: "piece", ...piece };

      return {
        type: "text",
        text: String(part)
          .replace(/(\{\{|\}\})/g, "")
          .replace(/( |^)[a-h][1-8]( |$)/g, (value) => value.toLowerCase())
      };
    });
};

getExplanationTokenText = (token) => {
  if (!token) return "";
  if (token.type === "square") return token.label || token.square;
  if (token.type !== "piece") return token.text || "";

  const roleShort = {
    king: "K",
    queen: "Q",
    rook: "R",
    bishop: "B",
    knight: "N",
    pawn: ""
  };

  if (token.full) return `${token.role} on ${token.square}`;
  return `${roleShort[token.role] || ""}${token.square}`;
};

handleExplanationTokenClick = (token) => {
  if (!token || (token.type !== "square" && token.type !== "piece")) return;

  const nextSquare = token.square;
  const nextKind = token.type === "piece" ? "piece" : "square";

  this.setState((prev) => {
    const current = prev.coachHighlight;
    const isSame = current && current.square === nextSquare && current.kind === nextKind;
    return { coachHighlight: isSame ? null : { square: nextSquare, kind: nextKind } };
  });
};

renderExplanationTokens = (text) => {
  const tokens = this.tokenizeExplanation(text);
  if (!tokens.length) return text || "";

  return tokens.map((token, index) => {
    if (token.type === "text") {
      return <React.Fragment key={`text-${index}`}>{token.text}</React.Fragment>;
    }

    const isActive =
      this.state.coachHighlight &&
      this.state.coachHighlight.square === token.square &&
      this.state.coachHighlight.kind === token.type;
    const className = `ot-inline-token ot-inline-token-${token.type}${isActive ? " is-active" : ""}`;

    return (
      <button
        key={`${token.type}-${token.square}-${index}`}
        type="button"
        className={className}
        onClick={() => this.handleExplanationTokenClick(token)}
        title={token.type === "piece" ? `Highlight ${token.role} on ${token.square}` : `Highlight ${token.square}`}
      >
        {this.getExplanationTokenText(token)}
      </button>
    );
  });
};


getFeedbackEntry = (line, index) => {
  if (!line || index == null || index < 0) return null;

  if (Array.isArray(line.feedback) && line.feedback[index]) {
    return line.feedback[index];
  }

  const correct = Array.isArray(line.correctFeedback) ? line.correctFeedback[index] : "";
  const wrong = Array.isArray(line.wrongFeedback) ? line.wrongFeedback[index] : "";
  const tags = Array.isArray(line.feedbackTags) ? line.feedbackTags[index] : [];

  if (!correct && !wrong) return null;
  return { correct, wrong, tags: Array.isArray(tags) ? tags : [] };
};

resolveMoveFeedback = ({ line, index, expectedSan, playedSan, isCorrect }) => {
  const entry = this.getFeedbackEntry(line, index) || {};
  const explanation = this.sanitizeExplanation((line && line.explanations && line.explanations[index]) || "", expectedSan);

  const normalizedEntry = {
    ...entry,
    why: entry.why || explanation || entry.correct || "",
    correct: entry.correct || explanation || "This move follows the main idea of the position.",
    wrong: entry.wrong || "The position had a stronger continuation.",
    wrongYourMove: entry.wrongYourMove || "Your move looked playable, but it missed the priority of the position.",
    wrongMissed: entry.wrongMissed || explanation || "The stronger move kept the main idea of the position.",
    severity: entry.severity || "Inaccuracy"
  };

  return buildMoveFeedback(normalizedEntry, {
    expectedSan,
    playedSan,
    isCorrect
  });
};

toggleFeedbackExpanded = () => {
  this.setState((prev) => ({ feedbackExpanded: !prev.feedbackExpanded }));
};

getExpectedMovePreview = (expectedSan, fenOverride = null) => {
  if (!expectedSan) return null;

  try {
    const fen = fenOverride || this.state.fen;
    const normalizedFen = !fen || fen === "start" ? null : fen;
    const g = normalizedFen ? new Chess(normalizedFen) : new Chess();
    const beforeFen = normalizedFen || "start";
    const mv = g.move(expectedSan, { sloppy: true });

    if (!mv) return null;

    return {
      san: expectedSan,
      beforeFen: beforeFen,
      afterFen: g.fen(),
      from: mv.from || null,
      to: mv.to || null
    };
  } catch (_) {
    return null;
  }
};

clearFeedbackPreviewTimers = () => {
  if (this._feedbackPreviewTimer) {
    clearTimeout(this._feedbackPreviewTimer);
    this._feedbackPreviewTimer = null;
  }

  if (this._feedbackPreviewReplayTimer) {
    clearTimeout(this._feedbackPreviewReplayTimer);
    this._feedbackPreviewReplayTimer = null;
  }
};

scheduleFeedbackPreviewReplay = (expectedSan) => {
  this.clearFeedbackPreviewTimers();

  this._feedbackPreviewTimer = setTimeout(() => {
    this.setState((prev) => {
      if (!prev.feedbackPreview || prev.feedbackPreview.san !== expectedSan) return null;
      return { feedbackPreviewPosition: "after" };
    });

    this._feedbackPreviewReplayTimer = setTimeout(() => {
      this.setState((prev) => {
        if (!prev.feedbackPreview || prev.feedbackPreview.san !== expectedSan) return null;
        return { feedbackPreviewPosition: "before" };
      }, () => {
        if (!this.state.feedbackPreview || this.state.feedbackPreview.san !== expectedSan) return;
        this.scheduleFeedbackPreviewReplay(expectedSan);
      });
    }, 5000);
  }, 360);
};

openFeedbackPreview = (expectedSan) => {
  if (this.state.viewing) return;
  const preview = this.getExpectedMovePreview(expectedSan);
  if (!preview) return;

  this.clearFeedbackPreviewTimers();

  this.setState({
    feedbackPreview: preview,
    feedbackPreviewPosition: "before"
  }, () => {
    this.scheduleFeedbackPreviewReplay(expectedSan);
  });
};

closeFeedbackPreview = () => {
  this.clearFeedbackPreviewTimers();

  this.setState({
    feedbackPreview: null,
    feedbackPreviewPosition: "before"
  });
};

renderFeedbackPreviewPopover = (expectedSan) => {
  const preview = this.state.feedbackPreview;
  if (!preview || preview.san !== expectedSan || this.state.viewing) return null;

  const boardFen = this.state.feedbackPreviewPosition === "after"
    ? preview.afterFen
    : preview.beforeFen;

  const squareStyles = {};

  if (preview.from) {
    squareStyles[preview.from] = {
      boxShadow: "inset 0 0 0 3px rgba(126, 196, 255, 0.9)"
    };
  }

  if (preview.to) {
    squareStyles[preview.to] = {
      backgroundImage: "radial-gradient(circle at center, rgba(255, 225, 120, 0.98) 0 18%, rgba(255, 225, 120, 0.28) 19 38%, rgba(0,0,0,0) 39%)",
      backgroundRepeat: "no-repeat",
      backgroundPosition: "center",
      backgroundSize: "100% 100%",
      boxShadow: "inset 0 0 0 3px rgba(255, 225, 120, 0.95)"
    };
  }

  return (
    <div className="ot-feedback-preview-popover">
      <div className="ot-feedback-preview-top">
        <span className="ot-feedback-preview-label">Preview</span>
        <span className="ot-feedback-preview-move">{expectedSan}</span>
      </div>
      <div className="ot-feedback-preview-board">
        <Chessboard
          id="opening-feedback-preview"
          width={150}
          position={boardFen || "start"}
          transitionDuration={125}
          orientation={this.getPlayerColor() === "b" ? "black" : "white"}
          draggable={false}
          allowDrag={() => false}
          showNotation={false}
          squareStyles={squareStyles}
          pieceTheme={this.getPieceThemeUrl()}
          {...BOARD_THEMES[this.state.settings.boardTheme || DEFAULT_THEME]}
        />
      </div>
      <div className="ot-feedback-preview-copy">
        {this.state.feedbackPreviewPosition === "after"
          ? ""
          : ""}
      </div>
    </div>
  );
};

getOpeningPuzzles = (openingKey) => {
  return this._openingPuzzleCatalog ? this._openingPuzzleCatalog.getOpeningPuzzlePack(openingKey || this.state.openingKey) : [];
};

getPuzzleProgressStorageKey = (openingKey) => `chessdrills:puzzleProgress:${openingKey || this.state.openingKey}`;

loadSavedPuzzleIndex = (openingKey) => {
  try {
    const raw = window.localStorage.getItem(this.getPuzzleProgressStorageKey(openingKey));
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  } catch (_) {
    return null;
  }
};

saveSavedPuzzleIndex = (openingKey, index) => {
  try {
    window.localStorage.setItem(this.getPuzzleProgressStorageKey(openingKey), String(Math.max(0, Number(index) || 0)));
  } catch (_) {}
};

clearSavedPuzzleIndex = (openingKey) => {
  try {
    window.localStorage.removeItem(this.getPuzzleProgressStorageKey(openingKey));
  } catch (_) {}
};

onPuzzleModeSelect = (e) => {
  const nextMode = e && e.target ? e.target.value : 'puzzles';
  if (!nextMode) return;
  this.setGameMode(nextMode);
};

clearPuzzleWrongTimer = () => {
  clearTimeout(this._puzzleWrongTimer);
  this._puzzleWrongTimer = null;
};

cancelPuzzlePlayback = () => {
  this._puzzleMoveRun += 1;
  this.clearPuzzleWrongTimer();
  this.cancelOpeningMoveMotion();
  clearTimeout(this._autoNextTimer);
  clearTimeout(this._confettiTimer);
  this._autoNextTimer = null;
  this._confettiTimer = null;
};

onPuzzleHintOrSolve = () => {
  if ((this.state.gameMode || 'learn') !== 'puzzles') return;
  if (this._openingMoveAnimations || this.state.puzzleMovePending || this.state.puzzleSolved) return;

  const expected = this.state.puzzleSolution[this.state.puzzleMoveIndex];
  if (!expected) return;

  const fromSquare = String(expected).slice(0, 2);
  const toSquare = String(expected).slice(2, 4);
  const promotion = String(expected).length > 4 ? String(expected).slice(4, 5).toLowerCase() : undefined;

  if (this.state.puzzleHintArmed) {
    this.tryPuzzleMove({ from: fromSquare, to: toSquare, promotion });
    return;
  }

  this.clearPuzzleWrongTimer();
  this.setState({
    puzzleWrongAttempt: null,
    puzzleHintArmed: true,
    puzzleSelectedSquare: fromSquare,
    puzzleLegalTargets: toSquare ? [toSquare] : [],
    puzzleStatus: 'Hint: start with the highlighted piece.'
  });
};

loadPuzzleForOpening = (openingKey, opts) => {
  this.cancelPuzzlePlayback();
  if (!this._openingPuzzleCatalog) {
    const request = this._puzzleLoadRequest = (this._puzzleLoadRequest || 0) + 1;
    if (this.state.puzzleDataState !== "loading") this.setState({
      puzzleDataState: "loading",
      puzzleMovePending: false,
      puzzleWrongAttempt: null,
      puzzleLastMove: null,
      confettiActive: false
    });
    import("./openingTrainer/openingPuzzleCatalog").then((catalog) => {
      if (this._puzzleUnmounted) return;
      this._openingPuzzleCatalog = catalog;
      if (request !== this._puzzleLoadRequest || this.state.gameMode !== "puzzles" || this.state.openingKey !== openingKey) return;
      this.loadPuzzleForOpening(openingKey, opts);
    }).catch(() => {
      if (!this._puzzleUnmounted && request === this._puzzleLoadRequest && this.state.gameMode === "puzzles" && this.state.openingKey === openingKey) {
        this.setState({ puzzleDataState: "error" });
      }
    });
    return;
  }
  if (this.state.puzzleDataState) this.setState({ puzzleDataState: "" });

  const pack = this.getOpeningPuzzles(openingKey);
  const options = opts || {};
  if (!Array.isArray(pack) || pack.length === 0) {
    this.setState({
      puzzlePackSize: 0,
      puzzleIndex: 0,
      puzzleRawId: "",
      puzzleSource: "",
      puzzleRating: 0,
      puzzleThemes: [],
      puzzleFen: "start",
      puzzlePlayerColor: "w",
      puzzleSolution: [],
      puzzleMoveIndex: 0,
      puzzleSolved: false,
      puzzleStatus: "",
      puzzleMistakes: 0,
      puzzleWrongAttempt: null,
      puzzleLastMove: null,
      puzzleMovePending: false,
      puzzleSelectedSquare: null,
      puzzleLegalTargets: [],
      puzzleHintArmed: false,
      confettiActive: false
    });
    return;
  }

  const max = pack.length;
  const savedIndex = this.loadSavedPuzzleIndex(openingKey);
  const nextIndex = Number.isInteger(options.index)
    ? Math.max(0, Math.min(options.index, max - 1))
    : Number.isInteger(savedIndex)
    ? Math.max(0, Math.min(savedIndex, max - 1))
    : options.resetIndex
    ? 0
    : ((Number(this.state.puzzleIndex) || 0) % max);

  const rawPuzzle = pack[nextIndex];
  const prepared = preparePuzzle(rawPuzzle);
  if (!prepared) {
    this.setState({
      puzzlePackSize: max,
      puzzleIndex: nextIndex,
      puzzleStatus: "This puzzle could not be loaded.",
      puzzleSolved: false,
      puzzleWrongAttempt: null,
      puzzleLastMove: null,
      puzzleMovePending: false,
      confettiActive: false,
      puzzleSelectedSquare: null,
      puzzleLegalTargets: []
    });
    return;
  }

  this.saveSavedPuzzleIndex(openingKey, nextIndex);

  this.setState({
    puzzlePackSize: max,
    puzzleIndex: nextIndex,
    puzzleRawId: rawPuzzle.id || "",
    puzzleSource: rawPuzzle.source || "Lichess",
    puzzleRating: Number(rawPuzzle.rating) || 0,
    puzzleThemes: Array.isArray(rawPuzzle.themes) ? rawPuzzle.themes : [],
    puzzleFen: prepared.startFen,
    puzzlePlayerColor: prepared.playerColor || "w",
    puzzleSolution: prepared.solution || [],
    puzzleMoveIndex: 0,
    puzzleSolved: false,
    puzzleStatus: "",
    puzzleMistakes: 0,
    puzzleWrongAttempt: null,
    puzzleLastMove: null,
    puzzleMovePending: false,
    puzzleSelectedSquare: null,
    puzzleLegalTargets: [],
    puzzleHintArmed: false,
    confettiActive: false
  });
};

prevPuzzle = () => {
  const pack = this.getOpeningPuzzles(this.state.openingKey);
  if (!Array.isArray(pack) || pack.length === 0) return;
  const currentIndex = Math.max(0, Number(this.state.puzzleIndex) || 0);
  const prevIndex = Math.max(0, currentIndex - 1);
  this.loadPuzzleForOpening(this.state.openingKey, { index: prevIndex });
};

nextPuzzle = () => {
  const pack = this.getOpeningPuzzles(this.state.openingKey);
  if (!Array.isArray(pack) || pack.length === 0) return;
  const nextIndex = (((Number(this.state.puzzleIndex) || 0) + 1) % pack.length);
  this.loadPuzzleForOpening(this.state.openingKey, { index: nextIndex });
};

retryPuzzle = () => {
  this.loadPuzzleForOpening(this.state.openingKey, { index: Number(this.state.puzzleIndex) || 0 });
};

resetPuzzleProgress = () => {
  this.clearSavedPuzzleIndex(this.state.openingKey);
  this.loadPuzzleForOpening(this.state.openingKey, { index: 0, resetIndex: true });
};

tryPuzzleMove = (move, dragged = false) => {
  if (!move || this._openingMoveAnimations || this.state.puzzleMovePending || this.state.puzzleSolved) return;
  const expected = this.state.puzzleSolution[this.state.puzzleMoveIndex];
  if (!expected) return;

  this.clearPuzzleWrongTimer();
  if (!moveMatchesUci(move, expected)) {
    this.playSfx("illegal");
    this.setState((prev) => ({
      puzzleStatus: "Wrong move. Try again.",
      puzzleMistakes: (Number(prev.puzzleMistakes) || 0) + 1,
      puzzleWrongAttempt: {
        from: move && move.from ? move.from : null,
        to: move && move.to ? move.to : null
      },
      puzzleSelectedSquare: null,
      puzzleLegalTargets: [],
      puzzleHintArmed: false,
      confettiActive: false
    }));
    this._puzzleWrongTimer = setTimeout(() => {
      this._puzzleWrongTimer = null;
      if (this.state.gameMode === "puzzles") this.setState({ puzzleWrongAttempt: null });
    }, 550);
    return;
  }

  const game = new Chess(this.state.puzzleFen);
  const played = game.move(move);
  if (!played) return;

  let nextIndex = (Number(this.state.puzzleMoveIndex) || 0) + 1;
  let solved = nextIndex >= this.state.puzzleSolution.length;
  let status = solved ? "Solved." : "Good. Find the next move.";

  let replyPlayed = null;
  const playerFen = game.fen();
  if (!solved) {
    const reply = this.state.puzzleSolution[nextIndex];
    replyPlayed = game.move({
      from: String(reply || "").slice(0, 2),
      to: String(reply || "").slice(2, 4),
      promotion: String(reply || "").length > 4 ? String(reply || "").slice(4, 5).toLowerCase() : undefined
    });
    if (replyPlayed) nextIndex += 1;
    solved = nextIndex >= this.state.puzzleSolution.length;
    status = solved ? "Solved." : "Keep going.";
  }

  const run = ++this._puzzleMoveRun;
  const isCurrent = () => this._puzzleMoveRun === run && this.state.gameMode === "puzzles";
  const lastMove = replyPlayed || played;
  const finishMove = () => {
    if (!isCurrent()) return;
    const finalState = {
      puzzleFen: game.fen(),
      puzzleMoveIndex: nextIndex,
      puzzleSolved: solved,
      puzzleStatus: status,
      puzzleWrongAttempt: null,
      puzzleLastMove: { from: lastMove.from, to: lastMove.to },
      puzzleMovePending: false,
      puzzleSelectedSquare: null,
      puzzleLegalTargets: [],
      puzzleHintArmed: false
    };

    if (!solved) {
      this.setState(finalState);
      return;
    }

    clearTimeout(this._autoNextTimer);
    clearTimeout(this._confettiTimer);
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wantsConfetti = !!(this.state.settings && this.state.settings.showConfetti) && !reducedMotion;
    const nextPuzzleDelay = wantsConfetti ? 1200 : 450;
    this.setState({ ...finalState, confettiActive: wantsConfetti });

    if (wantsConfetti) {
      this._confettiTimer = setTimeout(() => {
        this._confettiTimer = null;
        if (isCurrent()) this.setState({ confettiActive: false });
      }, 1200);
    }

    this._autoNextTimer = setTimeout(() => {
      this._autoNextTimer = null;
      if (isCurrent()) this.nextPuzzle();
    }, nextPuzzleDelay);
  };

  const landPlayer = () => {
    if (!isCurrent()) return;
    this.playSfx(/[+#]$/.test(played.san || "") ? "check" : played.promotion ? "promote" : played.captured ? "capture" : "moveSelf");
    if (!replyPlayed) {
      finishMove();
      return;
    }
    this.setState({
      puzzleFen: playerFen,
      puzzleLastMove: { from: played.from, to: played.to }
    }, () => {
      if (!isCurrent()) return;
      this._openingReplyTimer = setTimeout(() => {
        this._openingReplyTimer = null;
        if (!isCurrent()) return;
        this.animateOpeningMove(replyPlayed, () => {
          if (!isCurrent()) return;
          this.playSfx(/[+#]$/.test(replyPlayed.san || "") ? "check" : replyPlayed.promotion ? "promote" : replyPlayed.captured ? "capture" : "moveOpponent");
          finishMove();
        });
      }, OPENING_REPLY_DELAY_MS);
    });
  };

  this.setState({
    puzzleMovePending: true,
    puzzleWrongAttempt: null,
    puzzleHintArmed: false,
    puzzleSelectedSquare: null,
    puzzleLegalTargets: []
  }, () => {
    if (!isCurrent()) return;
    // A dragged piece is already at its destination; click-to-move and replies glide.
    if (dragged) landPlayer();
    else this.animateOpeningMove(played, landPlayer);
  });
};

onPuzzleDrop = ({ sourceSquare, targetSquare, piece }, dragged = true) => {
  if (this._openingMoveAnimations || this.state.puzzleMovePending || this.state.puzzleSolved) return null;
  if (!sourceSquare || !targetSquare || !piece) return null;
  if (sourceSquare === targetSquare) {
    this.onPuzzleSquareClick(sourceSquare);
    return null;
  }
  let promotion;
  if ((piece === "wP" && targetSquare.endsWith("8")) || (piece === "bP" && targetSquare.endsWith("1"))) {
    promotion = "q";
  }
  this.tryPuzzleMove({ from: sourceSquare, to: targetSquare, promotion }, dragged);
  return null;
};

onPuzzleSquareClick = (square) => {
  if (this._openingMoveAnimations || this.state.puzzleMovePending || this.state.puzzleSolved) return;
  if (!square) return;
  if (this.state.puzzleWrongAttempt) {
    this.clearPuzzleWrongTimer();
    this.setState({ puzzleWrongAttempt: null });
  }
  const currentFen = this.state.puzzleFen || "start";
  const selected = this.state.puzzleSelectedSquare;
  const turn = this.state.puzzlePlayerColor || "w";
  const pieceColor = getSquarePieceColor(currentFen, square);

  if (!selected) {
    if (pieceColor === turn) {
      this.setState({
        puzzleSelectedSquare: square,
        puzzleLegalTargets: getLegalTargets(currentFen, square)
      });
    }
    return;
  }

  if (selected === square) {
    this.setState({ puzzleSelectedSquare: null, puzzleLegalTargets: [] });
    return;
  }

  if (pieceColor === turn) {
    this.setState({
      puzzleSelectedSquare: square,
      puzzleLegalTargets: getLegalTargets(currentFen, square)
    });
    return;
  }

  const selectedPiece = new Chess(currentFen).get(selected);
  if (!selectedPiece) return;
  this.onPuzzleDrop({
    sourceSquare: selected,
    targetSquare: square,
    piece: selectedPiece.color + selectedPiece.type.toUpperCase()
  }, false);
};

setPuzzleBoardElement = (element) => {
  if (this._puzzleBoardObserver) this._puzzleBoardObserver.disconnect();
  this._puzzleBoardElement = element;
  if (!element) return;

  this.measurePuzzleBoard();
  if (typeof ResizeObserver !== "undefined") {
    this._puzzleBoardObserver = new ResizeObserver(this.measurePuzzleBoard);
    this._puzzleBoardObserver.observe(element);
  }
};

measurePuzzleBoard = () => {
  const element = this._puzzleBoardElement;
  if (!element || !element.clientWidth) return;

  const style = window.getComputedStyle(element);
  const availableWidth = element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  const boardTop = element.getBoundingClientRect().top + window.scrollY + element.clientTop + (parseFloat(style.paddingTop) || 0);
  const availableHeight = this.state.isMobile ? availableWidth : Math.max(260, window.innerHeight - boardTop - 16);
  const puzzleBoardMaxSize = Math.max(1, Math.floor(Math.min(availableWidth, availableHeight)));
  if (puzzleBoardMaxSize !== this.state.puzzleBoardMaxSize) this.setState({ puzzleBoardMaxSize });
};

renderPuzzleMode = () => {
  const opening = OPENING_SETS[this.state.openingKey] || {};
  const openingLabel = (opening && (opening.name || opening.title || opening.label)) || this.state.openingKey;
  const tags = getOpeningPuzzleTagHints(this.state.openingKey);
  const mobileViewportWidth = (() => {
    try {
      return typeof window !== "undefined" ? Number(window.innerWidth) || 0 : 0;
    } catch (_) {
      return 0;
    }
  })();
  const mobilePuzzleBoardMaxWidth = this.state.isMobile
    ? Math.max(260, mobileViewportWidth - 40)
    : 0;
  const preferredBoardWidth = this.state.isMobile
    ? Math.min(this.state.mobileBoardSize || this.state.boardSize, mobilePuzzleBoardMaxWidth || (this.state.mobileBoardSize || this.state.boardSize))
    : this.state.boardSize;
  const boardWidth = this.state.isMobile
    ? Math.min(preferredBoardWidth, this.state.puzzleBoardMaxSize || preferredBoardWidth)
    : this.getTrainingBoardWidth();
  const currentMode = this.state.gameMode || "learn";
  const modeClass = ` ot-mode-${currentMode}`;
  const hasPack = this.state.puzzlePackSize > 0;
  const puzzleStatus = this.state.puzzleStatus || (this.state.puzzleSolved ? "Solved." : "Solve the puzzle.");
  const currentPuzzleNumber = hasPack ? this.state.puzzleIndex + 1 : 0;
  const packProgressPct = hasPack ? Math.max(0, Math.min(100, Math.round((currentPuzzleNumber / this.state.puzzlePackSize) * 100))) : 0;
  const squareStyles = {};
  if (this.state.puzzleLastMove) {
    const { from, to } = this.state.puzzleLastMove;
    squareStyles[from] = { backgroundColor: "rgba(255, 215, 0, 0.45)" };
    squareStyles[to] = { backgroundColor: "rgba(255, 215, 0, 0.45)" };
  }
  const selected = this.state.puzzleSelectedSquare;
  if (selected) {
    squareStyles[selected] = {
      ...(squareStyles[selected] || {}),
      boxShadow: "inset 0 0 0 3px rgba(69, 208, 123, 0.9)"
    };
  }
  if (this.state.puzzleLegalTargets && this.state.puzzleLegalTargets.length) {
    for (const toSq of this.state.puzzleLegalTargets) {
      squareStyles[toSq] = {
        ...(squareStyles[toSq] || {}),
        backgroundImage: "radial-gradient(circle at center, rgba(69, 208, 123, 0.72) 18%, rgba(0,0,0,0) 20%)",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
        backgroundSize: "100% 100%"
      };
    }
  }
  if (this.state.puzzleWrongAttempt && this.state.puzzleWrongAttempt.to) {
    squareStyles[this.state.puzzleWrongAttempt.to] = {
      ...(squareStyles[this.state.puzzleWrongAttempt.to] || {}),
      boxShadow: "inset 0 0 0 999px rgba(255, 64, 64, 0.16)"
    };
  }

  const orientation = (this.state.puzzlePlayerColor || "w") === "b" ? "black" : "white";
  const puzzleHint = this.state.puzzleHintArmed && !this.state.puzzleSolved && !this.state.puzzleWrongAttempt ? this.state.puzzleSolution[this.state.puzzleMoveIndex] : null;
  const puzzleBoard = (
    <div className={this.state.isMobile ? "ot-board ot-puzzle-board-frame" : "ot-board"} ref={this.state.isMobile ? this.setPuzzleBoardElement : this.setTrainingBoardElement}>
      {!this.state.isMobile && (
        <div className="ot-board-head">
          <select className="ot-opening-select" value={this.state.openingKey} onChange={this.setOpeningKey} aria-label="Opening">
            {Object.keys(OPENING_SETS).map((k) => {
              const s = OPENING_SETS[k];
              const label = (s && (s.name || s.title || s.label)) || k;
              return <option key={k} value={k}>{label}</option>;
            })}
          </select>
        </div>
      )}
      <div className={"ot-board-inner ot-opening-board-motion hint-motion-board" + (this.state.isMobile ? "" : " ot-board-with-evaluation")} ref={this._openingBoardRef} data-hint-piece={puzzleHint ? puzzleHint.slice(0, 2) : undefined}>
        <HintPieceMotion square={puzzleHint && puzzleHint.slice(0, 2)} />
        <BoardErrorBoundary onReset={this.resetBoardRender}>
          <AnnotatedChessboard
            id="opening-puzzle-board"
            key={`puzzle:${this.state.puzzleRawId || "none"}:${this.state.boardRenderToken}`}
            width={boardWidth}
            position={this.state.puzzleFen || "start"}
            transitionDuration={0}
            onDrop={this.onPuzzleDrop}
            allowDrag={({ piece }) => {
              if (this._openingMoveAnimations || this.state.puzzleMovePending || this.state.puzzleSolved) return false;
              const turn = this.state.puzzlePlayerColor || "w";
              return !!piece && piece[0].toLowerCase() === turn;
            }}
            orientation={orientation}
            showNotation={true}
            squareStyles={squareStyles}
            onSquareClick={this.onPuzzleSquareClick}
            onSquareRightClick={this.onSquareRightClick}
            pieceTheme={this.getPieceThemeUrl()}
            {...BOARD_THEMES[this.state.settings.boardTheme || DEFAULT_THEME]}
          />
        </BoardErrorBoundary>
        {puzzleHint && <HintMoveArrow move={puzzleHint} orientation={orientation} id="opening-puzzle-hint" />}
        {this.renderWrongMoveMarker(this.state.puzzleWrongAttempt?.to, orientation, boardWidth)}
      </div>
    </div>
  );

  const mobileMenu = this.state.mobileHeaderMenu ? (
    <div className="ot-mobile-menu ot-puzzle-mobile-menu" onClick={(e) => e.stopPropagation()}>
      {this.state.mobileHeaderMenu === "mode" ? (
        <>
          <div className="ot-puzzle-mobile-menu-title">Mode</div>
          <div className="ot-puzzle-mobile-menu-list">
            <button className={"ot-puzzle-mobile-menu-item" + (currentMode === "learn" ? " active" : "")} type="button" onClick={() => { this.setGameMode("learn"); this.closeMobileHeaderMenu(); }}>
              <span><span role="img" aria-label="learn">📘</span> Learn</span>
            </button>
            <button className={"ot-puzzle-mobile-menu-item" + (currentMode === "practice" ? " active" : "") + (!this.canTrainOpening() ? " locked" : "")} type="button" onClick={() => { if (this.canTrainOpening()) this.setGameMode("practice"); else this.openMemberGate("practice"); this.closeMobileHeaderMenu(); }}>
              <span><span role="img" aria-label="practice">🎯</span> Practice</span>
            </button>
            <button className={"ot-puzzle-mobile-menu-item" + (currentMode === "drill" ? " active" : "") + (!this.canTrainOpening() ? " locked" : "")} type="button" onClick={() => { if (this.canTrainOpening()) this.setGameMode("drill"); else this.openMemberGate("drill"); this.closeMobileHeaderMenu(); }}>
              <span><span role="img" aria-label="drill">🔥</span> Drill</span>
            </button>
            <button className={"ot-puzzle-mobile-menu-item" + (currentMode === "puzzles" ? " active" : "")} type="button" onClick={() => { this.setGameMode("puzzles"); this.closeMobileHeaderMenu(); }}>
              <span><span role="img" aria-label="puzzles">🧩</span> Puzzles</span>
            </button>
            {hasPack ? (
              <>
                <button className="ot-puzzle-mobile-menu-item" type="button" onClick={() => { this.retryPuzzle(); this.closeMobileHeaderMenu(); }}>
                  <span>Retry puzzle</span>
                </button>
                <button className="ot-puzzle-mobile-menu-item" type="button" onClick={() => { this.resetPuzzleProgress(); this.closeMobileHeaderMenu(); }} disabled={currentPuzzleNumber <= 1}>
                  <span>Reset progress</span>
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div className="ot-puzzle-mobile-menu-title">Opening</div>
          <select
            className="ot-select ot-puzzle-mobile-menu-select"
            value={this.state.openingKey}
            onChange={(e) => {
              this.setOpeningKey(e);
              this.closeMobileHeaderMenu();
            }}
          >
            {Object.keys(OPENING_SETS).map((k) => {
              const s = OPENING_SETS[k];
              const label = (s && (s.name || s.title || s.label)) || k;
              return <option key={k} value={k}>{label}</option>;
            })}
          </select>
        </>
      )}
    </div>
  ) : null;

  if (this.state.isMobile) {
    return (
      <div className={"ot-container ot-mobile ot-puzzle-mobile-root" + modeClass}>
        <OpeningTrainerConfetti active={this.state.confettiActive} />
        <div className="ot-puzzle-mobile-shell">
          {mobileMenu}

          <div className="ot-puzzle-mobile-topbar">
            <div className="ot-puzzle-mobile-topbar-left">
              <button className="ot-icon-btn ot-mobile-back ot-puzzle-mobile-back" onClick={this.goHome} title="Back" aria-label="Back">
                ←
              </button>
              <div className="ot-puzzle-mobile-titleblock">
                <div className="ot-puzzle-mobile-kicker"><span role="img" aria-label="puzzles">🧩</span> Puzzles</div>
                <button className="ot-puzzle-mobile-openingbtn" type="button" onClick={() => this.toggleMobileHeaderMenu("opening")}>
                  {openingLabel}
                </button>
              </div>
            </div>
            <div className="ot-puzzle-mobile-count">
              {hasPack ? `Puzzle ${currentPuzzleNumber} of ${this.state.puzzlePackSize}` : this.state.puzzleDataState === "loading" ? "Loading puzzles…" : "No pack loaded"}
            </div>
          </div>

          <div className="ot-puzzle-mobile-progress">
            <div className="ot-progress-bar ot-progress-bar-top">
              <div className="ot-progress-fill ot-progress-fill-puzzles" style={{ width: packProgressPct + "%" }} />
            </div>
          </div>

          {hasPack ? (
            <div className="ot-puzzle-mobile-statuswrap">
              <div className={"ot-puzzle-status ot-puzzle-status-mobile" + (this.state.puzzleSolved ? " solved" : "")}>{puzzleStatus}</div>
            </div>
          ) : (
            <div className="ot-puzzle-mobile-statuswrap">
              <div className="ot-puzzle-empty-title">{this.state.puzzleDataState === "loading" ? "Loading puzzles…" : this.state.puzzleDataState === "error" ? "Could not load puzzles." : "No puzzles available for this opening."}</div>
              <div className="ot-puzzle-empty-copy">{this.state.puzzleDataState === "loading" ? "" : this.state.puzzleDataState === "error" ? "Switch modes and try again." : "Choose another opening or try again later."}</div>
              {tags && tags.length ? (
                <div className="ot-puzzle-tags ot-puzzle-tags-compact ot-puzzle-tags-mobile">
                  {tags.slice(0, 3).map((tag) => <span key={tag} className="ot-puzzle-tag">{tag}</span>)}
                </div>
              ) : null}
            </div>
          )}

          <div className="ot-puzzle-mobile-boardcard">
            {puzzleBoard}
          </div>

          {hasPack ? (
            <div className="ot-puzzle-mobile-dock">
              <div className="ot-puzzle-mobile-dock-left">
                <button
                  className={"ot-icon-btn ot-mobile-icon ot-compact-icon-btn" + (this.state.puzzleHintArmed ? " ot-hint-btn-on" : "")}
                  type="button"
                  onClick={this.onPuzzleHintOrSolve}
                  title={this.state.puzzleHintArmed ? "Solve" : "Hint"}
                  aria-label={this.state.puzzleHintArmed ? "Solve" : "Hint"}
                  disabled={this.state.puzzleMovePending || this.state.puzzleSolved}
                >
                  <span aria-hidden="true">{this.state.puzzleHintArmed ? "✓" : "💡"}</span>
                </button>
                <button
                  className="ot-icon-btn ot-mobile-icon ot-compact-icon-btn"
                  type="button"
                  onClick={this.retryPuzzle}
                  title="Retry"
                  aria-label="Retry"
                >
                  <span aria-hidden="true">↻</span>
                </button>
              </div>
              <div className="ot-puzzle-mobile-dock-center">
                <button className="ot-button ot-button-small ot-puzzle-mobile-dockbtn" type="button" onClick={() => this.toggleMobileHeaderMenu("mode")}>Mode</button>
              </div>
              <div className="ot-puzzle-mobile-dock-right">
                <button className="ot-icon-btn" type="button" onClick={this.prevPuzzle} disabled={currentPuzzleNumber <= 1}>‹</button>
                <button className="ot-icon-btn" type="button" onClick={this.nextPuzzle}>›</button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={"ot-container" + modeClass}>
      <OpeningTrainerConfetti active={this.state.confettiActive} />
      <TopNav title="Chess Opening Drills" />

      <div className="ot-top-line">
        <div className="ot-top-line-row"><div className="ot-top-line-count" /></div>
        <div className="ot-progress-bar ot-progress-bar-top">
          <div className="ot-progress-fill ot-progress-fill-puzzles" style={{ width: packProgressPct + "%" }} />
        </div>
      </div>

      <div className="ot-main ot-puzzle-workspace" style={{ "--ot-preferred-board-width": `${this.state.boardSize}px` }}>
        {puzzleBoard}

        <div className="ot-side" style={{ "--ot-rendered-board-size": `${boardWidth}px` }}>
          <div className="ot-panel">
            <div className="ot-panel-body">
              <div className="ot-coach">
                <div className="ot-coach-head">
                  <div className="ot-coach-left">
                    <div className="ot-coach-title">
                      <span className="ot-mode-pill" title={openingLabel}><span role="img" aria-label="puzzles">🧩</span> Puzzles</span>
                    </div>
                  </div>
                  {hasPack && (
                    <div className="ot-card-head-right">
                      <span className="ot-mini-count" title={`Puzzle ${currentPuzzleNumber} of ${this.state.puzzlePackSize}`}>{currentPuzzleNumber}/{this.state.puzzlePackSize}</span>
                      <div className="ot-drill-stats">
                        <div className="ot-drill-stat">
                          <div className="ot-drill-label">Rating</div>
                          <div className="ot-drill-value">{this.state.puzzleRating || "-"}</div>
                        </div>
                        <div className="ot-drill-stat">
                          <div className="ot-drill-label">Mistakes</div>
                          <div className="ot-drill-value">{this.state.puzzleMistakes || 0}</div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
                <div className={"ot-bubble" + (hasPack && this.state.puzzleSolved ? " ot-puzzle-bubble-solved" : "")} role="status">
                  <div className="ot-bubble-row">
                    {this.renderCoachAvatar("puzzles")}
                    <div className="ot-coach-copy">
                      <div className="ot-coach-text">
                        {hasPack ? puzzleStatus : (
                          <>
                            <div className="ot-puzzle-empty-title">{this.state.puzzleDataState === "loading" ? "Loading puzzles…" : this.state.puzzleDataState === "error" ? "Could not load puzzles." : "No puzzles available for this opening."}</div>
                            <div className="ot-puzzle-empty-copy">{this.state.puzzleDataState === "loading" ? "" : this.state.puzzleDataState === "error" ? "Switch modes and try again." : "Choose another opening or try again later."}</div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                {!hasPack && tags && tags.length ? (
                  <div className="ot-puzzle-tags ot-puzzle-tags-compact ot-puzzle-tags-minimal">
                    {tags.slice(0, 4).map((tag) => <span key={tag} className="ot-puzzle-tag">{tag}</span>)}
                  </div>
                ) : null}
              </div>

              {this.renderModePanel()}

              {hasPack && (
                <div className="ot-dock">
                  <div className="ot-dock-left">
                    <button
                      className={"ot-icon-btn ot-compact-icon-btn" + (this.state.puzzleHintArmed ? " ot-hint-btn-on" : "")}
                      type="button"
                      onClick={this.onPuzzleHintOrSolve}
                      title={this.state.puzzleHintArmed ? "Solve" : "Hint"}
                      aria-label={this.state.puzzleHintArmed ? "Solve" : "Hint"}
                      disabled={this.state.puzzleMovePending || this.state.puzzleSolved}
                    >
                      <span aria-hidden="true">{this.state.puzzleHintArmed ? "✓" : "💡"}</span>
                    </button>
                    <button
                      className="ot-icon-btn ot-compact-icon-btn"
                      type="button"
                      onClick={this.retryPuzzle}
                      title="Retry"
                      aria-label="Retry"
                    >
                      <span aria-hidden="true">↻</span>
                    </button>
                  </div>
                  <div className="ot-dock-center">
                    <button className="ot-button ot-button-small ot-button-dock" type="button" onClick={this.resetPuzzleProgress} disabled={currentPuzzleNumber <= 1}>Reset progress</button>
                  </div>
                  <div className="ot-dock-right">
                    <button className="ot-icon-btn ot-compact-icon-btn" type="button" onClick={this.prevPuzzle} disabled={currentPuzzleNumber <= 1} title="Previous puzzle" aria-label="Previous puzzle">‹</button>
                    <button className="ot-icon-btn ot-compact-icon-btn" type="button" onClick={this.nextPuzzle} title="Next puzzle" aria-label="Next puzzle">›</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

renderMoveFeedbackCard = () => {
  const feedback = this.state.lastMoveFeedback;
  if (!feedback || !feedback.text) return null;

  const isWrong = feedback.kind === "wrong";
  const expanded = !!this.state.feedbackExpanded;

  return (
    <div className={`ot-move-feedback ${isWrong ? "is-wrong" : "is-correct"}`}>
      <div className="ot-move-feedback-head">
        <div className="ot-move-feedback-head-left">
          <div className="ot-move-feedback-title-row">
            <div className="ot-move-feedback-title">{feedback.title}</div>
            {isWrong && feedback.severity ? (
              <span className="ot-move-feedback-severity">{feedback.severity}</span>
            ) : null}
          </div>
          {!isWrong ? (
            <div className="ot-move-feedback-correct-copy">
              <div className="ot-move-feedback-text">{this.renderExplanationTokens(feedback.text)}</div>
            </div>
          ) : null}
        </div>
        {isWrong && feedback.played && feedback.expected ? (
          <div className="ot-move-feedback-san">
            <span className="ot-move-feedback-san-played">Played {feedback.played}</span>
            <span
              className="ot-move-feedback-best-wrap"
              onMouseEnter={() => this.openFeedbackPreview(feedback.expected)}
              onMouseLeave={this.closeFeedbackPreview}
              onFocus={() => this.openFeedbackPreview(feedback.expected)}
              onBlur={this.closeFeedbackPreview}
            >
              <button
                type="button"
                className="ot-move-feedback-san-best ot-move-feedback-san-best-btn"
              >
                Best {feedback.expected}
              </button>
              {this.renderFeedbackPreviewPopover(feedback.expected)}
            </span>
          </div>
        ) : null}
      </div>

      {isWrong ? (
        <div className="ot-move-feedback-sections">
          <div className="ot-move-feedback-section">
            <div className="ot-move-feedback-label">Your move</div>
            <div className="ot-move-feedback-text">{this.renderExplanationTokens(feedback.yourMove || feedback.text)}</div>
          </div>
          <div className="ot-move-feedback-section">
            <div className="ot-move-feedback-label">What it missed</div>
            <div className="ot-move-feedback-text">{this.renderExplanationTokens(feedback.missed || feedback.text)}</div>
          </div>
        </div>
      ) : null}

      {isWrong && this.state.solveArmed ? (
        <div className="ot-move-feedback-why">
          <div className="ot-move-feedback-label">Fallback</div>
          <div className="ot-move-feedback-text">The move is highlighted now. Press ✓ to play it and keep the line moving.</div>
        </div>
      ) : null}

      {expanded && feedback.why ? (
        <div className="ot-move-feedback-why">
          <div className="ot-move-feedback-label">Why</div>
          <div className="ot-move-feedback-text">{this.renderExplanationTokens(feedback.why)}</div>
        </div>
      ) : null}

      <div className="ot-move-feedback-footer">
        {Array.isArray(feedback.tags) && feedback.tags.length ? (
          <div className="ot-move-feedback-tags">
            {feedback.tags.map((tag) => (
              <span key={tag} className="ot-move-feedback-tag">{tag}</span>
            ))}
          </div>
        ) : <div />}

        {feedback.why ? (
          <button
            type="button"
            className="ot-move-feedback-why-toggle"
            onClick={this.toggleFeedbackExpanded}
          >
            {expanded ? "Hide why" : "Why?"}
          </button>
        ) : null}
      </div>
    </div>
  );
};

getOpeningDisplayName = () => {
  const s = OPENING_SETS[this.state.openingKey];
  return (s && (s.name || s.title || s.label)) || this.state.openingKey;
};

truncateHeaderLabel = (value, max = 34) => {
  const str = String(value || "").replace(/\s+/g, " ").trim();
  if (!str) return "";
  return str.length > max ? `${str.slice(0, max - 1).trim()}…` : str;
};

renderCoachAvatar = (mode) => {
  const coach = getCoachConfig({ mode, openingKey: this.state.openingKey, coachTheme: this.state.settings && this.state.settings.coachTheme });

  return (
    <div className="ot-buddy ot-buddy-image" title={coach.title}>
      <img className="ot-buddy-img" src={coach.src} alt={coach.alt} draggable="false" />
    </div>
  );
};

renderCoachBubble = (line) => {
  if (!line) return null;

  const mode = this.state.gameMode || "learn";
  const unlocked =
    mode === "learn"
      ? true
      : mode === "practice"
      ? !!this.state.mistakeUnlocked || !!this.state.helpUsed
      : false;

  const coachIndex = this.getViewIndex();
  const raw = unlocked
    ? line.explanations[coachIndex] || ""
    : mode === "drill"
    ? "No help in Drill Mode"
    : "What's the best move?";

  const text = unlocked ? this.stripMovePrefix(raw) : raw;

  return (
    <>
      {this.renderTranspositionNotice()}
      <div className="ot-bubble">
        <div className="ot-bubble-row">
          {this.renderCoachAvatar(mode)}
          <div className="ot-coach-copy">
            <div className="ot-coach-text">{this.renderExplanationTokens(text)}</div>
          </div>
        </div>
      </div>
    </>
  );
};

renderTranspositionNotice = () => {
  const notice = this.state.transpositionNotice;
  if (!notice || !notice.text) return null;

  return (
    <div className="ot-transposition-notice" role="status" aria-live="polite">
      <span className="ot-transposition-notice-label">Transposed</span>
      <span className="ot-transposition-notice-text">{notice.text}</span>
    </div>
  );
};

renderCoachArea = (line, doneYourMoves, totalYourMoves, expectedSan) => {
  if (!line) return null;

  const mode = this.state.gameMode || "learn";

  const unlocked = mode === "learn" ? true : mode === "practice" ? (!!this.state.mistakeUnlocked || !!this.state.helpUsed) : false;

  const coachIndex = this.getViewIndex();
  const raw = unlocked ? (line.explanations[coachIndex] || "") : mode === "drill" ? "No help in Drill Mode" : "What's the best move?";
  const text = unlocked ? this.stripMovePrefix(raw) : raw;
  const openingDisplayName = this.getOpeningDisplayName();
  const currentLineNumber = getLineNumberForLines(this.state.openingKey, this.getLines(), this.state.lineId);
  const lineMenuLabel = ((mode === "learn" || mode === "drill") && currentLineNumber) ? `#${currentLineNumber}` : "Lines";
  const prestigeSummary = this.getOpeningPrestigeSummary();
  const prestigeCount = getOpeningPrestigeCount(this.state.progress, this.state.openingKey);
  const showPrestigeChip = (prestigeSummary.isComplete || prestigeCount > 0) && (!this.state.userHasPlayedThisLine || this.state.completed);

  return (
    <div className="ot-coach" style={{ position: "relative" }}>
      <div className="ot-coach-head">
        <div className="ot-coach-left">
          <div className="ot-coach-title">
            <button className="ot-mode-pill ot-pill-btn" onClick={() => this.toggleMobileHeaderMenu("mode")} title="Mode" aria-label="Mode">
              {mode === "learn" ? (
                <>
                  <span role="img" aria-label="learn">📘</span> Learn
                </>
              ) : mode === "practice" ? (
                <>
                  <span role="img" aria-label="practice">🎯</span> Practice
                </>
              ) : mode === "practice" ? (
                <>
                  <span role="img" aria-label="practice">🎯</span> Practice
                </>
              ) : mode === "drill" ? (
                <>
                  <span role="img" aria-label="drill">🔥</span> Drill
                </>
              ) : (
                <>
                  <span role="img" aria-label="puzzles">🧩</span> Puzzles
                </>
              )}
            </button>
            {this.state.isMobile ? (
              <button className="ot-open-pill ot-pill-btn" onClick={() => this.toggleMobileHeaderMenu("opening")} title="Opening" aria-label="Opening">{openingDisplayName} ▾</button>
            ) : null}
            <button className="ot-line-pill ot-pill-btn" onClick={() => this.toggleMobileHeaderMenu("line")} title="Select line" aria-label="Line selector"><span className="ot-pill-label-ellipsis">{lineMenuLabel}</span> <span className="ot-pill-caret">▾</span></button>
          </div>
        </div>

        <div className="ot-card-head-right">
          {showPrestigeChip ? this.renderPrestigeChip({ count: prestigeCount, isReady: prestigeSummary.isComplete, compact: true }) : null}
          <span className="ot-mini-count">
            {doneYourMoves}/{totalYourMoves}
          </span>
          {mode === "drill" ? (
            <div className="ot-drill-stats">
              <div className="ot-drill-stat">
                <div className="ot-drill-label">Score</div>
                <div className="ot-drill-value">{Number(this.state.drillStreak) || 0}</div>
              </div>
              <div className="ot-drill-stat">
                <div className="ot-drill-label">High</div>
                <div className="ot-drill-value">{Number(this.state.drillBestAllTime) || 0}</div>
              </div>
            </div>
          ) : null}

      {!this.state.isMobile && this.state.mobileHeaderMenu ? (
        <div
          className="ot-desktop-pill-menu"
          ref={(el) => (this._desktopMenuEl = el)}
          onClick={(e) => e.stopPropagation()}
          style={{ position: "absolute", top: 44, right: 12, width: 280, maxHeight: 360, overflowY: "auto", padding: 10, borderRadius: 14, background: "rgba(10, 10, 12, 0.96)", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 16px 40px rgba(0,0,0,0.45)", zIndex: 9999 }}
        >
          {this.state.mobileHeaderMenu === "mode" ? (
            <>
              <div className="ot-mobile-menu-title">Mode</div>
              <div className="ot-mode-list">
                <button className="ot-mode-item" onClick={() => { this.setGameMode("learn"); this.closeMobileHeaderMenu(); }}>
                  <span><span role="img" aria-label="learn">📘</span> Learn</span>
                  <span />
                </button>

                <button
                  className={"ot-mode-item" + (!this.canTrainOpening() ? " locked" : "")}
                  onClick={() => { this.setGameMode("practice"); this.closeMobileHeaderMenu(); }}
                >
                  <span><span role="img" aria-label="practice">🎯</span> Practice</span>
                  <span>{!this.canTrainOpening() ? "Member" : ""}</span>
                </button>

                <button
                  className={"ot-mode-item" + (!this.canTrainOpening() ? " locked" : "")}
                  onClick={() => { this.setGameMode("drill"); this.closeMobileHeaderMenu(); }}
                >
                  <span><span role="img" aria-label="drill">🔥</span> Drill</span>
                  <span>{!this.canTrainOpening() ? "Member" : ""}</span>
                </button>

                <button
                  className={"ot-mode-item" + ((this.state.gameMode || "learn") === "puzzles" ? " active" : "")}
                  onClick={() => { this.setGameMode("puzzles"); this.closeMobileHeaderMenu(); }}
                >
                  <span><span role="img" aria-label="puzzles">🧩</span> Puzzles</span>
                  <span />
                </button>
              </div>
            </>
          ) : this.state.mobileHeaderMenu === "opening" ? (
            <>
              <div className="ot-mobile-menu-title">Opening</div>
              <select
                className="ot-select"
                value={this.state.openingKey}
                onChange={(e) => {
                  this.setOpeningKey(e);
                  this.closeMobileHeaderMenu();
                }}
              >
                {Object.keys(OPENING_SETS).map((k) => {
                  const s = OPENING_SETS[k];
                  const label = (s && (s.name || s.title || s.label)) || k;
                  return (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  );
                })}
              </select>
            </>
          ) : (
            <>
              <div className="ot-mobile-menu-title">Line</div>
              <select
                className="ot-line-select ot-line-select-compact"
                value={this.state.linePicker}
                onChange={(e) => {
                  this.setLinePicker(e);
                  this.closeMobileHeaderMenu();
                }}
              >
                <option value="random">Random line</option>
                <option value="__divider__" disabled>
                  ─────────
                </option>

                {this.renderLineSelectOptions()}
              </select>
            </>
          )}
        </div>
      ) : null}

</div>
      </div>

      {this.renderTranspositionNotice()}

      <div className="ot-bubble">
        <div className="ot-bubble-row">
          {this.renderCoachAvatar(mode)}
          <div className="ot-coach-copy">
            <div className="ot-coach-text">{this.renderExplanationTokens(text)}</div>
          </div>
        </div>
      </div>
      {this.renderMoveFeedbackCard()}
      {this.renderCompletionRewardCard()}
      {this.renderPrestigeCard()}
    </div>
  );
};
  openMyGames = () => {
    try {
      trackEvent("my_games_click", { location: "opening_completion_card" }, this.props.user);
      if (this.props && this.props.history && this.props.history.push) {
        this.props.history.push("/my-games");
      }
    } catch (_) {
      // ignore
    }
  };

  renderCompletionRewardCard = () => {
    const showCleanReward = this.state.gameMode === "learn" && this.state.completed && (this.state.learnRewardPending || this.state.learnNextReady);
    if (!showCleanReward) return null;

    const openingName = this.getOpeningDisplayName();
    const lines = this.getLines();
    const currentLineNumber = getLineNumberForLines(this.state.openingKey, lines, this.state.lineId);
    const nextLineId = pickNextOrderedLearnLineId({
      openingKey: this.state.openingKey,
      lines,
      learnProgress: this.state.learnProgress,
      currentLineId: this.state.lineId,
      advancePastCurrent: true
    });
    const nextLineNumber = nextLineId ? getLineNumberForLines(this.state.openingKey, lines, nextLineId) : null;
    const summary = this.getOpeningPrestigeSummary();
    const progressLabel = `${summary.completed}/${summary.total}`;

    return (
      <div className="ot-completion-toast" role="status" aria-live="polite">
        <div className="ot-completion-toast-glow" aria-hidden="true" />

        <div className="ot-completion-toast-top">
          <div className="ot-completion-pill">Clean run</div>
          <div className="ot-completion-progress-chip">{progressLabel}</div>
        </div>

        <div className="ot-completion-title-row">
          <div className="ot-completion-burst" aria-hidden="true">✦</div>
          <div className="ot-completion-title-wrap">
            <div className="ot-completion-title">{openingName}{currentLineNumber ? ` #${currentLineNumber}` : ""} locked in</div>
            <div className="ot-completion-copy">{nextLineNumber ? `Next line ready: #${nextLineNumber}` : "Course progress updated"}</div>
          </div>
        </div>

        <div className="ot-completion-actions ot-completion-actions-inline">
          <button
            className="ot-button ot-button-small ot-completion-btn ot-completion-btn-primary"
            type="button"
            onClick={this.nextLine}
            disabled={!this.state.learnNextReady}
            title={this.state.learnNextReady ? "Pick the next line" : "Confetti is still finishing"}
          >
            {nextLineNumber ? `Next #${nextLineNumber}` : "Next line"}
          </button>

          <button
            className="ot-button ot-button-small ot-completion-btn"
            type="button"
            onClick={() => this.setGameMode("practice")}
          >
            Practice
          </button>

          <button
            className="ot-button ot-button-small ot-completion-btn"
            type="button"
            onClick={this.openMyGames}
          >
            Game Review
          </button>
        </div>
      </div>
    );
  };

  getPrestigeCourseLines = () => {
    const set = OPENING_SETS[this.state.openingKey];
    return (set && Array.isArray(set.lines)) ? set.lines : [];
  };

  getOpeningPrestigeSummaryFor = (progress, learnProgress, openingKey = this.state.openingKey) => {
    const set = OPENING_SETS[openingKey] || OPENING_SETS.london;
    const lines = (set && Array.isArray(set.lines)) ? set.lines : [];
    return getOpeningCompletionSummary(progress, learnProgress, openingKey, lines);
  };

  getOpeningPrestigeSummary = () => {
    return this.getOpeningPrestigeSummaryFor(this.state.progress, this.state.learnProgress, this.state.openingKey);
  };

  prestigeCurrentOpening = () => {
    const openingKey = this.state.openingKey;
    const courseLines = this.getPrestigeCourseLines();
    const summary = getOpeningCompletionSummary(this.state.progress, this.state.learnProgress, openingKey, courseLines);
    if (!summary.isComplete) return;

    const progress = {
      ...this.state.progress,
      lines: { ...(this.state.progress && this.state.progress.lines) },
      openings: { ...(this.state.progress && this.state.progress.openings) }
    };
    const learnProgress = {
      ...this.state.learnProgress,
      openings: { ...((this.state.learnProgress && this.state.learnProgress.openings) || {}) }
    };

    prestigeOpeningCourse(progress, learnProgress, openingKey, courseLines);

    saveProgress(progress);
    saveLearnProgress(learnProgress);

    const nextId = pickDefaultLearnLineId(openingKey, courseLines);

    this.setState(
      {
        progress,
        learnProgress,
        gameMode: "learn",
        linePicker: "random",
        lineId: nextId,
        sessionLineId: null,
        practiceForceRepeat: false,
        prevPracticeLineId: null,
        prevLearnLineId: null,
        learnRecentLineIds: [],
        learnStartFromIntroPending: false,
        learnForceRepeat: false,
        learnRewardPending: false,
        learnNextReady: false,
        userHasPlayedThisLine: false,
        helpUsed: false,
        mistakeUnlocked: false,
        lastMistake: null,
        lastMoveFeedback: null,
        feedbackExpanded: false,
        completed: false,
        confettiActive: false,
        wrongAttempt: null,
        wrongAttemptCount: 0,
        showHint: false,
        solveArmed: false,
        hintFromSquare: null,
        hintToSquare: null,
        selectedSquare: null,
        coachHighlight: null,
        legalTargets: [],
        viewing: false,
        viewIndex: 0,
        lastMove: null,
        modePanelVisible: true,
        transpositionNotice: null,
        prestigeJustUnlocked: false
      },
      () => {
        this.resetLine(false);
        this.playAutoMovesIfNeeded();
      }
    );

    return { progress, learnProgress, nextId, summary };
  };

  renderPrestigeChip = ({ count = 0, isReady = false, compact = false } = {}) => {
    const prestigeCount = Math.max(0, Number(count) || 0);
    const ready = !!isReady;
    if (!prestigeCount && !ready) return null;

    const hasRank = prestigeCount > 0;
    const chipClassName = "ot-prestige-chip" + (ready ? " is-ready" : "") + (hasRank ? " has-rank" : "") + (compact ? " is-compact" : "");
    const chipTitle = hasRank ? `Prestige ${toRomanNumeral(prestigeCount)}` : ready ? "Prestige ready" : "Prestige";

    return (
      <span className={chipClassName} title={chipTitle}>
        <span className="ot-prestige-chip-icon">✦</span>
        <span className="ot-prestige-chip-copy">
          {compact ? null : <span className="ot-prestige-chip-label">{hasRank ? "Prestige" : "Ready"}</span>}
          {hasRank ? <span className="ot-prestige-chip-rank">{toRomanNumeral(prestigeCount)}</span> : null}
        </span>
      </span>
    );
  };

  renderPrestigeCard = () => {
    const summary = this.getOpeningPrestigeSummary();
    const prestigeCount = getOpeningPrestigeCount(this.state.progress, this.state.openingKey);
    const openingName = this.getOpeningDisplayName();
    const justUnlocked = !!this.state.prestigeJustUnlocked && summary.isComplete;
    const showPrestigeCard = !this.state.userHasPlayedThisLine || this.state.completed;

    if (!summary.isComplete || !showPrestigeCard) return null;

    const prestigeLabel = `Prestige ${toRomanNumeral(prestigeCount)}`;
    const statusText = justUnlocked
      ? `${openingName} is fully cleared. ${summary.completed}/${summary.total} official lines are done, and prestige is now unlocked.`
      : `${openingName} is fully cleared. ${summary.completed}/${summary.total} official lines are done.`;

    return (
      <div className={"ot-prestige-card" + (summary.isComplete ? " is-ready" : "")}> 
        <div className="ot-prestige-card-top">
          <div>
            <div className="ot-prestige-eyebrow">Opening completion</div>
            <div className="ot-prestige-title">
              {summary.isComplete ? `Prestige available for ${openingName}` : prestigeLabel}
            </div>
          </div>
          {prestigeCount > 0 ? this.renderPrestigeChip({ count: prestigeCount, isReady: true }) : null}
        </div>

        <div className="ot-prestige-copy">{statusText}</div>

        {summary.isComplete ? (
          <div className="ot-prestige-actions">
            <div className="ot-prestige-note">
              Prestiging keeps your prestige count and resets the official opening course so you can run it again from the start.
            </div>
            <button className="ot-button ot-button-small ot-prestige-btn" type="button" onClick={this.prestigeCurrentOpening}>
              Prestige opening
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  setGameMode = (nextMode) => {
    if (this.state.demoMode) return;
    const mode = nextMode || "learn";

    if ((mode === "practice" || mode === "drill") && !this.canTrainOpening()) {
      this.openMemberGate(mode);
      return;
    }

    if (mode === this.state.gameMode) {
      if (mode === "learn" && this.state.linePicker === "random" && (this.state.completed || !this.state.userHasPlayedThisLine || this.state.modePanelVisible)) {
        this.startLearnLine({ reason: this.state.completed ? "mode_continue" : "mode_reselect" });
      }
      return;
    }

    this.setState(
      {
        gameMode: mode,
        modePanelVisible: true,
        userHasPlayedThisLine: false,
        helpUsed: false,
        learnRewardPending: false,
        learnNextReady: false,
        drillStreak: mode === "drill" ? 0 : this.state.drillStreak,
        drillRunDead: false,
        mistakeUnlocked: false,
        lastMistake: null,
        lastMoveFeedback: null,
        wrongAttempt: null,
        showHint: false,
        solveArmed: false,
        hintFromSquare: null,
        completed: false,
        lastMove: null,
        selectedSquare: null,
        legalTargets: [],
        prestigeJustUnlocked: false
      },
      () => {
        if (mode === "puzzles") {
          this.loadPuzzleForOpening(this.state.openingKey, { resetIndex: true });
          return;
        }
        if ((mode === "practice" || mode === "drill") && !this.props.membershipActive) {
          this.startRandomLine();
          return;
        }
        if (mode === "practice" && this.state.linePicker === "random") {
          this.startPracticeLine({ reason: "mode_enter" });
          return;
        }
        if (mode === "learn" && this.state.linePicker === "random") {
          this.startLearnLine({ reason: "mode_enter" });
          return;
        }
        this.resetLine(false);
      }
    );
  };// ---- Drill stats + keys (localStorage + optional Firestore) ----
  getTodayKey = () => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  getMonthKey = () => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
  };

  getIsoWeekKey = () => {
    // ISO week date (yyyy-Www)
    const d = new Date();
    // Copy and force UTC to avoid DST weirdness
    const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    // Thursday in current week decides the year
    const dayNum = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((date - yearStart) / 86400000 + 1) / 7);
    return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
  };

  loadDrillStats = () => {
    const key = "chessdrills.drill_stats.v1";
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) {
        return {
          bestAllTime: 0,
          dayKey: this.getTodayKey(),
          bestDay: 0,
          weekKey: this.getIsoWeekKey(),
          bestWeek: 0,
          monthKey: this.getMonthKey(),
          bestMonth: 0
        };
      }
      const obj = JSON.parse(raw);

      return {
        bestAllTime: Number(obj.bestAllTime) || 0,
        dayKey: String(obj.dayKey || this.getTodayKey()),
        bestDay: Number(obj.bestDay) || 0,
        weekKey: String(obj.weekKey || this.getIsoWeekKey()),
        bestWeek: Number(obj.bestWeek) || 0,
        monthKey: String(obj.monthKey || this.getMonthKey()),
        bestMonth: Number(obj.bestMonth) || 0
      };
    } catch (_) {
      return {
        bestAllTime: 0,
        dayKey: this.getTodayKey(),
        bestDay: 0,
        weekKey: this.getIsoWeekKey(),
        bestWeek: 0,
        monthKey: this.getMonthKey(),
        bestMonth: 0
      };
    }
  };

  saveDrillStats = (stats) => {
    const key = "chessdrills.drill_stats.v1";
    try {
      window.localStorage.setItem(key, JSON.stringify(stats || {}));
    } catch (_) {}
  };

  writeDrillStatsToFirestore = async (stats) => {
    // No anticheat. Just best streaks reported by client.
    const user = this.props && this.props.user;
    const uid = user && user.uid;
    if (!uid) return;

    try {
      const ref = doc(db, "users", uid);
      await setDoc(
        ref,
        {
          drillLeaderboard: {
            bestAllTime: Number(stats.bestAllTime) || 0,
            dayKey: String(stats.dayKey || ""),
            bestDay: Number(stats.bestDay) || 0,
            weekKey: String(stats.weekKey || ""),
            bestWeek: Number(stats.bestWeek) || 0,
            monthKey: String(stats.monthKey || ""),
            bestMonth: Number(stats.bestMonth) || 0,
            updatedAt: serverTimestamp()
          }
        },
        { merge: true }
      );
    } catch (_) {
      // ignore write errors (offline, permissions, etc)
    }
  };


  renderModePanel = () => {
    const mode = this.state.gameMode || "learn";
    const show = mode === "puzzles" || !this.state.userHasPlayedThisLine || this.state.completed;
    if (!show) return null;

    const lines = this.getLines();
    const totalLearnLines = getOrderedLineIdsForLines(this.state.openingKey, lines).length;
    const discoveredLearnLines = getLearnDiscoveredCountForLines(this.state.openingKey, lines, this.state.learnProgress);
    const learnProgressLabel = `${discoveredLearnLines}/${totalLearnLines || 0} lines discovered`;

    return (
      <div className="ot-mode-panel">
        <button
          className={"ot-mode-card ot-mode-card-big" + (mode === "learn" ? " active" : "") + ""}
          onClick={() => this.setGameMode("learn")}
          type="button"
        >
          <div className="ot-mode-card-title"><span role="img" aria-label="learn">📘</span> Learn</div>
          <div className="ot-mode-card-sub">{learnProgressLabel}</div>
        </button>

        <button
          className={"ot-mode-card" + (mode === "practice" ? " active" : "") + (!this.canTrainOpening() ? " locked" : "")}
          onClick={() => (this.canTrainOpening() ? this.setGameMode("practice") : this.openMemberGate("practice"))}
          type="button"

        >
          <div className="ot-mode-card-title"><span role="img" aria-label="practice">🎯</span> Practice</div>
          <div className="ot-mode-card-sub">Flow</div>
        </button>

        <button
          className={"ot-mode-card" + (mode === "drill" ? " active" : "") + (!this.canTrainOpening() ? " locked" : "")}
          onClick={() => (this.canTrainOpening() ? this.setGameMode("drill") : this.openMemberGate("drill"))}
          type="button"

        >
          <div className="ot-mode-card-title"><span role="img" aria-label="drill">🔥</span> Drill</div>
          <div className="ot-mode-card-sub">Streak</div>
        </button>

        <button
          className={"ot-mode-card" + (mode === "puzzles" ? " active" : "")}
          onClick={() => this.setGameMode("puzzles")}
          type="button"

        >
          <div className="ot-mode-card-title"><span role="img" aria-label="puzzles">🧩</span> Puzzles</div>
          <div className="ot-mode-card-sub">Puzzles</div>
        </button>
      </div>
    );
  };


  
  maybeWriteDrillStatsToFirestore = async (stats) => {
    // Best-effort write, no anticheat. Must never crash UI.
    try {
      const u = this.props && this.props.user ? this.props.user : null;
      if (!u || !u.uid) return;

      // Cache username so we don't read Firestore every completion.
      let username = "";
      try {
        if (this._lbUserCache && this._lbUserCache.uid === u.uid) {
          username = String(this._lbUserCache.username || "");
        }
      } catch (_) {}

      if (!username) {
        try {
          const snap = await getDoc(doc(db, "users", u.uid));
          if (snap.exists()) {
            const d = snap.data() || {};
            const un = d.username ? String(d.username).trim() : "";
            const dn = d.displayName ? String(d.displayName).trim() : "";
            username = un || dn || "";
          }
        } catch (_) {}
      }

      if (!username) {
        const dn = u.displayName ? String(u.displayName).trim() : "";
        const em = u.email ? String(u.email).trim() : "";
        username = dn || (em ? em.split("@")[0] : "") || "Anonymous";
      }

      this._lbUserCache = { uid: u.uid, username };

      const packBase = (score) => ({
        uid: u.uid,
        username: username,
        score: Number(score) || 0,
        updatedAt: serverTimestamp()
      });

      const now = new Date();
      const dayKey = dayKeyFromDate(now);
      const weekKey = isoWeekKeyFromDate(now);
      const monthKey = monthKeyFromDate(now);

      const writes = [];

      // All Time
      writes.push(setDoc(doc(db, "leaderboards_drill_alltime", u.uid), packBase(stats.bestAllTime), { merge: true }));

      // Daily, Weekly, Monthly (scoped keys so boards actually reset)
      writes.push(
        setDoc(
          doc(db, "leaderboards_drill_daily", u.uid),
          { ...packBase(stats.bestDay), dayKey },
          { merge: true }
        )
      );
      writes.push(
        setDoc(
          doc(db, "leaderboards_drill_weekly", u.uid),
          { ...packBase(stats.bestWeek), weekKey },
          { merge: true }
        )
      );
      writes.push(
        setDoc(
          doc(db, "leaderboards_drill_monthly", u.uid),
          { ...packBase(stats.bestMonth), monthKey },
          { merge: true }
        )
      );

      await Promise.all(writes);
    } catch (_) {
      // swallow
    }
  };

  resetBoardRender = () => {
    this.setState((s) => ({ boardRenderToken: (s.boardRenderToken || 0) + 1 }));
  };

renderDemoPanel = () => {
  if (!this.state.demoMode) return null;

  const done = !!this.state.completed;
  const mobile = !!this.state.isMobile;

  if (mobile && !done) return null;

  return (
    <div className={"ot-demo-panel" + (done ? " is-complete" : "") + (mobile ? " is-mobile" : "")}>
      <div>
        <div className="ot-demo-kicker">Instant demo</div>
        <div className="ot-demo-title">{mobile ? "Demo complete." : "Make the move yourself, then read the feedback."}</div>
        <div className="ot-demo-copy">{mobile ? "Create an account to save progress." : "No account required. Create a free account to save your progress."}</div>
      </div>
      <div className="ot-demo-actions">
        <button type="button" className="ot-button ot-button-small" onClick={this.retryLine}>
          Retry
        </button>
        <button
          type="button"
          className="ot-button ot-button-small ot-demo-primary"
          onClick={() => {
            trackEvent(
              "demo_signup_click",
              {
                location: "demo_panel",
                opening: this.state.openingKey || "london",
                line_id: this.getLine() && this.getLine().id ? this.getLine().id : "",
                demo_completed: !!this.state.completed
              },
              this.props.user
            );

            return this.props.history && this.props.history.push
              ? this.props.history.push({
                  pathname: "/signup",
                  search: "?source=demo&from=%2Fopenings%3Fopening%3Dlondon&reason=demo",
                  state: {
                    from: "/openings?opening=london",
                    reason: "demo",
                    source: "demo"
                  }
                })
              : null;
          }}
        >
          Save progress →
        </button>
      </div>
    </div>
  );
};

render() {
    const line = this.getLine();
    if (!line) return null;
    if ((this.state.gameMode || "learn") === "puzzles") return this.renderPuzzleMode();
    const nextExpected = line.moves[this.state.stepIndex] || null;

    const viewIndex = this.getViewIndex();
    const coachExpected = line.moves[viewIndex] || null;
    const boardFen = this.state.viewing ? this.state.viewFen : this.state.fen;
    // History jumps can replace several pieces without an ordinary move transition.
    const boardKey = `${this.state.openingKey}:${this.getPlayerColor()}:${this.state.viewing ? `history:${boardFen}` : `live:${this.state.boardRenderToken}`}`;
    const boardWidth = this.getTrainingBoardWidth();
    const canViewBack = viewIndex > 0;
    const canViewForward = viewIndex < this.state.stepIndex;

    const canUndo = !!(this.state.lastMistake || this.state.wrongAttempt);

    const playerColor = this.getPlayerColor();
    const orientation = playerColor === "b" ? "black" : "white";
    // The position between the player move and scripted reply is only shown briefly.
    const boardTurn = (boardFen || "").split(" ", 2)[1] || "w";
    const waitingForReply = Boolean(nextExpected) && !this.state.viewing && boardTurn !== playerColor;
    const wrongMoveMarker = this.state.viewing || (this.state.isMobile && !this.state.mobileBoardSize)
      ? null
      : this.renderWrongMoveMarker(this.state.wrongAttempt?.to, orientation, boardWidth);

    const totalYourMoves = countMovesForSide(line.moves, playerColor);
    const doneYourMoves = countDoneMovesForSide(this.state.stepIndex, playerColor);

    const yourProgressPct = totalYourMoves > 0 ? Math.round((doneYourMoves / totalYourMoves) * 100) : 0;
    const progressModeClass = `ot-progress-fill-${this.state.gameMode || "learn"}`;
    const currentLineNumber = getLineNumberForLines(this.state.openingKey, this.getLines(), this.state.lineId);
    const mobileLineLabel = (((this.state.gameMode || "learn") === "learn" || (this.state.gameMode || "learn") === "drill") && currentLineNumber)
      ? `#${currentLineNumber}`
      : "Lines";

    const squareStyles = {};
    const showHint = !this.state.viewing && this.state.showHint;
    const expectedPreview = !this.state.viewing && !showHint && this.state.lastMoveFeedback && this.state.lastMoveFeedback.kind === "wrong"
      ? this.getExpectedMovePreview(this.state.lastMoveFeedback.expected)
      : null;

    if (this.state.lastMove) {
      const { from, to } = this.state.lastMove;
      squareStyles[from] = {
        ...(squareStyles[from] || {}),
        backgroundColor: "rgba(255, 215, 0, 0.45)"
      };
      squareStyles[to] = {
        ...(squareStyles[to] || {}),
        backgroundColor: "rgba(255, 215, 0, 0.45)"
      };
    }

    if (showHint && this.state.hintFromSquare) {
      squareStyles[this.state.hintFromSquare] = {
        ...(squareStyles[this.state.hintFromSquare] || {}),
        backgroundColor: "rgba(80, 170, 255, 0.45)",
        boxShadow: "inset 0 0 0 3px rgba(80, 170, 255, 0.9)"
      };
    }

    if (showHint && this.state.hintToSquare) {
      const existingHintTarget = squareStyles[this.state.hintToSquare] || {};
      const hintTargetGlow = "radial-gradient(circle at center, rgba(80, 170, 255, 0.95) 0 18%, rgba(80, 170, 255, 0.25) 19 38%, rgba(0,0,0,0) 39%)";
      squareStyles[this.state.hintToSquare] = {
        ...existingHintTarget,
        backgroundImage: hintTargetGlow,
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
        backgroundSize: "100% 100%",
        boxShadow: "inset 0 0 0 3px rgba(80, 170, 255, 0.9)"
      };
    }

    if (expectedPreview && expectedPreview.from) {
      squareStyles[expectedPreview.from] = {
        ...(squareStyles[expectedPreview.from] || {}),
        boxShadow: "inset 0 0 0 3px rgba(126, 196, 255, 0.9)"
      };
    }

    if (expectedPreview && expectedPreview.to) {
      const existingTarget = squareStyles[expectedPreview.to] || {};
      const bestGlow = "radial-gradient(circle at center, rgba(255, 225, 120, 0.95) 0 18%, rgba(255, 225, 120, 0.28) 19 38%, rgba(0,0,0,0) 39%)";
      squareStyles[expectedPreview.to] = {
        ...existingTarget,
        backgroundImage: bestGlow,
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
        backgroundSize: "100% 100%",
        boxShadow: "inset 0 0 0 3px rgba(255, 225, 120, 0.95), 0 0 22px rgba(255, 225, 120, 0.16)"
      };
    }

    if (this.state.selectedSquare) {
      squareStyles[this.state.selectedSquare] = {
        ...(squareStyles[this.state.selectedSquare] || {}),
        boxShadow: "inset 0 0 0 3px rgba(170, 80, 255, 0.75)"
      };
    }

    if (this.state.legalTargets && this.state.legalTargets.length) {
      for (const toSq of this.state.legalTargets) {
        const existing = squareStyles[toSq] || {};
        if (existing.backgroundImage) continue;
        const dot = "radial-gradient(circle at center, rgba(170, 80, 255, 0.55) 18%, rgba(0,0,0,0) 20%)";
        squareStyles[toSq] = {
          ...existing,
          backgroundImage: dot,
          backgroundRepeat: "no-repeat",
          backgroundPosition: "center",
          backgroundSize: "100% 100%"
        };
      }
    }

    if (this.state.coachHighlight && this.state.coachHighlight.square) {
      const highlightSquare = this.state.coachHighlight.square;
      const existing = squareStyles[highlightSquare] || {};

      if (this.state.coachHighlight.kind === "piece") {
        const pieceGlow = "radial-gradient(circle at center, rgba(178, 132, 255, 0.52) 0 24%, rgba(178, 132, 255, 0.18) 25 54%, rgba(0,0,0,0) 55%)";
        squareStyles[highlightSquare] = {
          ...existing,
          backgroundImage: existing.backgroundImage || pieceGlow,
          backgroundRepeat: "no-repeat",
          backgroundPosition: "center",
          backgroundSize: "100% 100%",
          boxShadow: "inset 0 0 0 3px rgba(196, 157, 255, 0.95), 0 0 18px rgba(149, 102, 255, 0.18)"
        };
      } else {
        squareStyles[highlightSquare] = {
          ...existing,
          boxShadow: "inset 0 0 0 3px rgba(126, 220, 255, 0.95), 0 0 18px rgba(91, 204, 255, 0.16)",
          backgroundColor: existing.backgroundColor || "rgba(91, 204, 255, 0.18)"
        };
      }
    }

    let seoOpening = null;
    try {
      const search = this.props && this.props.location ? this.props.location.search : "";
      const params = new URLSearchParams(search || "");
      const openingKey = params.get("opening");
      if (openingKey && OPENING_SETS[openingKey]) seoOpening = OPENING_SETS[openingKey];
    } catch (_) {
      seoOpening = null;
    }

    const seoDemo = this.props.location && this.props.location.pathname.replace(/\/+$/, "") === "/demo";
    const baseSeo = getRouteSeo(seoDemo ? "/demo" : "/openings");
    const seoTitle = !seoDemo && seoOpening
      ? `${seoOpening.label} Trainer | ChessDrills`
      : baseSeo.title;
    const seoDescription = !seoDemo && seoOpening
      ? `Learn ${seoOpening.label} free on an interactive chessboard with move explanations and feedback. Full Practice and Drill are included with Premium.`
      : baseSeo.description;
    const seoCanonical = !seoDemo && seoOpening
      ? `${site}/openings/?opening=${encodeURIComponent(new URLSearchParams(this.props.location.search).get("opening"))}`
      : site + baseSeo.canonical;

    const modeClass = ` ot-mode-${this.state.gameMode || "learn"}`;

    return (
      <div className={"ot-container" + modeClass + (this.state.isMobile ? " ot-mobile" : "")}>
        <SEO
          title={seoTitle}
          description={seoDescription}
          canonical={seoCanonical}
          image="https://chessdrills.net/logo512.png"
        />
        <OpeningTrainerConfetti active={this.state.confettiActive} />
<OpeningTrainerCustomModal
  open={this.state.customModalOpen}
  error={this.state.customError}
  name={this.state.customName}
  movesText={this.state.customMovesText}
  onChangeName={(v) => this.setState({ customName: v })}
  detectedFormatLabel={{ empty: "Nothing yet", san: "SAN moves", pgn: "PGN", fen: "FEN position" }[this.state.customDetectedFormat] || "Unknown"}
  onChangeMovesText={this.setCustomMovesText}
  onCancel={this.closeCustomModal}
  onSave={this.saveCustomModal}
/>

        {this.state.memberGateOpen ? (
          <div className="ot-gate-overlay" role="dialog" aria-modal="true">
            <div className="ot-gate-card">
              <div className="ot-gate-title">Full opening Practice and Drill are included with Premium.</div>
              <div className="ot-gate-sub">
                {this.state.memberGateMode === "practice" ? "Practice Mode" : "Drill Mode"} includes a free five line sample for London and Sicilian. Premium and the free trial include every line.
              </div>
              <div className="ot-gate-actions">
                <button type="button" className="ot-gate-btn" onClick={this.goToUpgrade}>
                  Upgrade
                </button>
                <button type="button" className="ot-gate-btn secondary" onClick={this.closeMemberGate}>
                  Not now
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {this.state.streakToastOpen ? (
          <div
            style={{
              position: "fixed",
              top: 16,
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 9999,
              padding: "10px 14px",
              borderRadius: 12,
              background: "rgba(20, 20, 25, 0.92)",
              border: "1px solid rgba(255,255,255,0.12)",
              color: "white",
              fontWeight: 700,
              letterSpacing: "0.1px",
              maxWidth: "92vw",
              textAlign: "center",
              boxShadow: "0 12px 28px rgba(0,0,0,0.35)"
            }}
          >
            {this.state.streakToastText}
          </div>
        ) : null}


        {this.state.isMobile ? (
          <style id="ot-mobile-root-style">
            {`
              .ot-container.ot-mobile {

                width: 100vw;
                overflow-x: hidden;
                box-sizing: border-box;                height: 100dvh;
                min-height: 100dvh;
                padding: 0;
                margin: 0;
                display: flex;
                flex-direction: column;
              }

              .ot-container.ot-mobile .ot-top-line {
                display: none;
              }

              .ot-container.ot-mobile .ot-controls {
                display: none;
              }

              .ot-container.ot-mobile .ot-main {

                min-height: 0;                flex: 1;
                display: flex;
                flex-direction: column;
                padding: 0;
                margin: 0;
              }

              
              .ot-container.ot-mobile .ot-mobile-root {
                width: var(--ot-mobile-board-w, 100%);
                max-width: 100%;
                margin-left: auto;
                margin-right: auto;
                box-sizing: border-box;
                display: flex;
                flex-direction: column;
                align-items: stretch;
              }

.ot-container.ot-mobile .ot-mobile-coach {
                padding: 8px 10px 6px 10px;
                max-height: 190px;
                overflow: auto;
              }

              .ot-container.ot-mobile .ot-mobile-board-wrap {

                min-height: 0;
                flex: 0 0 auto;
                display: flex;
                align-items: flex-start;
                justify-content: flex-start;
                padding: 0;
                width: 100%;
              }

              .ot-container.ot-mobile .ot-board {
                width: 100%;
                display: flex;
                flex-direction: column;
                align-items: center;
                padding: 0;
                margin: 0;
                              overflow: visible;
}

              .ot-container.ot-mobile .ot-board-head {
                display: none;
              }

              .ot-container.ot-mobile .ot-side {
                display: none;
              }

              .ot-container.ot-mobile .ot-mobile-dock {
                height: 56px;
                padding: 0 0 calc(8px + env(safe-area-inset-bottom)) 0;
                display: flex;
                align-items: center;
                justify-content: flex-start;
                gap: 8px;
                overflow-x: auto;
                border-top: 1px solid rgba(255,255,255,0.08);
                background: rgba(10, 10, 12, 0.85);
                -webkit-backdrop-filter: blur(10px);
                backdrop-filter: blur(10px);
              }

              .ot-container.ot-mobile .ot-mobile-dock button,
              .ot-container.ot-mobile .ot-mobile-dock select {
                flex: 0 0 auto;
                height: 38px;
                padding: 0 10px;
                border-radius: 10px;
                font-size: 14px;
              }

              .ot-container.ot-mobile .ot-mobile-dock .ot-mobile-icon {
                width: 40px;
                padding: 0;
                display: inline-flex;
                align-items: center;
                justify-content: center;
              }

              

              .ot-container.ot-mobile .ot-mobile-header {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 10px 10px 8px 10px;
              }


              .ot-container.ot-mobile .ot-mobile-header-area {
                padding: 10px 0 0 0;
                width: 100%;
                box-sizing: border-box;
              }

              .ot-container.ot-mobile .ot-mobile-stage {
                flex: 0 0 auto;
                min-height: 0;
                display: flex;
                flex-direction: column;
                align-items: stretch;
                justify-content: flex-start;
                gap: 8px;
                padding: 0;
              }

              .ot-container.ot-mobile .ot-mobile-back {

                width: 40px;
                height: 40px;
                border-radius: 12px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-size: 18px;
              }

              .ot-container.ot-mobile .ot-mobile-topbar {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 0 6px 0;
              }

              .ot-container.ot-mobile .ot-mobile-progress-inline {
                flex: 1;
                min-width: 0;
              }

              .ot-container.ot-mobile .ot-mobile-progress-inline .ot-progress-bar {
                height: 10px;
                border-radius: 999px;
              }

              .ot-container.ot-mobile .ot-mobile-pillrow {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 0 0 8px 0;
                overflow-x: auto;
                -webkit-overflow-scrolling: touch;
              }

              .ot-container.ot-mobile .ot-mobile-coach {
                padding: 0;
              }

              .ot-container.ot-mobile .ot-mobile-coach-scroll {
                padding: 0 0 6px 0;
                height: clamp(72px, 14vh, 110px);
                overflow-y: auto;
                overflow-x: hidden;
                scrollbar-gutter: stable;
                box-sizing: border-box;
                width: 100%;
              }

              .ot-container.ot-mobile .ot-mobile-header-mid {
                flex: 1;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 8px;
                overflow: hidden;
              }

              .ot-container.ot-mobile .ot-mobile-pill-btn {
                max-width: 44vw;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                height: 34px;
                padding: 0 8px;
                border-radius: 10px;
                font-size: 14px;
                border: 1px solid rgba(255,255,255,0.14);
                background: rgba(255,255,255,0.04);
                box-shadow: none;
                color: rgba(255,255,255,0.95);
              }

              .ot-container.ot-mobile .ot-mobile-pill-btn.active {
                border-color: rgba(255,255,255,0.22);
                background: rgba(255,255,255,0.08);
              }

              .ot-container.ot-mobile .ot-mobile-mini-count {
                flex: 0 0 auto;
                font-size: 13px;
                opacity: 0.85;
              }

              .ot-container.ot-mobile .ot-mobile-progress {
                padding: 0 10px 6px 10px;
              }

              .ot-container.ot-mobile .ot-mobile-menu {
                position: fixed;
                left: 10px;
                right: 10px;
                top: 58px;
                z-index: 9999;
                border-radius: 14px;
                padding: 10px;
                background: rgba(10, 10, 12, 0.96);
                border: 1px solid rgba(255,255,255,0.12);
                box-shadow: 0 16px 40px rgba(0,0,0,0.45);
              }

              .ot-container.ot-mobile .ot-mobile-menu-title {
                font-weight: 800;
                margin-bottom: 8px;
              }

              .ot-container.ot-mobile .ot-mobile-menu button,
              .ot-container.ot-mobile .ot-mobile-menu select {
                width: 100%;
              }

              .ot-container.ot-mobile .ot-mobile-menu .ot-mode-list {
                display: flex;
                flex-direction: column;
                gap: 8px;
              }

              .ot-container.ot-mobile .ot-mobile-menu .ot-mode-item {
                height: 42px;
                border-radius: 12px;
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 0 12px;
              }

              .ot-container.ot-mobile .ot-mobile-menu .ot-mode-item.locked {
                opacity: 0.55;
              }

              .ot-container.ot-mobile .ot-coach-text {
                font-size: 15px;
                line-height: 1.25;
              }
              .ot-container.ot-mobile .ot-bubble,
              .ot-container.ot-mobile .ot-bubble-row {
                width: 100%;
                box-sizing: border-box;
              }

              .ot-container.ot-mobile .ot-coach-text {
                min-width: 0;
                overflow-wrap: anywhere;
              }

              .ot-container.ot-mobile .ot-bubble {
                background: #ececf1;
                color: #111111;
                border: 1px solid rgba(0,0,0,0.08);
              }

              .ot-container.ot-mobile .ot-bubble-row {
                background: transparent;
                border: none;
              }

              .ot-container.ot-mobile .ot-coach-text {
                color: #111111;
              }

              .ot-container.ot-mobile .ot-buddy {
                display: none;
              }

              .ot-container.ot-mobile .ot-bubble::before {
                display: none;
              }

            `}
          </style>
        ) : null}

        {this.state.isMobile ? null : <TopNav title="Chess Opening Drills" />}
        {this.renderDemoPanel()}
{/* Per-line progress (moved to top) */}
        <div className="ot-top-line">
          <div className="ot-top-line-row">
            <div className="ot-top-line-count">
              
            </div>
          </div>

          <div className="ot-progress-bar ot-progress-bar-top">
            <div className={`ot-progress-fill ${progressModeClass}`} style={{ width: yourProgressPct + "%" }} />
          </div>
        </div>

                <div className="ot-main" style={{ "--ot-preferred-board-width": `${this.state.boardSize}px` }}>
          {this.state.isMobile ? (
            <div className="ot-mobile-root" style={{ "--ot-mobile-board-w": (this.state.mobileBoardSize ? `${this.state.mobileBoardSize}px` : "100%") }}>
              
              <div className="ot-mobile-header-area">

                <div className="ot-mobile-pillrow" ref={this._mobilePillsRef}>
                  <button
                    className={"ot-mobile-pill-btn" + (this.state.mobileHeaderMenu === "mode" ? " active" : "")}
                    onClick={() => this.toggleMobileHeaderMenu("mode")}
                    title="Mode"
                    aria-label="Mode"
                  >
                    {(() => {
                      const mode = this.state.gameMode || "learn";
                      return mode === "learn" ? (
                        <>
                          <span role="img" aria-label="learn">📘</span> Learn
                        </>
                      ) : mode === "practice" ? (
                        <>
                          <span role="img" aria-label="practice">🎯</span> Practice
                        </>
                      ) : mode === "drill" ? (
                        <>
                          <span role="img" aria-label="drill">🔥</span> Drill
                        </>
                      ) : (
                        <>
                          <span role="img" aria-label="puzzles">🧩</span> Puzzles
                        </>
                      );
                    })()}{" "}
                    ▾
                  </button>

                  <button
                    className={"ot-mobile-pill-btn" + (this.state.mobileHeaderMenu === "opening" ? " active" : "")}
                    onClick={() => this.toggleMobileHeaderMenu("opening")}
                    title="Opening"
                    aria-label="Opening"
                  >
                    {(() => {
                      const s = OPENING_SETS[this.state.openingKey];
                      return (s && (s.name || s.title || s.label)) || this.state.openingKey;
                    })()}{" "}
                    ▾
                  </button>

                  <button
                    className={"ot-mobile-pill-btn" + (this.state.mobileHeaderMenu === "line" ? " active" : "")}
                    onClick={() => this.toggleMobileHeaderMenu("line")}
                    title="Line"
                    aria-label="Line"
                  >
                    {mobileLineLabel} ▾
                  </button>
                </div>

                <div className="ot-mobile-topbar" ref={this._mobileTopbarRef}>
                  <button className="ot-icon-btn ot-mobile-back" onClick={this.goHome} title="Back" aria-label="Back">
                    ←
                  </button>

                  <div className="ot-mobile-progress-inline" aria-label="Progress">
                    <div className="ot-progress-bar ot-progress-bar-top">
                      <div className={`ot-progress-fill ${progressModeClass}`} style={{ width: yourProgressPct + "%" }} />
                    </div>
                  </div>

                  <div className="ot-mobile-topbar-right">
                    <div className="ot-mobile-mini-count">
                      {doneYourMoves}/{totalYourMoves}
                    </div>
                    {this.getOpeningPrestigeSummary().isComplete && (!this.state.userHasPlayedThisLine || this.state.completed) ? (
                      <button
                        type="button"
                        className="ot-icon-btn ot-mobile-prestige-action"
                        onClick={this.prestigeCurrentOpening}
                        title={`Prestige ${this.getOpeningDisplayName()}`}
                        aria-label={`Prestige ${this.getOpeningDisplayName()}`}
                      >
                        <span className="ot-mobile-prestige-action-icon">✦</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {this.state.mobileHeaderMenu ? (
                  <>
                    <div
                      onClick={this.closeMobileHeaderMenu}
                      style={{ position: "fixed", inset: 0, zIndex: 9998 }}
                    />
                    <div className="ot-mobile-menu" onClick={(e) => e.stopPropagation()}>
                      {this.state.mobileHeaderMenu === "mode" ? (
                        <>
                          <div className="ot-mobile-menu-title">Mode</div>
                          <div className="ot-mode-list">
                            <button className="ot-mode-item" onClick={() => { this.setGameMode("learn"); this.closeMobileHeaderMenu(); }}>
                              <span><span role="img" aria-label="learn">📘</span> Learn</span>
                              <span />
                            </button>

                            <button
                              className={"ot-mode-item" + (!this.canTrainOpening() ? " locked" : "")}
                              onClick={() => { this.setGameMode("practice"); this.closeMobileHeaderMenu(); }}
                            >
                              <span><span role="img" aria-label="practice">🎯</span> Practice</span>
                              <span>{!this.canTrainOpening() ? "Member" : ""}</span>
                            </button>

                            <button
                              className={"ot-mode-item" + (!this.canTrainOpening() ? " locked" : "")}
                              onClick={() => { this.setGameMode("drill"); this.closeMobileHeaderMenu(); }}
                            >
                              <span><span role="img" aria-label="drill">🔥</span> Drill</span>
                              <span>{!this.canTrainOpening() ? "Member" : ""}</span>
                            </button>

                            <button
                              className={"ot-mode-item" + ((this.state.gameMode || "learn") === "puzzles" ? " active" : "")}
                              onClick={() => { this.setGameMode("puzzles"); this.closeMobileHeaderMenu(); }}
                            >
                              <span><span role="img" aria-label="puzzles">🧩</span> Puzzles</span>
                              <span />
                            </button>
                          </div>
                        </>
                      ) : this.state.mobileHeaderMenu === "opening" ? (
                        <>
                          <div className="ot-mobile-menu-title">Opening</div>
                          <select
                            className="ot-select"
                            value={this.state.openingKey}
                            onChange={(e) => {
                              this.setOpeningKey(e);
                              this.closeMobileHeaderMenu();
                            }}
                          >
                            {Object.keys(OPENING_SETS).map((k) => {
                              const s = OPENING_SETS[k];
                              const label = (s && (s.name || s.title || s.label)) || k;
                              return (
                                <option key={k} value={k}>
                                  {label}
                                </option>
                              );
                            })}
                          </select>
                        </>
                      ) : (
                        <>
                          <div className="ot-mobile-menu-title">Line</div>
                          <select
                            className="ot-line-select ot-line-select-compact"
                            value={this.state.linePicker}
                            onChange={(e) => {
                              this.setLinePicker(e);
                              this.closeMobileHeaderMenu();
                            }}
                          >
                            <option value="random">Random line</option>
                            <option value="__divider__" disabled>
                              ─────────
                            </option>

                            {this.renderLineSelectOptions()}
                          </select>
                        </>
                      )}
                    </div>
                  </>
                ) : null}

                
              </div>


              <div className="ot-mobile-stage">
                <div className="ot-mobile-coach-scroll" ref={this._mobileCoachRef}>{this.renderCoachBubble(line)}</div>

              <div className="ot-mobile-board-wrap">
                <div className="ot-board">
                  <div className="ot-board-inner ot-board-with-evaluation ot-opening-board-motion" ref={this._openingBoardRef}>
                  <BoardErrorBoundary key={boardKey} onReset={this.resetBoardRender}>
                  <AnnotatedChessboard
                    id="opening-trainer-board"
                    key={boardKey}
                    width={boardWidth}
                    position={boardFen || "start"}
                    transitionDuration={0}
                    onDrop={this.onDrop}
                    allowDrag={this.allowDrag}
                    orientation={orientation}
                    showNotation={true}
                    squareStyles={(this.state.isMobile && !this.state.mobileBoardSize) ? {} : squareStyles}
                    onSquareClick={this.onSquareClick}
                    onSquareRightClick={this.onSquareRightClick}
                    pieceTheme={this.getPieceThemeUrl()}
                    {...BOARD_THEMES[this.state.settings.boardTheme || DEFAULT_THEME]}
                  />
                  </BoardErrorBoundary>
                  {this.renderHintArrowOverlay(playerColor)}
                  {wrongMoveMarker}
                  <LiveEvaluationBar fen={boardFen || "start"} orientation={orientation} paused={waitingForReply} />
                  </div>
                </div>
              </div>

              </div>

              <div className="ot-mobile-dock" ref={this._mobileDockRef}>
                <div className="ot-mobile-dock-left">
                  <button
                    className="ot-gear ot-mobile-icon ot-compact-icon-btn"
                    onClick={this.toggleSettingsOpen}
                    title="Settings"
                    aria-label="Settings"
                  >
                    <span role="img" aria-label="settings">⚙</span>
                  </button>

                  {this.state.gameMode === "drill" ? null : (
                    <button
                      className={
                        "ot-icon-btn ot-mobile-icon ot-compact-icon-btn" +
                        (this.state.showHint ? " ot-hint-btn-on" : "")
                      }
                      onClick={this.state.solveArmed ? this.playMoveForMe : this.onHint}
                      disabled={!nextExpected || this.state.completed || this.state.viewing}
                      title={
                        !nextExpected
                          ? "Line complete"
                          : this.state.solveArmed
                          ? "Play the move (breaks clean completion)"
                          : "Hint"
                      }
                      aria-label={this.state.solveArmed ? "Solve" : "Hint"}
                    >
                      {this.state.solveArmed ? "✓" : "💡"}
                    </button>
                  )}

                  <button
                    className="ot-icon-btn ot-mobile-icon ot-compact-icon-btn"
                    onClick={this.retryLine}
                    title="Retry"
                    aria-label="Retry"
                  >
                    ↻
                  </button>
                </div>

                <div className="ot-mobile-dock-center">
                  {canUndo ? (
                    <button className="ot-icon-btn ot-mobile-icon ot-compact-icon-btn" onClick={this.undoMistake} title="Undo" aria-label="Undo">
                      ↶
                    </button>
                  ) : null}

                  {this.state.gameMode === "learn" && this.state.learnNextReady ? (
                    <button
                      className="ot-button ot-button-small ot-button-dock ot-next-reward-btn"
                      onClick={this.nextLine}
                      title="Pick the next line"
                    >
                      Next
                    </button>
                  ) : null}
                </div>

                <div className="ot-mobile-dock-right">
                  <button
                    className="ot-icon-btn ot-mobile-icon ot-compact-icon-btn"
                    onClick={this.viewBack}
                    disabled={!canViewBack}
                    title="Back"
                    aria-label="Back"
                  >
                    ‹
                  </button>

                  <button
                    className="ot-icon-btn ot-mobile-icon ot-compact-icon-btn"
                    onClick={this.viewForward}
                    disabled={!canViewForward}
                    title="Forward"
                    aria-label="Forward"
                  >
                    ›
                  </button>
                </div>
              </div>

              {this.state.lineMenuOpen ? (
                <div
                  className="ot-line-popover"
                  onClick={(e) => e.stopPropagation()}
                  ref={(el) => (this._linePickerAnchorEl = el)}
                  style={{ position: "fixed", left: 10, right: 10, bottom: 64, zIndex: 9998 }}
                >
                  <div className="ot-line-popover-title">Line select</div>
                  <button className="ot-mini-btn ot-add-rep-btn" onClick={this.openCustomModal} title="Paste a custom rep">
                    + Add rep
                  </button>

                  <select
                    className="ot-line-select ot-line-select-compact"
                    value={this.state.linePicker}
                    onChange={(e) => {
                      this.setLinePicker(e);
                      this.setState({ lineMenuOpen: false });
                    }}
                  >
                    <option value="random">Random line</option>
                    <option value="__divider__" disabled>
                      ─────────
                    </option>

                    {this.renderLineSelectOptions()}
                  </select>
                </div>
              ) : null}

              {this.state.settingsOpen ? (
                <div
                  className="ot-settings-menu"
                  onClick={(e) => e.stopPropagation()}
                  ref={(el) => (this._settingsAnchorEl = el)}
                  style={{ position: "fixed", left: 10, right: 10, bottom: 64, zIndex: 9999 }}
                >
                  <div className="ot-settings-title">Settings</div>

                  <label className="ot-settings-row">
                    <input
                      type="checkbox"
                      checked={!!(this.state.settings && this.state.settings.showConfetti)}
                      onChange={(e) => this.setSetting("showConfetti", !!e.target.checked)}
                    />
                    <span>Show Confetti</span>
                  </label>

                  <label className="ot-settings-row">
                    <input
                      type="checkbox"
                      checked={!!(this.state.settings && this.state.settings.playSounds)}
                      onChange={(e) => this.setSetting("playSounds", !!e.target.checked)}
                    />
                    <span>Play Sounds</span>
                  </label>

                  <label className="ot-settings-row">
                    <input type="checkbox" checked={this.state.settings.showLearnArrows !== false} onChange={(e) => this.setSetting("showLearnArrows", e.target.checked)} />
                    <span>Show arrows in Learn</span>
                  </label>

                        <label className="ot-settings-row">
                          <input
                            type="checkbox"
                            checked={!!(this.state.settings && this.state.settings.allowTranspositions)}
                            onChange={(e) => this.setSetting("allowTranspositions", !!e.target.checked)}
                          />
                          <span>Transpose lines</span>
                        </label>

                  <div className="ot-settings-title" style={{ marginTop: "12px" }}>Board Theme</div>

                  <label className="ot-settings-row">
                    <input
                      type="radio"
                      name="boardThemeMobile"
                      checked={this.state.settings.boardTheme === "chesscom"}
                      onChange={() => this.setSetting("boardTheme", "chesscom")}
                    />
                    <span>Chess.com</span>
                  </label>

                  <label className="ot-settings-row">
                    <input
                      type="radio"
                      name="boardThemeMobile"
                      checked={this.state.settings.boardTheme === "lichess"}
                      onChange={() => this.setSetting("boardTheme", "lichess")}
                    />
                    <span>Lichess</span>
                  </label>

                  <label className="ot-settings-row">
                    <input
                      type="radio"
                      name="boardThemeMobile"
                      checked={this.state.settings.boardTheme === "darkblue"}
                      onChange={() => this.setSetting("boardTheme", "darkblue")}
                    />
                    <span>Dark Blue</span>
                  </label>

                  <div className="ot-settings-title" style={{ marginTop: "12px" }}>Share and export</div>
                  <div className="ot-settings-action-grid">
                    <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.copySanText}>Copy SAN</button>
                    <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.copyPgnText}>Copy PGN</button>
                    <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.copyFenText}>Copy FEN</button>
                    <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.shareCurrentRep}>Share rep</button>
                  </div>
                  {this.state.shareStatus ? <div className={"ot-settings-status" + (this.state.shareStatusError ? " error" : "")}>{this.state.shareStatus}</div> : null}

                  {this.isCurrentLineCustom() ? (
                    <>
                      <div className="ot-settings-title" style={{ marginTop: "12px" }}>Custom rep</div>
                      <button className="ot-button ot-button-small ot-settings-action-btn ot-settings-delete-btn" onClick={this.deleteCurrentCustomRep}>Delete custom rep</button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <>
          <div className="ot-board" ref={this.setTrainingBoardElement}>

            <div className="ot-board-head">
              <select className="ot-opening-select" value={this.state.openingKey} onChange={this.setOpeningKey}>
                <option value="london">London</option>
                <option value="sicilian">Sicilian Defense</option>
<option value="ruy">Ruy Lopez</option>
<option value="friedliver">Fried Liver Attack</option>
                <option value="stafford">Stafford Gambit</option>
            <option value="carokann">Caro-Kann Defense</option>
            <option value="qga">Queen’s Gambit Accepted</option>
            <option value="qgd">Queen’s Gambit Declined</option>
              
            <option value="italian">Italian Game</option>
            <option value="kingsindian">King's Indian Defense</option>
            <option value="french">French Defense</option>
            <option value="englund">Englund Gambit</option>
<option value="english">English Opening</option>
<option value="scotchgame">Scotch Game</option>
<option value="vienna">Vienna Gambit</option>
<option value="viennaCounter">Vienna Gambit Counter</option>
<option value="viennaGame">Vienna Game</option>
<option value="kingsGambit">King's Gambit</option>
<option value="danishGambit">Danish Gambit</option>
<option value="petrovDefense">Petrov Defense</option>
<option value="rousseauGambit">Rousseau Gambit</option>
<option value="bishopsOpening">Bishop's Opening</option>
<option value="scandinavianDefense">Scandinavian Defense</option>
<option value="vantKruijs">Van't Kruijs Opening</option>
<option value="badOpeningPunishment">Bad Opening Punishment Drills</option>
</select>
            </div>
            <div className="ot-board-inner ot-board-with-evaluation ot-opening-board-motion" ref={this._openingBoardRef}>
<BoardErrorBoundary key={boardKey} onReset={this.resetBoardRender}>
<AnnotatedChessboard
  id="opening-trainer-board"
  key={boardKey}
  width={boardWidth}
  position={boardFen || "start"}
  transitionDuration={0}
  onDrop={this.onDrop}
  allowDrag={this.allowDrag}
  orientation={orientation}
  showNotation={true}
  squareStyles={(this.state.isMobile && !this.state.mobileBoardSize) ? {} : squareStyles}
  onSquareClick={this.onSquareClick}
  onSquareRightClick={this.onSquareRightClick}
  pieceTheme={this.getPieceThemeUrl()}
  {...BOARD_THEMES[this.state.settings.boardTheme || DEFAULT_THEME]}
/>
</BoardErrorBoundary>
{this.renderHintArrowOverlay(playerColor)}
{wrongMoveMarker}
              <LiveEvaluationBar fen={boardFen || "start"} orientation={orientation} paused={waitingForReply} />
            </div>
          </div>

          
          <div className="ot-side" style={{ "--ot-rendered-board-size": `${boardWidth}px` }}>
            <div className="ot-panel">
              <div className="ot-panel-body">
              {this.renderCoachArea(line, doneYourMoves, totalYourMoves, coachExpected)}
              {this.renderModePanel()}

              <div className="ot-dock">
                <div className="ot-dock-left" style={{ position: "relative" }}>
                  <div
                    className="ot-panel-header-actions"
                    ref={(el) => {
                      this._settingsAnchorEl = el;
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button className="ot-gear ot-compact-icon-btn" onClick={this.toggleSettingsOpen} title="Settings" aria-label="Settings">
                      <span role="img" aria-label="settings">⚙</span>
                    </button>

                    {this.state.gameMode === "drill" ? null : (
                      <button
                        className={
                          "ot-icon-btn ot-compact-icon-btn" +
                          (this.state.showHint ? " ot-hint-btn-on" : "")
                        }
                        onClick={this.state.solveArmed ? this.playMoveForMe : this.onHint}
                        disabled={!nextExpected || this.state.completed || this.state.viewing}
                        title={
                          !nextExpected
                            ? "Line complete"
                            : this.state.solveArmed
                            ? "Play the move (breaks clean completion)"
                            : "Hint"
                        }
                        aria-label={this.state.solveArmed ? "Solve" : "Hint"}
                      >
                        {this.state.solveArmed ? "✓" : "💡"}
                      </button>
                    )}

                    <button
                      className="ot-icon-btn ot-compact-icon-btn"
                      onClick={this.retryLine}
                      title="Retry"
                      aria-label="Retry"
                    >
                      ↻
                    </button>

                    {this.state.settingsOpen ? (
                      <div className="ot-settings-menu" onClick={(e) => e.stopPropagation()} style={{ position: "absolute", left: 0, bottom: "calc(100% + 10px)", zIndex: 9999, maxWidth: 320 }}>
                        <div className="ot-settings-title">Settings</div>

                        <label className="ot-settings-row">
                          <input
                            type="checkbox"
                            checked={!!(this.state.settings && this.state.settings.showConfetti)}
                            onChange={(e) => this.setSetting("showConfetti", !!e.target.checked)}
                          />
                          <span>Show Confetti</span>
                        </label>

                        <label className="ot-settings-row">
                          <input
                            type="checkbox"
                            checked={!!(this.state.settings && this.state.settings.playSounds)}
                            onChange={(e) => this.setSetting("playSounds", !!e.target.checked)}
                          />
                          <span>Play Sounds</span>
                        </label>

                        <label className="ot-settings-row">
                          <input type="checkbox" checked={this.state.settings.showLearnArrows !== false} onChange={(e) => this.setSetting("showLearnArrows", e.target.checked)} />
                          <span>Show arrows in Learn</span>
                        </label>

                        <label className="ot-settings-row">
                          <input
                            type="checkbox"
                            checked={!!(this.state.settings && this.state.settings.allowTranspositions)}
                            onChange={(e) => this.setSetting("allowTranspositions", !!e.target.checked)}
                          />
                          <span>Transpose lines</span>
                        </label>

                        <div className="ot-settings-title" style={{ marginTop: "12px" }}>Board Theme</div>
                        
                        <label className="ot-settings-row">
                          <input
                            type="radio"
                            name="boardTheme"
                            checked={this.state.settings.boardTheme === "chesscom"}
                            onChange={() => this.setSetting("boardTheme", "chesscom")}
                          />
                          <span>Chess.com</span>
                        </label>
                        
                        <label className="ot-settings-row">
                          <input
                            type="radio"
                            name="boardTheme"
                            checked={this.state.settings.boardTheme === "lichess"}
                            onChange={() => this.setSetting("boardTheme", "lichess")}
                          />
                          <span>Lichess</span>
                        </label>
                        
                        <label className="ot-settings-row">
                          <input
                            type="radio"
                            name="boardTheme"
                            checked={this.state.settings.boardTheme === "darkblue"}
                            onChange={() => this.setSetting("boardTheme", "darkblue")}
                          />
                          <span>Dark Blue</span>
                        </label>

                        <div className="ot-settings-title" style={{ marginTop: "12px" }}>Share and export</div>
                        <div className="ot-settings-action-grid">
                          <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.copySanText}>Copy SAN</button>
                          <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.copyPgnText}>Copy PGN</button>
                          <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.copyFenText}>Copy FEN</button>
                          <button className="ot-button ot-button-small ot-settings-action-btn" onClick={this.shareCurrentRep}>Share rep</button>
                        </div>
                        {this.state.shareStatus ? <div className={"ot-settings-status" + (this.state.shareStatusError ? " error" : "")}>{this.state.shareStatus}</div> : null}

                        {this.isCurrentLineCustom() ? (
                          <>
                            <div className="ot-settings-title" style={{ marginTop: "12px" }}>Custom rep</div>
                            <button className="ot-button ot-button-small ot-settings-action-btn ot-settings-delete-btn" onClick={this.deleteCurrentCustomRep}>Delete custom rep</button>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="ot-dock-center">
                  {canUndo ? (
                    <button className="ot-icon-btn ot-compact-icon-btn" onClick={this.undoMistake} title="Undo" aria-label="Undo">
                      ↶
                    </button>
                  ) : null}

                  {this.state.gameMode === "learn" ? (
                    this.state.learnNextReady ? (
                      <button
                        className="ot-button ot-button-small ot-button-dock ot-next-reward-btn"
                        onClick={this.nextLine}
                        title="Pick the next line"
                      >
                        Next
                      </button>
                    ) : null
                  ) : (
                    <button
                      className="ot-button ot-button-small ot-button-dock ot-next-reward-btn"
                      onClick={this.nextLine}
                      disabled={this.state.gameMode === "drill" && this.state.linePicker !== "random"}
                      title={
                        this.state.gameMode === "drill" && this.state.linePicker !== "random"
                          ? "Switch to Random line to use this"
                          : "Pick the next line"
                      }
                    >
                      Next
                    </button>
                  )}
                </div>

                <div className="ot-dock-right">
                  <button
                    className="ot-icon-btn ot-compact-icon-btn"
                    onClick={this.viewBack}
                    disabled={!canViewBack}
                    title="Back"
                    aria-label="Back"
                  >
                    ‹
                  </button>

                  <button
                    className="ot-icon-btn ot-compact-icon-btn"
                    onClick={this.viewForward}
                    disabled={!canViewForward}
                    title="Forward"
                    aria-label="Forward"
                  >
                    ›
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
            </>
          )}

        </div>
      </div>
    );
  }
}

function OpeningTrainerWithAuth(props) {
  const { user, authLoading, syncing, userDocLoading, isMember, membershipTier, membershipActive } = useAuth();
  if (authLoading || syncing || (user && userDocLoading)) return <p role="status">Loading opening progress…</p>;
  return (
    <OpeningTrainer
      key={(user && user.uid) || "guest"}
      {...props}
      user={user}
      authLoading={authLoading}
      isMember={!!isMember}
      membershipTier={membershipTier}
      membershipActive={membershipActive}
    />
  );
}

export default OpeningTrainerWithAuth;

// Named export supports access-policy regression tests without changing app routing.
export { OpeningTrainer };

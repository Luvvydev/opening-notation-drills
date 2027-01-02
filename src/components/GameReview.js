import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { unstable_batchedUpdates, createPortal } from 'react-dom';
import Chessboard from 'chessboardjsx';
import { Link, useLocation } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { auth, functions } from '../firebase';
import { useAuth } from '../auth/AuthProvider';
import * as ChessModule from 'chess.js';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faBars,
  faChartLine,
  faChessKnight,
  faCog,
  faListOl,
  faCopy,
  faFastBackward,
  faFastForward,
  faPaste,
  faPlay,
  faSearch,
  faSave,
  faSpinner,
  faStepBackward,
  faStepForward,
  faTrophy,
  faUpload,
  faArrowLeft,
  faArrowRight,
  faLightbulb,
  faStar,
  faPause,
  faUser,
  faBolt,
  faRocket,
  faClock,
  faHourglassHalf,
  faCalendarAlt,
} from '@fortawesome/free-solid-svg-icons';
import TopNav from './TopNav';
import { OPENING_CATALOG } from '../openings/openingCatalog';
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES } from '../theme/boardThemes';
import { TRAINING_SCENARIOS, getScenarioReply, getScenarioStartMoves, getRepertoireReply, getAggressiveRepertoireReply, supportsOpeningAttack } from '../data/aggressionTraining';
import './GameReview.css';
import FairPlayReport, { getReportEvidence } from './FairPlayReport';
import { withCheckHighlight } from './liveGameFeedback';
import { BoardAnnotations, useBoardAnnotations, withAnnotationHighlights } from './OnlineBoardAnnotations';
import { premoveChoices } from '../online/lichessPosition';
import { getReviewTeaching, getReviewSkills, reviewColors } from '../review/reviewTeaching';
import { getKeyReviewPlies, stepReviewPly, GUIDED_REVIEW_STEP_MS, getReviewAlternative, getReviewContinuation } from '../review/reviewNavigation';
import { estimateGameRatings } from '../review/gameRating';
import { buildThreatSession, findMateInOne } from '../review/threatTraining';
import { getConversionPosition, markWeaknessPractice, saveWeaknessHistory, weaknessCategories } from '../review/weaknessInsights';
import { recordReviewedWeakness } from '../review/reviewWeaknessHistory';
import { HintPieceMotion, hintArrowMotionStyle } from './HintMotion';
import { startPieceMotion } from './pieceMotion';
import { FAIR_PLAY_PROFILE_GAME_LIMIT, createFairPlayBatchAnalyzer, getFairPlayHistory, getFairPlayProfileScreening, getFairPlayReviewHighlights, getFairPlayReviewQueue, readFairPlayClocks, readFairPlayProfileGames, runFairPlayIndicator, saveFairPlayDepthCheck, saveFairPlayEvidence, saveFairPlayProfileGames, verifyFairPlayReviewMoves } from '../review/fairPlayIndicator';
import useReviewBoardWidth from './useReviewBoardWidth';
import { readCompletedPilotReview } from '../online/pilotReview';
import { lichessPilotEnabled, ONLINE_PATH } from '../online/lichessPilot';
import EvaluationBar, { LiveEvaluationBar } from './EvaluationBar';
import GameResultPopup from './GameResultPopup';
import { clamp, getPositionLabel, getPositionWinPercentage, getResultProperty, parseEvaluationResults, uciToMoveObject } from '../review/positionEvaluation';
import { createReviewWorkerHandle, disposeReviewWorkerHandle, releaseIdleReviewPool, LEGACY_ENGINE_PATH, sendCommandsToWorker, WASM_ENGINE_PATH } from '../review/stockfishWorker';
import { trackEvent, getExperimentVariant } from '../utils/trackEvent';
import { reportTrainingActivity } from '../utils/trainingActivity';
import { buildSavedReview, buildWeaknessScanReview, TRAINING_POSITIONS_ADDED, trainingRequest } from '../training/workspace';
import { hasTrainingAccounts, isTrainingAccount, isPersonalTrainingReview } from '../training/trainingAccounts';
import { isCriticalMove as classifyCriticalMove, getSacrificeCandidate as detectSacrificeCandidate } from '../review/tacticalClassification';
import { annotateTrickyMoves, getDisplayClassification } from '../review/trickyClassification';
import { getMoveInsight, getOverviewSummary, describePracticeMove } from '../review/reviewCoach';
import PracticeCoach from './PracticeCoach';

// chess.js 0.11 exports a constructor in the browser and { Chess } in Node.
const Chess = ChessModule.Chess || ChessModule.default || ChessModule;

// Animate review navigation on the piece element itself. chessboardjsx's own
// position transition is disabled for review so rapid navigation cannot queue
// competing board transitions. The animation runs on the compositor.
function ReviewPieceMotion({ children, gameData, currentPly, fen, orientation, enabled, playBoardRef, onMoveLanded, finalMove }) {
  const boardRef = useRef(null);
  const previousRef = useRef(null);
  const onMoveLandedRef = useRef(onMoveLanded);
  useLayoutEffect(() => { onMoveLandedRef.current = onMoveLanded; }, [onMoveLanded]);

  useLayoutEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { gameData, currentPly, fen, orientation, enabled };
    if (!enabled || !previous?.enabled || previous.gameData !== gameData ||
        previous.orientation !== orientation || previous.fen === fen ||
        Math.abs(currentPly - previous.currentPly) !== 1 || (!gameData?.moves && !finalMove)) return undefined;

    const forward = currentPly > previous.currentPly;
    const move = forward && finalMove ? finalMove : gameData?.moves?.[forward ? currentPly - 1 : previous.currentPly - 1];
    if (!move) return undefined;
    let disposed = false;
    let motion = null;
    // During a capture the board installs the final piece in a nested update.
    Promise.resolve().then(() => {
      if (disposed) return;
      motion = startPieceMotion(boardRef.current, move, { reverse: !forward });
      const landed = () => {
        if (!disposed && forward && onMoveLandedRef.current) onMoveLandedRef.current(move);
      };
      if (motion) motion.finished.then(() => {
        motion.cancel();
        landed();
      });
      else landed();
    });
    return () => {
      disposed = true;
      if (motion) motion.cancel();
    };
  }, [gameData, currentPly, fen, orientation, enabled, finalMove]);

  return <div ref={playBoardRef || boardRef} className={`gr-review-piece-motion${enabled || playBoardRef ? ' piece-motion-board' : ''}${enabled ? ' gr-review-piece-motion-active' : ''}`}>{children}</div>;
}

// Like Opening Trainer, animate the source piece before committing the FEN.
function ThreatPieceMotion({ children, gameData, currentPly, fen, orientation, onMoveLanded, finalMove }) {
  const boardRef = useRef(null);
  const landedRef = useRef(onMoveLanded);
  const [displayed, setDisplayed] = useState({ fen, currentPly, orientation, gameData });
  useLayoutEffect(() => { landedRef.current = onMoveLanded; }, [onMoveLanded]);
  useLayoutEffect(() => {
    if (displayed.fen === fen && displayed.currentPly === currentPly && displayed.orientation === orientation && displayed.gameData === gameData) return undefined;
    const next = { fen, currentPly, orientation, gameData };
    const move = finalMove || gameData?.moves?.[currentPly - 1];
    if (displayed.gameData !== gameData || displayed.orientation !== orientation || currentPly !== displayed.currentPly + 1 || !move || displayed.fen === fen) {
      setDisplayed(next);
      return undefined;
    }
    let disposed = false;
    const motion = startPieceMotion(boardRef.current, move, { beforeCommit: true });
    const land = () => {
      if (disposed) return;
      setDisplayed(next);
      if (landedRef.current) landedRef.current(move);
      if (motion) motion.cancel();
    };
    if (motion) motion.finished.then(land);
    else land();
    return () => { disposed = true; if (motion) motion.cancel(); };
  }, [displayed, gameData, currentPly, fen, orientation, finalMove]);
  return <div ref={boardRef} className="gr-review-piece-motion piece-motion-board gr-review-piece-motion-active">{React.cloneElement(children, { position: displayed.fen })}</div>;
}

function ReviewConfetti({ active }) {
  if (!active) return null;

  const pieces = [];
  for (let i = 0; i < 60; i += 1) {
    const left = 6 + Math.random() * 88;
    const delay = Math.random() * 0.14;
    const duration = 0.85 + Math.random() * 0.55;
    const rotation = Math.floor(Math.random() * 360);
    const size = 6 + Math.floor(Math.random() * 6);

    pieces.push(
      <span
        key={i}
        className="gr-confetti"
        style={{
          left: `${left}vw`,
          animationDelay: `${delay}s`,
          animationDuration: `${duration}s`,
          transform: `rotate(${rotation}deg)`,
          width: `${size}px`,
          height: `${Math.max(4, Math.floor(size * 0.55))}px`,
        }}
      />
    );
  }

  return <div className="gr-confetti-layer">{pieces}</div>;
}

const DEFAULT_DEPTH = 12;
const DEFAULT_MULTI_PV = 3;
const DEFAULT_SOURCE = 'chesscom';
const DEFAULT_PLAY_TIME = 500;
const BOARD_TRANSITION_MS = 125;
const SCRIPTED_PLAY_REPLY_DELAY_MS = 70;
const PLAY_EVALUATION_KEY = 'chessdrills_play_evaluation_bar';
const DEFAULT_PACK_BATCH = 30;
const PACK_BATCH_OPTIONS = [10, 20, 30, 50, 75, 100];
const RECENT_PACK_GAME_LIMIT = PACK_BATCH_OPTIONS[PACK_BATCH_OPTIONS.length - 1];
const RECENT_GAMES_FRESH_MS = 60 * 1000;
const THREAT_REPLAY_DELAY_MS = 560;
const PACK_SEED_PUZZLES = 2;
const MAX_PACK_PUZZLES = 24;
const REVIEW_SETTINGS_KEY = 'notation_trainer_opening_settings_v1';
const REVIEWED_PUZZLES_KEY = 'chessdrills_reviewed_mistakes_v1';
const GAME_REVIEW_VISITED_KEY = 'chessdrills_game_review_visited_v1';

function loadReviewedMistakes() {
  try {
    const value = JSON.parse(window.localStorage.getItem(REVIEWED_PUZZLES_KEY) || '[]');
    return Array.isArray(value) ? value : [];
  } catch (_) { return []; }
}

function puzzleReviewKey(puzzle) {
  return puzzle ? `${puzzle.beforeFen}|${puzzle.playedMove}|${puzzle.bestMove}` : '';
}

function buildExplanationLine(fen, firstSan, continuation) {
  const game = new Chess(fen);
  const steps = [{ fen, move: '', san: '', note: 'Start position' }];
  [firstSan, ...(continuation || []).slice(0, 5)].forEach((san) => {
    try {
      const move = game.move(san, { sloppy: true });
      if (move) steps.push({ fen: game.fen(), move: moveToUci(move), san: move.san });
    } catch (_) { /* Ignore an incomplete engine variation. */ }
  });
  return steps;
}

function explainEngineReply(line, side) {
  if (!line || !line[2]) return `See how ${side} can respond in the engine line.`;
  const response = line[2];
  const move = line[1];
  const chess = new Chess(move.fen);
  const reply = chess.move(response.san, { sloppy: true });
  if (!reply) return `The engine's reply is ${response.san}.`;
  if (chess.in_checkmate()) return `${side} plays ${response.san}, delivering checkmate.`;
  if (reply.captured) return `${side} plays ${response.san}, capturing a ${({p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen'})[reply.captured] || 'piece'}.`;
  if (chess.in_check()) return `${side} plays ${response.san}, putting your king in check.`;
  return `${side} replies ${response.san}. Follow the arrows to see the continuation.`;
}

const SAMPLE_PGN = `[Event "Rated Blitz game"]
[Site "https://lichess.org/"]
[Date "2026.04.02"]
[White "White"]
[Black "Black"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e6 7. f3 b5 8. Qd2 Nbd7 9. O-O-O Bb7 10. g4 h6 11. h4 b4 12. Nce2 d5 13. Nf4 e5 14. Nxd5 exd4 15. Bf4 Nxd5 16. exd5 Be7 17. Qxd4 O-O 18. g5 h5 19. d6 Bxf3 20. dxe7 Qxe7 21. Bd6 Qe6 22. Bc4 Qe4 23. Qxe4 Bxe4 24. Rhe1 1-0`;

const CLASSIFICATION_META = {
  best: { label: 'Best', className: 'best' },
  brilliant: { label: 'Brilliant', className: 'brilliant' },
  critical: { label: 'Great', className: 'critical' },
  tricky: { label: 'Tricky', className: 'tricky' },
  excellent: { label: 'Excellent', className: 'excellent' },
  good: { label: 'Good', className: 'good' },
  inaccuracy: { label: 'Inaccuracy', className: 'inaccuracy' },
  mistake: { label: 'Mistake', className: 'mistake' },
  blunder: { label: 'Blunder', className: 'blunder' },
  miss: { label: 'Miss', className: 'miss' },
  forced: { label: 'Forced', className: 'forced' },
  book: { label: 'Book', className: 'book' },
};


const SOURCE_TABS = [
  {
    key: 'chesscom',
    label: 'Chess.com',
    logoPath: 'M600 1200C575 1200 550 1195 526 1186C502 1176 481 1162 463 1144C445 1126 431 1105 421 1082C411 1058 406 1033 406 1008C406 977 413 947 428 920C442 893 461 870 486 852L347 759C347 744 349 730 353 717C356 704 362 690 369 677H492C491 668 491 653 491 630V627C489 582 478 539 458 500C429 443 379 388 310 335C269 304 239 261 220 208C219 207 218 205 218 204C205 163 198 121 198 78C198 74 201 69 206 64C215 54 231 45 252 37C282 26 322 18 372 11C434 4 510 0 600 0C690 0 766 4 828 11C878 18 918 26 948 37C969 45 985 54 994 64C999 69 1002 74 1002 78C1002 133 992 183 973 228C953 272 925 308 890 335C835 377 792 421 762 466C739 501 723 538 715 576C710 598 708 625 708 657V677H831C838 690 844 704 847 717C850 730 852 744 852 759L713 851C738 869 757 892 772 920C786 947 793 976 793 1007C793 1046 782 1082 760 1115C738 1148 709 1171 672 1186C649 1195 625 1200 600 1200Z',
    logoAlt: 'Chess.com',
  },
  {
    key: 'lichess',
    label: 'Lichess',
    logoPath: 'M523 892C520 893 517 892 514 891C511 890 509 887 508 884C496 841 504 795 531 746C554 707 590 664 639 619C668 592 711 557 769 512C809 481 835 459 848 448C886 412 919 377 946 344C965 320 978 302 985 289C986 286 988 285 991 284C994 283 996 282 999 283C1017 288 1037 295 1060 306C1105 327 1139 351 1163 380C1196 419 1207 463 1195 511L1194 514L910 1030L947 1185C948 1189 947 1193 944 1196C941 1199 938 1201 933 1200C882 1194 843 1187 815 1179C776 1168 740 1151 708 1129C587 1137 479 1126 384 1096C289 1066 210 1018 148 952C107 908 74 857 49 800C27 750 12 697 5 640C-2 589 -2 541 4 494C16 405 47 325 96 254C139 192 195 140 263 98C323 60 388 33 458 17C507 6 556 0 604 0C689 0 766 17 836 51C905 84 961 132 1002 193C1003 195 1004 198 1004 201C1003 204 1002 207 1000 209C997 210 994 211 991 211C988 211 985 210 983 208C927 149 860 107 783 81C707 55 629 46 548 55C465 64 389 91 318 135C245 181 186 241 143 315C100 386 77 462 73 542C68 625 85 702 123 773C180 881 257 957 356 1003C455 1048 567 1058 694 1035C697 1034 700 1035 703 1036L720 1046C751 1065 775 1078 792 1086C819 1099 843 1107 863 1110L828 1010C827 1007 828 1003 829 1000L1133 490C1129 447 1113 413 1084 389C1066 374 1045 365 1022 360C1015 377 1003 396 987 415C969 438 942 466 907 500C898 509 883 521 863 535C851 544 830 558 801 578C744 617 701 647 672 669C623 708 586 743 563 774C534 813 523 847 531 877C532 880 531 884 530 887C529 890 526 891 523 892Z',
    logoAlt: 'Lichess',
  },
  {
    key: 'pgn',
    label: 'PGN',
    badge: 'PGN',
  },
];


function loadReviewSettings() {
  const defaults = {
    showConfetti: true,
    playSounds: true,
    boardTheme: DEFAULT_THEME,
    pieceTheme: 'default',
    coachTheme: 'default',
  };

  try {
    const raw = window.localStorage.getItem(REVIEW_SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      showConfetti: parsed && parsed.showConfetti !== false,
      playSounds: parsed && parsed.playSounds !== false,
      boardTheme: (parsed && parsed.boardTheme) || DEFAULT_THEME,
      pieceTheme: (parsed && parsed.pieceTheme) || 'default',
      coachTheme: (parsed && parsed.coachTheme) || 'default',
    };
  } catch (_) {
    return defaults;
  }
}

function getPieceThemeUrl(pieceThemeKey) {
  const key = pieceThemeKey ? String(pieceThemeKey) : 'default';
  const url = PIECE_THEMES && Object.prototype.hasOwnProperty.call(PIECE_THEMES, key) ? PIECE_THEMES[key] : null;
  return url || undefined;
}

function isCaptureLike(move) {
  if (!move) return false;
  if (move.captured) return true;
  return typeof move.flags === 'string' && /[ce]/.test(move.flags);
}

function getReviewMoveSoundKey(move, gameData) {
  if (!move) return null;
  if (/[+#]$/.test(move.san || '')) return 'check';
  if (move.promotion || /=([QRBN])/.test(move.san || '')) return 'promote';
  if (isCaptureLike(move)) return 'capture';
  const reviewColor = gameData && gameData.orientation === 'black' ? 'b' : 'w';
  return move.color === reviewColor ? 'moveSelf' : 'moveOpponent';
}

function normalizeSan(value) {
  return String(value || '')
    .trim()
    .replace(/[!?+#]+$/g, '')
    .replace(/\s+/g, '');
}

function moveToUci(move) {
  if (!move || !move.from || !move.to) return '';
  return `${move.from}${move.to}${move.promotion || ''}`;
}

function getIsStalemate(fen) {
  try {
    const game = new Chess(fen);
    return game.in_stalemate();
  } catch (_) {
    return false;
  }
}

function getWhoIsCheckmated(fen) {
  try {
    const game = new Chess(fen);
    if (!game.in_checkmate()) return null;
    return game.turn();
  } catch (_) {
    return null;
  }
}

function getPositionCp(position) {
  const line = position && position.lines && position.lines[0];
  if (!line) return 0;
  if (typeof line.cp === 'number') return clamp(line.cp, -1000, 1000);
  if (typeof line.mate === 'number') return line.mate > 0 ? 1000 : -1000;
  return 0;
}

function getAccuracyWeights(winPercentages) {
  const count = Math.max(1, winPercentages.length - 1);
  const windowSize = clamp(Math.ceil(count / 10), 2, 8);
  const weights = [];
  const halfWindow = Math.round(windowSize / 2);

  for (let i = 1; i < winPercentages.length; i += 1) {
    const start = clamp(i - halfWindow, 0, Math.max(0, winPercentages.length - windowSize));
    const window = winPercentages.slice(start, start + windowSize);
    const mean = window.reduce((sum, value) => sum + value, 0) / Math.max(1, window.length);
    const variance = window.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / Math.max(1, window.length);
    weights.push(clamp(Math.sqrt(variance), 0.5, 12));
  }

  return weights;
}

function getMovesAccuracy(winPercentages) {
  return winPercentages.slice(1).map((current, index) => {
    const previous = winPercentages[index];
    const isWhiteMove = index % 2 === 0;
    const diff = isWhiteMove
      ? Math.max(0, previous - current)
      : Math.max(0, current - previous);

    const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * diff) - 3.166924740191411;
    return clamp(raw + 1, 0, 100);
  });
}

function getWeightedMean(values, weights) {
  if (!values.length || !weights.length) return 0;
  let totalWeight = 0;
  let weighted = 0;
  values.forEach((value, index) => {
    const weight = weights[index] || 0;
    weighted += value * weight;
    totalWeight += weight;
  });
  return totalWeight ? (weighted / totalWeight) : 0;
}

function getHarmonicMean(values) {
  if (!values.length) return 0;
  const denom = values.reduce((sum, value) => sum + (1 / Math.max(0.0001, value)), 0);
  return denom ? values.length / denom : 0;
}

function computeAccuracy(positions) {
  if (!positions || positions.length < 2) {
    return { white: 0, black: 0 };
  }

  const winPercentages = positions.map(getPositionWinPercentage);
  const weights = getAccuracyWeights(winPercentages);
  const movesAccuracy = getMovesAccuracy(winPercentages);

  const getPlayerAccuracy = (player) => {
    const remainder = player === 'white' ? 0 : 1;
    const playerAccuracies = movesAccuracy.filter((_, index) => index % 2 === remainder);
    const playerWeights = weights.filter((_, index) => index % 2 === remainder);
    const weightedMean = getWeightedMean(playerAccuracies, playerWeights);
    const harmonicMean = getHarmonicMean(playerAccuracies.map((value) => Math.max(value, 10)));
    return (weightedMean + harmonicMean) / 2;
  };

  return {
    white: clamp(getPlayerAccuracy('white'), 0, 100),
    black: clamp(getPlayerAccuracy('black'), 0, 100),
  };
}

function computeAcpl(positions, moves) {
  if (!positions || positions.length < 2 || !moves || !moves.length) {
    return { white: 0, black: 0 };
  }

  let whiteLoss = 0;
  let whiteMoves = 0;
  let blackLoss = 0;
  let blackMoves = 0;

  for (let i = 0; i < moves.length; i += 1) {
    const previousCp = getPositionCp(positions[i]);
    const currentCp = getPositionCp(positions[i + 1]);
    const move = moves[i];

    if (move.color === 'w') {
      whiteLoss += Math.max(0, previousCp - currentCp);
      whiteMoves += 1;
    } else {
      blackLoss += Math.max(0, currentCp - previousCp);
      blackMoves += 1;
    }
  }

  return {
    white: whiteMoves ? (whiteLoss / whiteMoves) : 0,
    black: blackMoves ? (blackLoss / blackMoves) : 0,
  };
}

// Classify from engine evaluations and legal board state; no third-party classifier code.
function getLineWinPercentage(line) {
  return getPositionWinPercentage({ lines: [line] });
}

// Tactical candidate detection is shared independently of the UI.
function isCriticalMove(beforeEval, move) {
  return classifyCriticalMove(beforeEval, move, getLineWinPercentage);
}

function getSacrificeCandidate(beforeEval, afterEval, move) {
  return detectSacrificeCandidate(beforeEval, afterEval, move, getPositionWinPercentage);
}

// Preserve mate distance when classifying changes to a forced-mate position.
function classifyMateTransition(beforeEval, afterEval, move) {
  const before = beforeEval && beforeEval.lines && beforeEval.lines[0];
  const after = afterEval && afterEval.lines && afterEval.lines[0];
  if (!before || !after || (typeof before.mate !== 'number' && typeof after.mate !== 'number')) return null;
  const sign = move.color === 'w' ? 1 : -1;
  const prior = typeof before.mate === 'number' ? before.mate * sign : null;
  const next = typeof after.mate === 'number' ? after.mate * sign : null;
  // Lost a forced win, or allowed the opponent to force mate.
  if (prior !== null && prior > 0 && (next === null || next < 0)) return 'blunder';
  if (next !== null && next < 0 && (prior === null || prior >= 0)) return 'blunder';
  // Mate preserved: distance may shorten naturally after making a move.
  if (prior !== null && prior > 0 && next !== null && next > 0) {
    return next <= prior ? 'best' : next <= prior + 2 ? 'excellent' : 'inaccuracy';
  }
  // Already getting mated: extending the defensive survival is still worthwhile.
  if (prior !== null && prior < 0 && next !== null && next < 0) {
    return Math.abs(next) > Math.abs(prior) ? 'excellent' : 'good';
  }
  return null;
}

function classifyMove(beforeEval, afterEval, move, verifiedBrilliant = false) {
  if (!beforeEval || !afterEval || !move) return 'good';

  if (move.beforeFen && new Chess(move.beforeFen).moves().length <= 1) return 'forced';
  if (move.inBook) return 'book';
  if (move.afterFen && new Chess(move.afterFen).in_checkmate()) return 'best';

  const playedUci = move.uci;
  if (verifiedBrilliant) return 'brilliant';
  if (playedUci && beforeEval.bestMove && playedUci === beforeEval.bestMove) {
    if (isCriticalMove(beforeEval, move)) return 'critical';
    return 'best';
  }

  const mateClassification = classifyMateTransition(beforeEval, afterEval, move);
  if (mateClassification) return mateClassification;

  const before = getPositionWinPercentage(beforeEval);
  const after = getPositionWinPercentage(afterEval);
  const signedDiff = (after - before) * (move.color === 'w' ? 1 : -1);

  if (signedDiff < -20) return 'blunder';
  if (signedDiff < -10) return 'mistake';
  if (signedDiff < -5) return 'inaccuracy';
  if (signedDiff < -2) return 'good';
  return 'excellent';
}

// A missed opportunity is a large loss after the opponent just gave the mover
// a tangible chance. This is an independent heuristic, not Chess.com's model.
function classifyMissedOpportunities(moves, evaluations) {
  return moves.map((move, index) => {
    if (index === 0 || !move || !['inaccuracy', 'mistake', 'blunder'].includes(move.classification)) return move;
    const prior = moves[index - 1];
    if (!prior || !['inaccuracy', 'mistake', 'blunder'].includes(prior.classification)) return move;
    const preOpponent = evaluations[index - 1];
    const before = evaluations[index];
    const after = evaluations[index + 1];
    if (!preOpponent || !before || !after) return move;
    const mover = move.color === 'w' ? 1 : -1;
    const opportunityGained = (getPositionWinPercentage(before) - getPositionWinPercentage(preOpponent)) * mover;
    const opportunityLost = (getPositionWinPercentage(before) - getPositionWinPercentage(after)) * mover;
    const availableChance = mover === 1 ? getPositionWinPercentage(before) : 100 - getPositionWinPercentage(before);
    // Do not label routine inaccuracies or hopeless positions as missed tactics.
    if (opportunityGained >= 12 && opportunityLost >= 10 && availableChance >= 40) {
      return { ...move, classification: 'miss' };
    }
    return move;
  });
}

// Shared final classification for full reviews and personal Mistake Packs.
// Each path supplies position evaluations; identical evaluations yield identical
// labels, including the same deeper verification for sacrifice candidates.
async function classifyEvaluatedGame(moves, evaluatedPositions, options) {
  const { depth, multiPv, evaluateFen, requestId, isCurrent, onVerificationProgress, verificationEvaluators } = options;
  const verifiedSacrifices = new Map();
  const candidates = moves.map((move, index) => ({
    move, index,
    sacrifice: getSacrificeCandidate(evaluatedPositions[index], evaluatedPositions[index + 1], move),
  })).filter((entry) => entry.sacrifice)
    .sort((a, b) => b.sacrifice.score - a.sacrifice.score)
    .slice(0, 12);

  let nextCandidate = 0;
  let verifiedCount = 0;
  const retryCandidates = [];
  const verifyCandidate = async (candidate, evaluate) => {
    try {
      const rootDepth = depth + 4;
      const rootPv = Math.max(2, multiPv);
      const beforeDeep = await evaluate(candidate.move.beforeFen, {
        depth: rootDepth, multiPv: rootPv, requestId,
      });
      if (!isCurrent()) return null;
      let playedLine = beforeDeep.lines.find((line) => line.pv && line.pv[0] === candidate.move.san);
      if (!playedLine) {
        const forced = await evaluate(candidate.move.beforeFen, {
          depth: rootDepth, multiPv: 1, searchMoves: [candidate.move.uci], requestId,
        });
        if (!isCurrent()) return null;
        playedLine = forced.lines[0];
      }
      const bestLine = beforeDeep.lines[0];
      if (playedLine && bestLine) {
        const playerWin = candidate.move.color === 'w'
          ? getLineWinPercentage(playedLine) : 100 - getLineWinPercentage(playedLine);
        const bestWin = candidate.move.color === 'w'
          ? getLineWinPercentage(bestLine) : 100 - getLineWinPercentage(bestLine);
        if (playerWin >= 45 && bestWin - playerWin <= 2.5) {
          verifiedSacrifices.set(candidate.index, candidate.sacrifice);
        }
      }
    } catch (_) {
      return false;
    }
    return true;
  };
  const markVerified = () => {
    if (!isCurrent()) return;
    verifiedCount += 1;
    if (onVerificationProgress) onVerificationProgress(verifiedCount, candidates.length);
  };

  const evaluators = verificationEvaluators || [evaluateFen];
  await Promise.all(evaluators.slice(0, candidates.length).map(async (evaluate) => {
    while (isCurrent() && nextCandidate < candidates.length) {
      const candidate = candidates[nextCandidate++];
      if (await verifyCandidate(candidate, evaluate) === false && verificationEvaluators) {
        retryCandidates.push(candidate);
        return;
      }
      markVerified();
    }
  }));
  // Retry any failed or unclaimed work on the regular engine if pool workers failed.
  retryCandidates.push(...candidates.slice(nextCandidate));
  for (const candidate of retryCandidates) {
    if (!isCurrent()) return null;
    await verifyCandidate(candidate, evaluateFen);
    markVerified();
  }
  if (!isCurrent()) return null;

  const classified = moves.map((move, index) => ({
    ...move,
    sacrificedSquare: verifiedSacrifices.has(index) ? verifiedSacrifices.get(index).square : null,
    sacrificedPiece: verifiedSacrifices.has(index) ? verifiedSacrifices.get(index).piece : null,
    classification: classifyMove(evaluatedPositions[index], evaluatedPositions[index + 1], move, verifiedSacrifices.has(index)),
    bestMove: evaluatedPositions[index] && evaluatedPositions[index].bestMove ? evaluatedPositions[index].bestMove : null,
    evaluationBefore: evaluatedPositions[index],
    evaluationAfter: evaluatedPositions[index + 1],
  }));
  const baseMoves = classifyMissedOpportunities(classified, evaluatedPositions);
  // Only full Game Review needs this optional presentation annotation.
  // Never run human prediction on the Mistake Pack or alter base grades.
  if (!options.trickyGame) return baseMoves;
  try {
    if (options.onTrickyProgress) options.onTrickyProgress(0, 0);
    return await annotateTrickyMoves(options.trickyGame, baseMoves, {
      depth, requestId, isCurrent,
      evaluateFen: verificationEvaluators?.[0] || evaluateFen,
      onProgress: options.onTrickyProgress,
    });
  } catch (_) {
    return baseMoves;
  }
}

function getMatchSummary(sanMoves) {
  if (!sanMoves || !sanMoves.length) return null;

  let best = null;
  const normalizedMoves = sanMoves.map(normalizeSan);

  OPENING_CATALOG.forEach((opening) => {
    (opening.lines || []).forEach((line) => {
      const lineMoves = Array.isArray(line.moves) ? line.moves : [];
      let matched = 0;

      while (
        matched < sanMoves.length &&
        matched < lineMoves.length &&
        normalizedMoves[matched] === normalizeSan(lineMoves[matched])
      ) {
        matched += 1;
      }

      if (!best || matched > best.matchedPlies) {
        best = {
          openingKey: opening.key,
          openingTitle: opening.title,
          lineName: line.name || null,
          matchedPlies: matched,
          finishedLine: matched === lineMoves.length && lineMoves.length > 0,
        };
      }
    });
  });

  if (!best || best.matchedPlies < 1) return null;
  return best;
}

function parsePgn(rawText, orientationOverride) {
  const text = String(rawText || '').trim();
  if (!text) {
    return { ok: false, error: 'Paste a PGN first.' };
  }

  const game = new Chess();
  let loaded = false;

  try {
    loaded = game.load_pgn(text, { sloppy: true });
  } catch (_) {
    return { ok: false, error: 'Could not parse that PGN.' };
  }

  if (!loaded) {
    return { ok: false, error: 'Could not parse that PGN.' };
  }

  const headers = game.header();
  const verboseMoves = game.history({ verbose: true });

  if (!verboseMoves.length) {
    return { ok: false, error: 'No moves found in that PGN.' };
  }

  const replay = new Chess();
  const positions = [{ fen: replay.fen(), ply: 0, san: null, uci: null }];
  const moves = [];

  for (let i = 0; i < verboseMoves.length; i += 1) {
    const verboseMove = verboseMoves[i];
    const beforeFen = replay.fen();
    const applied = replay.move(verboseMove.san, { sloppy: true });

    if (!applied) {
      return { ok: false, error: `Move ${i + 1} could not be replayed.` };
    }

    const move = {
      index: i,
      ply: i + 1,
      turnNumber: Math.floor(i / 2) + 1,
      color: applied.color,
      san: applied.san,
      uci: moveToUci(applied),
      from: applied.from,
      to: applied.to,
      flags: applied.flags || '',
      captured: applied.captured || null,
      promotion: applied.promotion || null,
      isCapture: Boolean(applied.captured || (applied.flags && /[ce]/.test(applied.flags))),
      beforeFen,
      afterFen: replay.fen(),
      inBook: false,
    };

    moves.push(move);
    positions.push({
      fen: replay.fen(),
      ply: i + 1,
      san: applied.san,
      uci: move.uci,
    });
  }

  // The opening catalog is a training repertoire, not an exhaustive opening book.
  // Recognize a small set of standard first moves even when the repertoire omits them.
  // Do not excuse arbitrary early moves: unusual moves still use engine classification.
  const standardFirstMoves = new Set(['e4', 'd4', 'c4', 'Nf3', 'Nc3', 'g3', 'b3', 'f4']);
  const standardReplies = new Set(['e5', 'd5', 'c5', 'Nf6', 'e6', 'c6', 'g6', 'd6', 'b6', 'f5']);
  if (moves[0] && standardFirstMoves.has(moves[0].san)) moves[0].inBook = true;
  if (moves[0]?.inBook && moves[1] && standardReplies.has(moves[1].san)) moves[1].inBook = true;

  const match = getMatchSummary(moves.map((move) => move.san));
  if (match && match.matchedPlies > 0) {
    for (let i = 0; i < moves.length && i < match.matchedPlies; i += 1) {
      moves[i].inBook = true;
    }
  }

  if (/\[%(?:clk|emt|timestamp)\s/i.test(text)) {
    const comments = new Map(game.get_comments().map(({ fen, comment }) => [fen, comment]));
    readFairPlayClocks(moves, comments, headers.TimeControl, headers).forEach((seconds, index) => {
      moves[index].fairPlaySeconds = seconds;
      const comment = comments.get(moves[index].afterFen) || '';
      const clock = /\[%clk\s+(\d+(?::\d{1,2}){0,2}(?:\.\d+)?)\s*\]/i.exec(comment);
      if (clock) {
        const parts = clock[1].split(':').map(Number);
        const remaining = parts.reduce((total, part) => total * 60 + part, 0);
        if (Number.isFinite(remaining) && parts.slice(1).every(part => part < 60)) {
          moves[index].reviewClockSeconds = remaining;
        }
      }
    });
  }

  return {
    ok: true,
    pgn: text,
    headers,
    moves,
    positions,
    orientation: orientationOverride || 'white',
    result: headers.Result || '*',
    match,
  };
}



// ---------------------------------------------------------------------------
// Parallel review workers
// Full-game review evaluates every position independently, so we spread the
// positions across a small pool of Stockfish workers instead of one at a time.
// The pool is warmed up when the page opens so the first click has no startup wait.
// ---------------------------------------------------------------------------
const MAX_REVIEW_WORKERS = 4;

function getReviewWorkerCount() {
  if (typeof navigator === 'undefined') return 2;
  const cores = Number(navigator.hardwareConcurrency) || 4;
  const memory = Number(navigator.deviceMemory) || 4;
  const byCores = Math.floor(cores / 2);
  const byMemory = memory >= 4 ? MAX_REVIEW_WORKERS : 2;
  return clamp(Math.min(byCores, byMemory), 1, MAX_REVIEW_WORKERS);
}

function stopReviewWorkerHandle(handle) {
  if (!handle || !handle.busy) return;
  try { handle.worker.postMessage('stop'); } catch (_) {}
}

async function evaluateOnReviewHandle(handle, fen, { depth, multiPv, searchMoves, isCurrent }) {
  if (handle.failed) throw new Error('review worker unavailable');
  try {
    if (handle.multiPv !== multiPv) {
      await sendCommandsToWorker(handle, [`setoption name MultiPV value ${multiPv}`, 'isready'], 'readyok', null, 10000);
      handle.multiPv = multiPv;
    }
    if (!isCurrent()) return null;
    handle.busy = true;
    const search = searchMoves && searchMoves.length ? ` searchmoves ${searchMoves.join(' ')}` : '';
    const results = await sendCommandsToWorker(
      handle,
      [`position fen ${fen}`, `go depth ${depth}${search}`],
      'bestmove',
      null,
      45000
    );
    return isCurrent() ? parseEvaluationResults(results, fen) : null;
  } catch (error) {
    handle.failed = true;
    disposeReviewWorkerHandle(handle);
    throw error;
  } finally {
    handle.busy = false;
  }
}

function waitMs(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function getEvaluationCacheKey(fen, depth, multiPv, searchMoves) {
  return `${fen}|d${depth}|pv${multiPv}${searchMoves ? `|search:${searchMoves.join(',')}` : ''}`;
}

function getPaddedNumber(value) {
  return String(value).padStart(2, '0');
}

async function getChessComUserRecentGames(username, signal, onProgress) {
  const trimmed = String(username || '').trim();
  if (!trimmed) return [];

  const date = new Date();
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const paddedMonth = getPaddedNumber(month);

  const urls = [
    `https://api.chess.com/pub/player/${encodeURIComponent(trimmed.toLowerCase())}/games/${year}/${paddedMonth}`,
  ];

  if (month === 1) {
    urls.push(`https://api.chess.com/pub/player/${encodeURIComponent(trimmed.toLowerCase())}/games/${year - 1}/12`);
  } else {
    urls.push(`https://api.chess.com/pub/player/${encodeURIComponent(trimmed.toLowerCase())}/games/${year}/${getPaddedNumber(month - 1)}`);
  }

  const request = new window.AbortController();
  const abort = () => request.abort();
  if (signal.aborted) return [];
  signal.addEventListener('abort', abort, { once: true });
  const deadline = window.setTimeout(abort, 12000);
  const recent = new Map();
  let incomplete = false;
  let currentMonthReady = false;
  const failedRecentMonths = new Set();
  const list = () => Array.from(recent.values())
    .sort((a, b) => b.playedAt - a.playedAt).slice(0, RECENT_PACK_GAME_LIMIT);
  const loadMonth = async (url) => {
    const recentMonth = urls.includes(url);
    try {
      const games = formatChessComGames(await fetchChessComArchive(url, request.signal, recentMonth ? 'no-store' : 'default'), RECENT_PACK_GAME_LIMIT);
      if (request.signal.aborted) throw new Error('Archive request aborted.');
      const previousSize = recent.size;
      for (const game of games) {
        if (!recent.has(game.id)) recent.set(game.id, game);
      }
      if (currentMonthReady && recent.size !== previousSize) onProgress(list());
    } catch (_) {
      incomplete = true;
      if (recentMonth) failedRecentMonths.add(url);
    }
  };

  try {
    const currentMonth = loadMonth(urls[0]);
    const previousMonth = loadMonth(urls[1]);
    await currentMonth;
    // Never publish an older month ahead of the current month's response.
    currentMonthReady = true;
    if (recent.size) onProgress(list());
    if (recent.size < RECENT_PACK_GAME_LIMIT) await previousMonth;
    else failedRecentMonths.delete(urls[1]);

    if (!request.signal.aborted && (recent.size < RECENT_PACK_GAME_LIMIT || failedRecentMonths.size)) {
      // Backfill sparse months without holding the already visible games.
      try {
        const base = `https://api.chess.com/pub/player/${encodeURIComponent(trimmed.toLowerCase())}/games/`;
        const response = await fetch(`${base}archives`, { signal: request.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Could not load Chess.com archive list.');
        const { archives } = await response.json();
        if (!Array.isArray(archives)) throw new Error('Invalid Chess.com archive list.');
        // A month with no games may have no archive at all.
        for (const url of failedRecentMonths) {
          if (!archives.includes(url)) failedRecentMonths.delete(url);
        }
        if (!archives.length && !recent.size) return [];
        const older = [...new Set(archives)].filter(url => typeof url === 'string' &&
          url.startsWith(base) && /^\d{4}\/(?:0[1-9]|1[0-2])$/.test(url.slice(base.length)) &&
          url < urls[1]).sort().reverse();
        for (const url of older) {
          if (request.signal.aborted || recent.size >= RECENT_PACK_GAME_LIMIT) break;
          await loadMonth(url);
        }
      } catch (_) {
        incomplete = true;
      }
    }
    if (failedRecentMonths.size || (!recent.size && (incomplete || request.signal.aborted))) {
      throw new Error('Could not load games from Chess.com.');
    }
    return list();
  } finally {
    window.clearTimeout(deadline);
    signal.removeEventListener('abort', abort);
    abort();
  }
}

async function fetchChessComArchive(url, signal, cache = 'default') {
  const response = await fetch(url, { method: 'GET', signal, cache });
  const data = await response.json();
  if (response.status >= 400 && data?.message !== 'Date cannot be set in the future') {
    throw new Error('Could not load games from Chess.com.');
  }
  if (cache === 'no-store' && !Array.isArray(data?.games) && data?.message !== 'Date cannot be set in the future') {
    throw new Error('Invalid Chess.com archive response.');
  }
  return Array.isArray(data?.games) ? data.games : [];
}

function formatChessComGames(games, limit = Infinity) {
  return games
    .filter((game) => game && game.pgn && game.end_time)
    .sort((a, b) => (b.end_time || 0) - (a.end_time || 0))
    .slice(0, limit)
    .map((game) => {
      const result = game.pgn.match(/\[Result "(.*?)"\]/)?.[1] || '*';
      const movesNb = game.pgn.match(/\d+?\. /g)?.length;
      const [base, inc] = String(game.time_control || '').split('+');
      const baseSeconds = Number(base || 0);
      let timeControl = game.time_class || 'Game';
      if (baseSeconds > 0) {
        if (baseSeconds < 60) timeControl = `${baseSeconds}s${inc ? `+${inc}` : ''}`;
        else timeControl = `${Math.floor(baseSeconds / 60)}m${inc ? `+${inc}` : ''}`;
      }

      return {
        id: game.uuid || game.url || `${game.end_time}`,
        pgn: game.pgn,
        result,
        url: game.url,
        date: game.end_time ? new Date(game.end_time * 1000).toLocaleDateString() : '',
        playedAt: game.end_time * 1000,
        timeControl,
        speedClass: game.time_class || getSpeedClassFromSeconds(baseSeconds),
        sourceType: 'chesscom',
        isRated: typeof game.rated === 'boolean' ? game.rated : null,
        rated: game.rated === true && (game.rules === 'chess' || !game.rules) && game.time_class !== 'daily',
        movesNb: movesNb ? movesNb * 2 : 0,
        accuracy: { white: game.accuracies?.white, black: game.accuracies?.black },
        white: {
          name: game.white && game.white.username ? game.white.username : 'White',
          rating: game.white && game.white.rating ? game.white.rating : 0,
          title: game.white && game.white.title ? game.white.title : '',
        },
        black: {
          name: game.black && game.black.username ? game.black.username : 'Black',
          rating: game.black && game.black.rating ? game.black.rating : 0,
          title: game.black && game.black.title ? game.black.title : '',
        },
      };
    });
}

async function getChessComFairPlayGames(username, signal) {
  const player = encodeURIComponent(username.trim().toLowerCase());
  const base = `https://api.chess.com/pub/player/${player}/games/`;
  const response = await fetch(`${base}archives`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load Chess.com archive list.');
  const { archives } = await response.json();
  if (!Array.isArray(archives)) throw new Error('Chess.com returned an invalid archive list.');
  const months = [...new Set(archives)].filter((url) => typeof url === 'string' &&
    url.startsWith(base) && /^\d{4}\/(?:0[1-9]|1[0-2])$/.test(url.slice(base.length))).sort().reverse();
  const recent = new Map();
  let partial = false;
  for (const month of months) {
    let games;
    try {
      games = formatChessComGames(await fetchChessComArchive(month, signal, 'no-store'));
    } catch (error) {
      if (signal.aborted || !recent.size) throw error;
      partial = true;
      break;
    }
    for (const game of games) {
      if (game.rated && (!game.movesNb || game.movesNb >= 15) && !recent.has(game.id)) {
        recent.set(game.id, game);
      }
    }
    if (recent.size >= FAIR_PLAY_PROFILE_GAME_LIMIT) break;
  }
  return { games: Array.from(recent.values()).slice(0, FAIR_PLAY_PROFILE_GAME_LIMIT), partial };
}

async function getLichessUserRecentGames(username, signal, fairPlay = false) {
  const trimmed = String(username || '').trim();
  if (!trimmed) return [];

  const response = await fetch(
    `https://lichess.org/api/games/user/${encodeURIComponent(trimmed)}?until=${Date.now()}&max=${fairPlay ? 400 : RECENT_PACK_GAME_LIMIT}&pgnInJson=true&sort=dateDesc&clocks=true${fairPlay ? '&rated=true&perfType=ultraBullet,bullet,blitz,rapid,classical' : ''}`,
    { method: 'GET', headers: { accept: 'application/x-ndjson' }, signal, cache: 'no-store' }
  );

  if (response.status >= 400) {
    throw new Error('Could not load games from Lichess.');
  }

  const raw = await response.text();
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .map((game) => ({
      id: game.id,
      pgn: game.pgn,
      result: game.status === 'draw' ? '1/2-1/2' : game.winner === 'white' ? '1-0' : game.winner === 'black' ? '0-1' : '*',
      url: `https://lichess.org/${game.id}`,
      date: new Date(game.createdAt || game.lastMoveAt).toLocaleDateString(),
      playedAt: game.lastMoveAt || game.createdAt,
      timeControl: game.clock ? `${Math.floor((game.clock.initial || 0) / 60)}+${game.clock.increment || 0}` : 'Game',
      speedClass: game.speed || (game.clock ? getSpeedClassFromSeconds(game.clock.initial || 0) : 'game'),
      sourceType: 'lichess',
      isRated: typeof game.rated === 'boolean' ? game.rated : null,
      rated: game.rated === true && game.variant === 'standard' && game.speed !== 'correspondence',
      movesNb: game.moves ? game.moves.split(' ').length : 0,
      accuracy: { white: game.players?.white?.analysis?.accuracy, black: game.players?.black?.analysis?.accuracy },
      white: {
        name: game.players && game.players.white && game.players.white.user ? game.players.white.user.name : 'White',
        rating: game.players && game.players.white ? game.players.white.rating : 0,
        title: game.players && game.players.white && game.players.white.user ? game.players.white.user.title : '',
      },
      black: {
        name: game.players && game.players.black && game.players.black.user ? game.players.black.user.name : 'Black',
        rating: game.players && game.players.black ? game.players.black.rating : 0,
        title: game.players && game.players.black && game.players.black.user ? game.players.black.user.title : '',
      },
    }));
}

function getPerspectiveResult(result, game, focusUsername) {
  const normalized = String(focusUsername || '').trim().toLowerCase();
  const whiteName = String((game && game.white && game.white.name) || '').trim().toLowerCase();
  const blackName = String((game && game.black && game.black.name) || '').trim().toLowerCase();
  const score = String(result || '*');

  if (!normalized || (normalized !== whiteName && normalized !== blackName)) {
    return { label: score, className: 'neutral' };
  }

  if (score === '1/2-1/2') {
    return { label: '½', className: 'draw' };
  }

  const isWhite = normalized === whiteName;
  const won = (score === '1-0' && isWhite) || (score === '0-1' && !isWhite);
  const lost = (score === '1-0' && !isWhite) || (score === '0-1' && isWhite);

  if (won) return { label: 'W', className: 'win' };
  if (lost) return { label: 'L', className: 'loss' };
  return { label: score, className: 'neutral' };
}

function getHeaderPlayer(headers, side) {
  const prefix = side === 'black' ? 'Black' : 'White';
  return {
    name: headers && headers[`${prefix}`] ? headers[`${prefix}`] : prefix,
    rating: headers && headers[`${prefix}Elo`] ? headers[`${prefix}Elo`] : '',
    title: headers && headers[`${prefix}Title`] ? headers[`${prefix}Title`] : '',
  };
}

function getPlayerInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2);

  if (!parts.length) return '?';
  return parts.map((part) => part.charAt(0).toUpperCase()).join('');
}

function createEmptyClassificationBucket() {
  return {
    book: 0,
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    forced: 0,
    brilliant: 0,
    critical: 0,
    tricky: 0,
    miss: 0,
  };
}

function getMoveClassificationCounts(moves) {
  const counts = {
    white: createEmptyClassificationBucket(),
    black: createEmptyClassificationBucket(),
  };

  (moves || []).forEach((move) => {
    if (!move || !move.color) return;

    const side = move.color === 'w' ? 'white' : 'black';
    const key = getDisplayClassification(move);

    if (!key || counts[side][key] === undefined) return;
    counts[side][key] += 1;
  });

  return counts;
}

function getPerspectiveCpValue(cp, color) {
  const numeric = Number(cp || 0);
  return color === 'b' ? -numeric : numeric;
}

function getPerspectivePositionCp(position, color) {
  return getPerspectiveCpValue(getPositionCp(position), color);
}

function getPerspectiveWinPercentage(position, color) {
  const value = clamp(getPositionWinPercentage(position), 0, 100);
  return color === 'b' ? 100 - value : value;
}

function getPuzzleSeverityRank(classification) {
  if (classification === 'blunder') return 3;
  if (classification === 'mistake' || classification === 'miss') return 2;
  if (classification === 'inaccuracy') return 1;
  return 0;
}

function formatCpSwing(cpLoss) {
  const numeric = Number(cpLoss || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0.0';
  return (numeric / 100).toFixed(1);
}

function getPuzzleGoalLabel(classification) {
  return classification === 'inaccuracy' ? 'Find a better move' : 'Find the best move';
}

function isSanPieceMove(san) {
  return /^[KQRBN]/.test(String(san || ''));
}

function isSanCastleMove(san) {
  return /^O-O(-O)?/.test(String(san || ''));
}

function isSanPawnMove(san) {
  const value = String(san || '');
  if (!value) return false;
  if (isSanCastleMove(value)) return false;
  return !isSanPieceMove(value);
}

function getPuzzleHintText(puzzle) {
  if (!puzzle) return '';

  const bestSan = String(puzzle.bestSan || '');
  const playedSan = String(puzzle.playedSan || '');

  if (bestSan.indexOf('#') !== -1) return 'There is a direct finish here.';
  if (bestSan.indexOf('+') !== -1) return 'Start with a forcing check.';
  if (bestSan.indexOf('x') !== -1) return 'There is a stronger capture here.';
  if (isSanCastleMove(bestSan)) return 'King safety mattered more than the game move.';
  if (isSanPieceMove(bestSan) && isSanPawnMove(playedSan)) return 'A piece move fixes this faster than another pawn move.';
  if (isSanPieceMove(bestSan) && isSanPieceMove(playedSan)) return 'A different piece move was stronger here.';
  if (isSanPieceMove(bestSan)) return 'A more active piece move was stronger here.';
  return 'The game move was too slow. Look for the move that changes the position immediately.';
}

function getSpeedClassFromSeconds(totalSeconds) {
  const numeric = Number(totalSeconds || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return 'game';
  if (numeric < 180) return 'bullet';
  if (numeric < 600) return 'blitz';
  if (numeric < 1500) return 'rapid';
  return 'classical';
}

function getGameSideForUsername(game, username) {
  const normalized = String(username || '').trim().toLowerCase();
  if (!normalized || !game) return 'white';

  const blackName = String((game.black && game.black.name) || '').trim().toLowerCase();

  if (blackName === normalized) return 'black';
  return 'white';
}

function matchesPackFilters(game, username, sideFilter, speedFilter, ratingFilter = 'all') {
  if (!game) return false;
  if (ratingFilter === 'rated' && game.isRated !== true) return false;
  if (ratingFilter === 'unrated' && game.isRated !== false) return false;

  if (sideFilter && sideFilter !== 'all') {
    const userSide = getGameSideForUsername(game, username);
    if (userSide !== sideFilter) return false;
  }

  if (speedFilter && speedFilter !== 'all') {
    const speedClass = String(game.speedClass || '').toLowerCase();
    if (speedClass !== speedFilter) return false;
  }

  return true;
}

function getPackThemeLabel(puzzle) {
  if (!puzzle) return 'Other mistakes';

  const bestSan = String(puzzle.bestSan || '');
  const playedSan = String(puzzle.playedSan || '');

  if (bestSan.indexOf('#') !== -1) return 'Missed mate';
  if (bestSan.indexOf('+') !== -1) return 'Missed forcing move';
  if (bestSan.indexOf('x') !== -1 && playedSan.indexOf('x') === -1) return 'Missed capture';
  if (/^O-O(-O)?/.test(bestSan)) return 'King safety';
  if (/^[NBRQ].*x/.test(bestSan)) return 'Missed tactic';
  if (/^[NBRQ]/.test(bestSan) && /^[a-h]/.test(playedSan)) return 'Slow pawn move';
  if (playedSan.indexOf('x') !== -1 && bestSan.indexOf('x') === -1) return 'Bad recapture';
  if (puzzle.classification === 'blunder') return 'Big tactical miss';
  return 'Other mistakes';
}

function getPackPuzzleSignature(puzzle) {
  const fenKey = String(puzzle && puzzle.beforeFen ? puzzle.beforeFen : '')
    .split(' ')
    .slice(0, 4)
    .join(' ');

  return [fenKey, puzzle && puzzle.bestMove ? puzzle.bestMove : '', puzzle && puzzle.color ? puzzle.color : ''].join('|');
}

function getEvaluationLineScore(line) {
  if (!line) return 0;
  if (typeof line.mate === 'number') {
    const distance = Math.max(0, 100 - Math.abs(line.mate));
    return line.mate > 0 ? 100000 + distance : -100000 - distance;
  }
  return typeof line.cp === 'number' ? line.cp : 0;
}

function getTopLineGap(position) {
  const lines = position && Array.isArray(position.lines) ? position.lines : [];
  if (!lines.length) return 0;
  if (lines.length === 1) return 999999;
  return Math.max(0, getEvaluationLineScore(lines[0]) - getEvaluationLineScore(lines[1]));
}

function isForcingSan(value) {
  const san = String(value || '');
  return san.indexOf('#') !== -1 || san.indexOf('+') !== -1 || san.indexOf('x') !== -1;
}

function shouldKeepPackPuzzle(puzzle) {
  if (!puzzle) return false;
  if (puzzle.classification !== 'mistake' && puzzle.classification !== 'blunder' && puzzle.classification !== 'miss') return false;
  if (puzzle.inBook) return false;
  if (puzzle.turnNumber <= 3) return false;
  if (puzzle.beforePerspectiveCp <= -260) return false;
  if (puzzle.winSwing < 6) return false;

  const tactical = Boolean(puzzle.isCapture || puzzle.isForcingBest || puzzle.isForcingPlayed);
  const lineGap = Number(puzzle.lineGap || 0);

  if (lineGap < 70 && !tactical) return false;
  if (puzzle.turnNumber <= 5 && (!tactical || lineGap < 120)) return false;
  if ((puzzle.classification === 'mistake' || puzzle.classification === 'miss') && !tactical && lineGap < 110) return false;

  return true;
}

function shouldKeepSingleGamePuzzle(puzzle) {
  if (!puzzle) return false;
  if (puzzle.turnNumber <= 4) return false;
  if (puzzle.inBook) return false;
  if (puzzle.bestMove === puzzle.playedMove) return false;

  // Practice the review's errors after the first four moves, even in a losing position.
  // Packs keep their stricter selection; single games use a meaningful loss.
  return puzzle.cpLoss >= 40 && puzzle.winSwing >= 5;
}

function waitForNextPaint() {
  return new Promise((resolve) => {
    // Message tasks do not depend on background-tab timer budgets.
    if (typeof MessageChannel === 'undefined') { window.setTimeout(resolve, 0); return; }
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(); };
    channel.port2.postMessage(null);
  });
}

function getPackEvaluationIndexes(parsed) {
  if (!parsed || !Array.isArray(parsed.moves) || !Array.isArray(parsed.positions) || !parsed.positions.length) {
    return [];
  }

  const focusColor = parsed.orientation === 'black' ? 'b' : 'w';
  const needed = new Set();

  parsed.moves.forEach((move, index) => {
    if (!move || move.color !== focusColor) return;
    if (!parsed.positions[index] || !parsed.positions[index + 1]) return;
    needed.add(index);
    needed.add(index + 1);
  });

  return Array.from(needed).sort((a, b) => a - b);
}

function buildPersonalPack(analyzedGames) {
  const strongestBySignature = new Map();

  (analyzedGames || []).forEach((entry, index) => {
    if (!entry || !entry.gameData) return;

    const sourceGame = entry.sourceGame || {};
    const queue = buildPuzzleQueue(entry.gameData, {
      idPrefix: `${sourceGame.id || `game-${index}`}`,
      sourceUrl: sourceGame.url || '',
      date: sourceGame.date || '',
      gameId: sourceGame.id || '',
      sourceType: sourceGame.sourceType || '',
      white: sourceGame.white || null,
      black: sourceGame.black || null,
      strictPackMode: true,
    }).map((puzzle) => ({
      ...puzzle,
      themeLabel: getPackThemeLabel(puzzle),
    }));

    queue.forEach((puzzle) => {
      const signature = getPackPuzzleSignature(puzzle);
      const existing = strongestBySignature.get(signature);

      if (!existing) {
        strongestBySignature.set(signature, puzzle);
        return;
      }

      const nextRank = getPuzzleSeverityRank(puzzle.classification);
      const existingRank = getPuzzleSeverityRank(existing.classification);

      if (nextRank > existingRank || (nextRank === existingRank && puzzle.cpLoss > existing.cpLoss)) {
        strongestBySignature.set(signature, puzzle);
      }
    });
  });

  const deduped = Array.from(strongestBySignature.values());
  const themeCounts = deduped.reduce((acc, puzzle) => {
    const key = puzzle.themeLabel || 'Other mistakes';
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  const openingCounts = deduped.reduce((acc, puzzle) => {
    const key = puzzle.openingTitle || '';
    if (!key) return acc;
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  const sorted = deduped
    .sort((a, b) => (
      (themeCounts[b.themeLabel || ''] || 0) - (themeCounts[a.themeLabel || ''] || 0) ||
      getPuzzleSeverityRank(b.classification) - getPuzzleSeverityRank(a.classification) ||
      b.cpLoss - a.cpLoss ||
      a.ply - b.ply
    ))
    .slice(0, MAX_PACK_PUZZLES);

  return {
    puzzles: sorted,
    themes: Object.entries(themeCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([label, count]) => ({ label, count })),
    topOpenings: Object.entries(openingCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([label, count]) => ({ label, count })),
    candidateCount: deduped.length,
  };
}

function mergePackPuzzleQueue(existingPuzzles, nextPuzzles) {
  const merged = Array.isArray(existingPuzzles) ? existingPuzzles.slice() : [];
  const seen = new Set(merged.map((puzzle) => getPackPuzzleSignature(puzzle)));

  (nextPuzzles || []).forEach((puzzle) => {
    const signature = getPackPuzzleSignature(puzzle);
    if (seen.has(signature)) return;
    seen.add(signature);
    merged.push(puzzle);
  });

  return merged.slice(0, MAX_PACK_PUZZLES);
}

function buildPuzzleQueue(gameData, options) {
  if (!gameData || !Array.isArray(gameData.moves) || !gameData.moves.length) return [];

  const settings = options || {};
  const focusColor = gameData.orientation === 'black' ? 'b' : 'w';
  const headers = gameData.headers || {};
  const whitePlayer = settings.white || getHeaderPlayer(headers, 'white');
  const blackPlayer = settings.black || getHeaderPlayer(headers, 'black');
  const playerName = focusColor === 'w' ? (whitePlayer.name || 'White') : (blackPlayer.name || 'Black');
  const opponentName = focusColor === 'w' ? (blackPlayer.name || 'Black') : (whitePlayer.name || 'White');
  const sourceUrl = settings.sourceUrl || (typeof headers.Site === 'string' && /^https?:/i.test(headers.Site) ? headers.Site : '');
  const opening = gameData.match || null;
  const idPrefix = settings.idPrefix ? `${settings.idPrefix}-` : '';
  const totalPlies = gameData.moves.length;

  const thresholds = {
    blunder: 120,
    mistake: 75,
    miss: 75,
    inaccuracy: 40,
  };

  return gameData.moves
    .filter((move) => (
      move &&
      move.color === focusColor &&
      move.bestMove &&
      move.evaluationBefore &&
      move.evaluationAfter &&
      (move.classification === 'blunder' || move.classification === 'mistake' || move.classification === 'miss' || move.classification === 'inaccuracy')
    ))
    .map((move) => {
      const beforePerspectiveCp = getPerspectivePositionCp(move.evaluationBefore, focusColor);
      const afterPerspectiveCp = getPerspectivePositionCp(move.evaluationAfter, focusColor);
      const cpLoss = Math.max(0, beforePerspectiveCp - afterPerspectiveCp);
      const beforeWin = getPerspectiveWinPercentage(move.evaluationBefore, focusColor);
      const afterWin = getPerspectiveWinPercentage(move.evaluationAfter, focusColor);
      const winSwing = Math.max(0, beforeWin - afterWin);
      const bestSan = getBestMoveSan(move.beforeFen, move.bestMove);
      const lineGap = getTopLineGap(move.evaluationBefore);

      return {
        id: `${idPrefix}puzzle-${move.ply}`,
        gameId: settings.gameId || '',
        ply: move.ply,
        turnNumber: move.turnNumber,
        color: focusColor,
        sideLabel: focusColor === 'w' ? 'White' : 'Black',
        beforeFen: move.beforeFen,
        conversionPosition: getConversionPosition(move, gameData.moves[move.ply - 2]),
        playedMove: move.uci,
        playedSan: move.san,
        bestMove: move.bestMove,
        bestSan,
        classification: move.classification,
        inBook: Boolean(move.inBook),
        isCapture: Boolean(move.isCapture),
        isForcingBest: isForcingSan(bestSan),
        isForcingPlayed: isForcingSan(move.san),
        lineGap,
        cpLoss,
        lossLabel: formatCpSwing(cpLoss),
        beforePerspectiveCp,
        afterPerspectiveCp,
        winSwing,
        goalLabel: getPuzzleGoalLabel(move.classification),
        playerName,
        opponentName,
        whiteName: whitePlayer.name || 'White',
        whiteRating: whitePlayer.rating || 0,
        whiteTitle: whitePlayer.title || '',
        blackName: blackPlayer.name || 'Black',
        blackRating: blackPlayer.rating || 0,
        blackTitle: blackPlayer.title || '',
        totalPlies,
        result: gameData.result || headers.Result || '*',
        sourceUrl,
        sourceType: settings.sourceType || '',
        date: settings.date || headers.Date || '',
        openingKey: opening && opening.openingKey ? opening.openingKey : '',
        openingTitle: opening && opening.openingTitle ? opening.openingTitle : '',
        lineName: opening && opening.lineName ? opening.lineName : '',
      };
    })
    .filter((puzzle) => (
      puzzle.bestSan &&
      (settings.strictPackMode
        ? puzzle.beforePerspectiveCp > -320 &&
          puzzle.cpLoss >= (thresholds[puzzle.classification] || 0) &&
          puzzle.winSwing >= 4 &&
          shouldKeepPackPuzzle(puzzle)
        : shouldKeepSingleGamePuzzle(puzzle))
    ))
    .sort((a, b) => (
      getPuzzleSeverityRank(b.classification) - getPuzzleSeverityRank(a.classification) ||
      b.cpLoss - a.cpLoss ||
      a.ply - b.ply
    ))
    .slice(0, 12);
}

function getBestMoveSan(fen, bestMove) {
  if (!fen || !bestMove) return '';
  try {
    const game = new Chess(fen);
    const applied = game.move(uciToMoveObject(bestMove));
    return applied ? applied.san : '';
  } catch (_) {
    return '';
  }
}

function getSquareCenter(square, orientation, boardSize = 100) {
  if (!square || square.length < 2) return null;
  const file = square.charCodeAt(0) - 97;
  const rank = parseInt(square[1], 10);
  if (Number.isNaN(file) || Number.isNaN(rank) || file < 0 || file > 7 || rank < 1 || rank > 8) return null;

  const col = orientation === 'white' ? file : 7 - file;
  const row = orientation === 'white' ? 8 - rank : rank - 1;
  const cellSize = boardSize / 8;
  const x = (col + 0.5) * cellSize;
  const y = (row + 0.5) * cellSize;

  return {
    x,
    y,
    left: `${x}px`,
    top: `${y}px`,
  };
}

function getMoveArrow(move) {
  if (!move || !move.from || !move.to) return null;
  return { from: move.from, to: move.to, uci: moveToUci(move) };
}

function getUciArrow(uci) {
  const value = String(uci || '');
  if (value.length < 4) return null;
  return { from: value.slice(0, 2), to: value.slice(2, 4), uci: value };
}

function offsetBoardPoint(point, xOffset, yOffset, boardSize) {
  if (!point) return null;
  const min = 8;
  const max = Math.max(min, boardSize - min);
  const x = clamp(point.x + xOffset, min, max);
  const y = clamp(point.y + yOffset, min, max);

  return {
    x,
    y,
    left: `${x}px`,
    top: `${y}px`,
  };
}

function getArrowPath(from, to) {
  if (!from || !to) return '';
  return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
}

function getKnightArrowPath(from, to) {
  if (!from || !to) return '';

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const shouldMoveVerticalFirst = Math.abs(dy) >= Math.abs(dx);
  const cornerX = shouldMoveVerticalFirst ? from.x : to.x;
  const cornerY = shouldMoveVerticalFirst ? to.y : from.y;

  return `M ${from.x} ${from.y} L ${cornerX} ${cornerY} L ${to.x} ${to.y}`;
}

function isKnightArrow(arrow) {
  if (!arrow || !arrow.from || !arrow.to) return false;
  const fromFile = arrow.from.charCodeAt(0) - 97;
  const toFile = arrow.to.charCodeAt(0) - 97;
  const fromRank = parseInt(arrow.from[1], 10);
  const toRank = parseInt(arrow.to[1], 10);
  if ([fromFile, toFile, fromRank, toRank].some((value) => Number.isNaN(value))) return false;

  const fileDiff = Math.abs(toFile - fromFile);
  const rankDiff = Math.abs(toRank - fromRank);
  return (fileDiff === 1 && rankDiff === 2) || (fileDiff === 2 && rankDiff === 1);
}

function OverviewTooltips() {
  const [tip, setTip] = useState(null);
  const popup = useRef(null);
  useEffect(() => {
    const selector = '.gr-overview-card [data-overview-tooltip]';
    const show = e => {
      const target = e.target.closest?.(selector);
      if (target) setTip({ target, text: target.dataset.overviewTooltip });
    };
    const hide = () => setTip(null);
    const leave = e => {
      const target = e.target.closest?.(selector);
      if (target && !target.contains(e.relatedTarget)) hide();
    };
    const escape = e => { if (e.key === 'Escape') hide(); };
    const listeners = [['pointerover', show], ['pointerout', leave], ['focusin', show], ['focusout', leave], ['keydown', escape], ['pointerdown', hide]];
    listeners.forEach(([event, handler]) => document.addEventListener(event, handler));
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      listeners.forEach(([event, handler]) => document.removeEventListener(event, handler));
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, []);
  useLayoutEffect(() => {
    if (!tip || !popup.current) return;
    const a = tip.target.getBoundingClientRect();
    const b = popup.current.getBoundingClientRect();
    const above = a.top - b.height - 8;
    Object.assign(popup.current.style, {
      left: `${Math.max(8, Math.min(window.innerWidth - b.width - 8, a.left + (a.width - b.width) / 2))}px`,
      top: `${Math.max(8, Math.min(window.innerHeight - b.height - 8, above >= 8 ? above : a.bottom + 8))}px`,
      visibility: 'visible',
    });
  }, [tip]);
  return tip ? createPortal(<div ref={popup} className="gr-review-skill-popup" role="tooltip" style={{ visibility: 'hidden' }}>{tip.text}</div>, document.body) : null;
}

function ReviewSkillIcon({ skill, side, category }) {
  const anchor = useRef(null);
  const popup = useRef(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);
  const grade = { excellent: 'Excellent', good: 'Good', needs: 'Needs improvement', poor: 'Poor', none: 'Not enough data' }[skill.grade];
  const subject = { Opening: 'opening moves', Tactics: 'positions with capture or check opportunities', Strategy: 'quiet middlegame moves', Endgame: 'endgame moves' }[category];
  const description = skill.score === null ? `Too few ${subject} to assess this part of the game.` : {
    excellent: `Very strong play in ${subject}.`, good: `Generally solid play in ${subject}.`,
    needs: `Some important improvements were available in ${subject}.`, poor: `Significant improvements were available in ${subject}.`,
  }[skill.grade];
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!anchor.current || !popup.current) return;
      const a = anchor.current.getBoundingClientRect();
      const b = popup.current.getBoundingClientRect();
      const above = a.top - b.height - 8;
      setPosition({ left: Math.max(8, Math.min(window.innerWidth - b.width - 8, a.left + a.width / 2 - b.width / 2)), top: Math.max(8, Math.min(window.innerHeight - b.height - 8, above >= 8 ? above : a.bottom + 8)) });
    };
    const outside = e => { if (!anchor.current?.contains(e.target) && !popup.current?.contains(e.target)) setOpen(false); };
    const escape = e => { if (e.key === 'Escape') setOpen(false); };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open, skill, category]);
  return <>
    <button ref={anchor} type="button" className={`gr-review-skill-icon gr-review-skill-${skill.grade} gr-review-skill-${side}`} aria-label={`${side} ${category}: ${grade}. ${description}`} aria-expanded={open}
      onPointerEnter={e => { if (e.pointerType === 'mouse') setOpen(true); }} onPointerLeave={e => { if (e.pointerType === 'mouse') setOpen(false); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen(true)}>
      {{ excellent: '★', good: '✓', needs: '!', poor: '×', none: '·' }[skill.grade]}
    </button>
    {open && createPortal(<div ref={popup} className="gr-review-skill-popup" role="tooltip" style={{ left: position?.left ?? 8, top: position?.top ?? 8, visibility: position ? 'visible' : 'hidden' }}>
      <strong>{category}: {grade}</strong><div>{description}</div>
      <small>{skill.score === null ? `${skill.count} moves assessed` : `${skill.score}/100 · ${skill.count} moves assessed`}{category === 'Strategy' ? ' · Estimated from quiet moves' : ''}</small>
    </div>, document.body)}
  </>;
}

function BoardOverlay({ move, orientation, classification, boardSize, hideTeaching = false }) {
  const bestMarkerId = useMemo(() => `grArrowHeadBest-${Math.random().toString(36).slice(2, 9)}`, []);

  const teaching = useMemo(() => getReviewTeaching(move), [move]);
  if (!move || !boardSize) return null;

  const playedArrow = getMoveArrow(move);
  const bestArrow = getUciArrow(move.bestMove);
  const playedTo = playedArrow ? getSquareCenter(playedArrow.to, orientation, boardSize) : null;
  const bestFrom = bestArrow ? getSquareCenter(bestArrow.from, orientation, boardSize) : null;
  const bestTo = bestArrow ? getSquareCenter(bestArrow.to, orientation, boardSize) : null;
  const playedUci = playedArrow && playedArrow.uci ? String(playedArrow.uci).toLowerCase() : '';
  const bestUci = bestArrow && bestArrow.uci ? String(bestArrow.uci).toLowerCase() : '';
  const showBestArrow = Boolean(bestFrom && bestTo && bestUci && bestUci !== playedUci && ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(move.classification));

  if (!playedTo) return null;

  const className = classification && classification.className ? classification.className : 'neutral';
  const cellSize = boardSize / 8;
  const playedBadge = offsetBoardPoint(playedTo, cellSize * 0.29, -cellSize * 0.29, boardSize);
  const bestPath = showBestArrow && isKnightArrow(bestArrow)
    ? getKnightArrowPath(bestFrom, bestTo)
    : getArrowPath(bestFrom, bestTo);
  const displayClassification = getDisplayClassification(move);
  const isTricky = displayClassification === 'tricky';
  const badgeSize = clamp(cellSize * 0.34, 22, 36);
  const badgeInset = badgeSize / 2 + 2;
  const badgeLeft = clamp(playedBadge.x, badgeInset, boardSize - badgeInset);
  const badgeTop = clamp(playedBadge.y, badgeInset, boardSize - badgeInset);
  const calloutInset = clamp(cellSize * 0.53, 32, 50);
  const calloutLeft = isTricky ? clamp(playedTo.x, calloutInset, boardSize - calloutInset) : playedTo.x;
  const badgeText = displayClassification === 'tricky' ? '!?' : move.classification === 'miss' ? '×' : move.classification === 'good' ? '✓' : move.classification === 'book'
    ? '📘'
    : move.classification === 'brilliant'
      ? '!!'
      : move.classification === 'critical'
        ? '!'
        : move.classification === 'best'
      ? '★'
      : move.classification === 'excellent'
        ? '!'
        : move.classification === 'inaccuracy'
          ? '?!'
          : move.classification === 'mistake'
            ? '?'
            : move.classification === 'blunder'
              ? '??'
              : '•';

  return (
    <div className="gr-board-overlay" aria-hidden="true">
      {showBestArrow ? (
        <svg viewBox={`0 0 ${boardSize} ${boardSize}`} className={`gr-board-arrow gr-board-arrow-review gr-board-arrow-${className}`}>
          <defs>
            <marker id={bestMarkerId} markerWidth={cellSize * 0.32} markerHeight={cellSize * 0.32} viewBox="0 0 15 15" refX="11" refY="7.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L15,7.5 L0,15 z" className="gr-board-arrow-review-best-head" />
            </marker>
          </defs>
          <path
            d={bestPath}
            className="gr-board-arrow-review-best-path"
            style={{ strokeWidth: cellSize * 0.115 }}
            markerEnd={`url(#${bestMarkerId})`}
          />
        </svg>
      ) : null}
      {!hideTeaching && teaching?.arrows?.length ? (
        <svg viewBox={`0 0 ${boardSize} ${boardSize}`} className="gr-board-arrow gr-teaching-arrows">
          {teaching.arrows.map((arrow, index) => {
            const from = getSquareCenter(arrow.from, orientation, boardSize);
            const to = getSquareCenter(arrow.to, orientation, boardSize);
            const color = arrow.tone === 'danger' ? '#ed5555' : '#f29c45';
            const id = `${bestMarkerId}-teaching-${index}`;
            return <g key={id}>
              <defs><marker id={id} markerWidth={cellSize * 0.34} markerHeight={cellSize * 0.34} viewBox="0 0 15 15" refX="12" refY="7.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L15 7.5 L0 15 Z" style={{ fill: color }} /></marker></defs>
              <rect x={to.x-cellSize/2+2} y={to.y-cellSize/2+2} width={cellSize-4} height={cellSize-4} rx={3} fill={color} fillOpacity={0.18} stroke={color} strokeWidth={2} strokeOpacity={0.65}/>
              <path d={isKnightArrow(arrow) ? getKnightArrowPath(from, to) : getArrowPath(from, to)} style={{ fill: 'none', stroke: color, strokeWidth: cellSize * 0.11, strokeLinecap: 'round', strokeLinejoin: 'round' }} markerEnd={`url(#${id})`} opacity={0.82}/>
            </g>;
          })}
        </svg>
      ) : null}
      {classification ? (
        <div key={`${move.ply}-${displayClassification}`} className={`gr-board-corner-badge gr-board-corner-badge-${className}`} style={{ left: badgeLeft, top: badgeTop, width: badgeSize, minWidth: badgeSize, height: badgeSize, padding: 0, fontSize: badgeSize * 0.43 }}>
          {badgeText}
        </div>
      ) : null}
      {['brilliant', 'critical', 'tricky'].includes(displayClassification) ? (
        <div key={`callout-${move.ply}-${displayClassification}`} className={`gr-board-move-callout gr-board-move-callout-${className}`} style={{ left: calloutLeft, top: Math.max(cellSize * 0.48, playedTo.y - cellSize * 0.72) }}>
          {displayClassification === 'tricky' ? 'Tricky!' : move.classification === 'brilliant' ? 'Brilliant!' : 'Great Move!'}
        </div>
      ) : null}
    </div>
  );
}


function TrainingLastMoveArrow({ move, orientation, boardSize, mistake = false }) {
  const markerId = useMemo(() => `grTrainingMove-${Math.random().toString(36).slice(2, 9)}`, []);
  if (!move?.from || !move?.to || !boardSize) return null;
  const from = getSquareCenter(move.from, orientation, boardSize);
  const to = getSquareCenter(move.to, orientation, boardSize);
  if (!from || !to) return null;
  const path = isKnightArrow(move) ? getKnightArrowPath(from, to) : getArrowPath(from, to);
  const tone = mistake ? 'blunder' : 'inaccuracy';

  return <div className="gr-board-overlay" aria-hidden="true">
    <svg viewBox={`0 0 ${boardSize} ${boardSize}`} className={`gr-board-arrow gr-board-arrow-review gr-board-arrow-${tone}`} data-last-move={move.from + move.to}>
      <defs>
        <marker id={markerId} markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M0,0 L10,5 L0,10 z" className="gr-board-arrow-review-played-head" />
        </marker>
      </defs>
      <path d={path} className="gr-board-arrow-review-played-path" markerEnd={`url(#${markerId})`} />
    </svg>
  </div>;
}

function ThreatMoveOverlay({ move, orientation, boardSize, showSquare = true }) {
  if (!move || !move.to || !boardSize) return null;

  const cellSize = boardSize / 8;
  const destination = getSquareCenter(move.to, orientation, boardSize);
  if (!destination) return null;

  const badge = offsetBoardPoint(destination, cellSize * 0.29, -cellSize * 0.29, boardSize);
  const badgeText = move.classification === 'blunder' ? '??' : '?';
  const severityClass = move.classification === 'blunder' ? 'blunder' : 'mistake';
  const squareTopLeft = {
    left: destination.x - cellSize / 2,
    top: destination.y - cellSize / 2,
  };

  return (
    <div className="gr-board-overlay" aria-hidden="true">
      {showSquare ? (
        <div
          className={`gr-threat-last-move-square gr-threat-last-move-square-${severityClass}`}
          style={{
            width: cellSize,
            height: cellSize,
            left: squareTopLeft.left,
            top: squareTopLeft.top,
          }}
        />
      ) : null}
      <div className={`gr-board-corner-badge gr-board-corner-badge-${severityClass} gr-threat-last-move-badge`} style={{ left: badge.left, top: badge.top }}>
        {badgeText}
      </div>
    </div>
  );
}

function PlayerAvatar({ name, avatarUrl, className }) {
  return avatarUrl ? (
    <img src={avatarUrl} alt={name} className={className || 'gr-avatar'} />
  ) : (
    <div className={className || 'gr-avatar'}>{getPlayerInitials(name)}</div>
  );
}

// Replay recorded clocks only; never run a live timer during review.
function getReviewClock(gameData, side, ply) {
  const control = /^(\d+)(?:\+(\d+))?$/.exec(gameData?.headers?.TimeControl || '');
  let remaining = control && Number(control[1]) > 0 ? Number(control[1]) : null;
  const increment = control ? Number(control[2] || 0) : 0;
  const moves = gameData?.moves || [];
  for (let index = 0; index < Math.min(ply, moves.length); index += 1) {
    const move = moves[index];
    if (move.color !== side[0]) continue;
    if (Number.isFinite(move.reviewClockSeconds)) remaining = move.reviewClockSeconds;
    else if (remaining !== null && Number.isFinite(move.fairPlaySeconds) && move.fairPlaySeconds >= 0 && move.fairPlaySeconds <= remaining + 0.2) {
      remaining = Math.max(0, remaining - move.fairPlaySeconds) + increment;
    } else remaining = null;
  }
  if (remaining === null || !Number.isFinite(remaining)) return '--:--';
  const seconds = Math.ceil(remaining);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function ReviewBoardPlayer({ player, avatarUrl, clock, placement, side }) {
  return (
    <div className={`gr-board-player gr-board-player-${placement}`}>
      <PlayerAvatar name={player.name} avatarUrl={avatarUrl} className="gr-board-player-avatar" />
      <span className="gr-board-player-name" title={player.name}>{player.name}</span>
      {Number(player.rating) > 0 && <span className="gr-board-player-elo">({player.rating})</span>}
      <span className="gr-board-player-clock" aria-label={`${side} remaining time: ${clock === '--:--' ? 'unavailable' : clock}`} title={clock === '--:--' ? 'Clock data unavailable' : 'Remaining time at this move'}>{clock}</span>
    </div>
  );
}

// Overview commentary uses completed engine evaluations, never generated advice.
// The result popup uses the same classification and verification pipeline as
// Game Review. Keep at most one completed result in memory for the handoff.
let finishedPreview = null;
export async function analyzeFinishedGame(review, signal) {
  if (signal.aborted) return null;
  const parsed = parsePgn(review.pgn, review.color);
  if (!parsed.ok || !['1-0', '0-1', '1/2-1/2'].includes(parsed.result) ||
      parsed.moves.length !== review.ply || !['white', 'black'].includes(review.color)) return null;
  parsed.searchedPlayerSide = review.color;
  const depth = DEFAULT_DEPTH, multiPv = DEFAULT_MULTI_PV;
  const handles = [];
  const dispose = () => handles.forEach(disposeReviewWorkerHandle);
  const isCurrent = () => !signal.aborted;
  signal.addEventListener('abort', dispose, { once: true });
  try {
    let first;
    try { first = await createReviewWorkerHandle(WASM_ENGINE_PATH, multiPv, signal); }
    catch (error) {
      if (!isCurrent()) return null;
      first = await createReviewWorkerHandle(LEGACY_ENGINE_PATH, multiPv, signal);
    }
    handles.push(first);
    if (!isCurrent()) return null;
    // Use the same hardware-based limit as normal review.
    await Promise.all(Array.from({ length: getReviewWorkerCount() - 1 }, async () => {
      try {
        const handle = await createReviewWorkerHandle(first.enginePath, multiPv, signal);
        if (isCurrent()) handles.push(handle);
        else disposeReviewWorkerHandle(handle);
      } catch (_) {}
    }));
    if (!isCurrent()) return null;
    const positions = new Array(parsed.positions.length);
    const evaluations = new Map();
    const makeEvaluator = handle => async (fen, options) => {
      if (!isCurrent()) throw new Error('Game analysis cancelled.');
      const key = getEvaluationCacheKey(fen, options.depth, options.multiPv, options.searchMoves);
      if (evaluations.has(key)) return evaluations.get(key);
      const mate = getWhoIsCheckmated(fen);
      const result = mate ? { lines: [{ pv: [], depth: 0, multiPv: 1, mate: mate === 'w' ? -1 : 1 }] } :
        getIsStalemate(fen) ? { lines: [{ pv: [], depth: 0, multiPv: 1, cp: 0 }] } :
        await evaluateOnReviewHandle(handle, fen, { ...options, isCurrent });
      if (!isCurrent() || !result?.lines?.length) throw new Error('Game analysis incomplete.');
      evaluations.set(key, result);
      return result;
    };
    const evaluators = handles.map(makeEvaluator);
    let cursor = 0;
    await Promise.all(evaluators.map(async evaluate => {
      while (isCurrent() && cursor < parsed.positions.length) {
        const i = cursor++;
        positions[i] = await evaluate(parsed.positions[i].fen, { depth, multiPv });
      }
    }));
    if (!isCurrent()) return null;
    const moves = await classifyEvaluatedGame(parsed.moves, positions, {
      depth, multiPv, isCurrent, evaluateFen: evaluators[0], verificationEvaluators: evaluators,
      trickyGame: parsed,
    });
    if (!moves || !isCurrent()) return null;
    const analysis = { positions, depth, multiPv, accuracy: computeAccuracy(positions), acpl: computeAcpl(positions, moves) };
    const game = { ...parsed, moves };
    finishedPreview = { pgn: review.pgn, color: review.color, uid: review.uid, moves, analysis, enginePath: first.enginePath };
    return { counts: getMoveClassificationCounts(moves)[review.color], summary: getOverviewSummary(game, analysis) };
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}
function takeFinishedPreview(pgn, color, uid) {
  const preview = finishedPreview;
  finishedPreview = null;
  return preview?.pgn === pgn && preview.color === color && preview.uid === uid ? preview : null;
}

function OverviewEvaluationGraph({ positions, moves, selectedPly, onNavigate }) {
  if (!positions?.length || positions.some(p => !p?.lines?.length)) return null;
  const points = positions.map((p,i) => [i * 320 / Math.max(1, positions.length-1), 76 * (1-getPositionWinPercentage(p)/100)]);
  const path = points.map(p => p.join(',')).join(' ');
  const selected = Number.isInteger(selectedPly) ? points[clamp(selectedPly, 0, points.length - 1)] : null;
  return <div className={`gr-overview-graph${onNavigate ? ' gr-review-timeline' : ''}`}>
    <svg viewBox="0 0 320 76" preserveAspectRatio="none" role="img" aria-label="Evaluation throughout the game, White advantage above the midpoint and Black below">
      <polygon points={`0,76 ${path} 320,76`} fill="#d5d9de" />
      <line x1="0" x2="320" y1="38" y2="38" stroke="#858b94" />
      <polyline points={path} fill="none" stroke="#fff" strokeWidth="1.3" />
      {moves.map((m,i) => ['blunder','mistake','miss','brilliant','critical','tricky'].includes(getDisplayClassification(m)) && points[i+1] ? <circle key={i} cx={points[i+1][0]} cy={points[i+1][1]} r="2.5" fill={reviewColors[getDisplayClassification(m)] || '#e5b64e'} /> : null)}
      {selected && <g className="gr-review-timeline-marker" aria-hidden="true"><line x1={selected[0]} x2={selected[0]} y1="0" y2="76" stroke="#f4c542" strokeWidth="2" /><circle cx={selected[0]} cy={clamp(selected[1], 4, 72)} r="4" fill="#f4c542" stroke="#211f24" strokeWidth="1" /></g>}
    </svg>
    {onNavigate && <input type="range" min="0" max={positions.length - 1} step="1" value={clamp(selectedPly || 0, 0, positions.length - 1)}
      aria-label="Navigate game evaluation timeline" aria-valuetext={selectedPly ? `Move ${selectedPly} of ${positions.length - 1}` : 'Starting position'}
      onChange={event => onNavigate(Number(event.target.value))} />}
  </div>;
}

function OverviewAvatar({ name, avatarUrl, searched, won }) {
  return (
    <div className="gr-score-avatar-frame" title={searched ? 'Searched account' : undefined}>
      <PlayerAvatar name={name} avatarUrl={avatarUrl} className={`gr-score-avatar${searched ? ' is-searched' : ''}`} />
      {won && <span className="gr-score-winner" role="img" aria-label={`${name} won`} title={`${name} won`}>
        <FontAwesomeIcon icon={faTrophy} aria-hidden="true" />
      </span>}
    </div>
  );
}

const historyTimeTypes = {
  ultrabullet: { icon: faRocket, label: 'UltraBullet', tone: 'bullet' },
  bullet: { icon: faRocket, label: 'Bullet', tone: 'bullet' },
  blitz: { icon: faBolt, label: 'Blitz', tone: 'blitz' },
  rapid: { icon: faClock, label: 'Rapid', tone: 'rapid' },
  classical: { icon: faHourglassHalf, label: 'Classical', tone: 'classical' },
  daily: { icon: faCalendarAlt, label: 'Daily', tone: 'daily' },
  correspondence: { icon: faCalendarAlt, label: 'Correspondence', tone: 'daily' },
};

function formatHistoryAccuracy(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value.toFixed(1) : '—';
}

function useRemoteReviewAccuracy(gameData, gameAnalysis) {
  const [reviewedAccuracy, setRemoteReviewAccuracy] = useState({});
  useEffect(() => {
    const imported = gameData?.fairPlayImport;
    if (!imported?.sourceType || !imported.id || !gameAnalysis?.accuracy) return;
    const key = imported.sourceType + ':' + imported.id;
    // Keep scores tied to the exact imported game for the current workspace session.
    setRemoteReviewAccuracy(previous => previous[key] === gameAnalysis.accuracy
      ? previous : { ...previous, [key]: gameAnalysis.accuracy });
  }, [gameData, gameAnalysis]);
  return reviewedAccuracy;
}

function RemoteGameList({ games, selectedId, onSelect, loading, openingId, error, emptyMessage, focusUsername, reviewedAccuracy }) {
  if (loading) {
    return (
      <div className="gr-remote-state" role="status" aria-live="polite">
        <FontAwesomeIcon icon={faSpinner} spin />
        <span>Loading recent games…</span>
      </div>
    );
  }

  if (error && !games.length) {
    return <div className="gr-error">{error}</div>;
  }

  if (!games.length) {
    return emptyMessage ? <div className="gr-empty">{emptyMessage}</div> : null;
  }

  return (
    <div className="gr-remote-list">
      {error && <div className="gr-error" role="status">{error} Showing available games.</div>}
      <div className="gr-history-heading" aria-hidden="true">
        <span>Time</span><span>Players</span><span>Result</span><span>Acc.</span><span>Moves</span><span>Date</span>
      </div>
      {games.map((game, index) => {
        const isActive = selectedId === game.id;
        const perspective = getPerspectiveResult(game.result, game, focusUsername);
        const timeType = historyTimeTypes[String(game.speedClass || '').toLowerCase()] || { icon: faClock, label: 'Game', tone: 'other' };
        const localAccuracy = reviewedAccuracy[game.sourceType + ':' + game.id];
        const result = game.result === '1/2-1/2' ? '½–½' : game.result === '1-0' ? '1–0' : game.result === '0-1' ? '0–1' : '—';
        // Internal counts remain in half moves for Fair Play and training filters.
        const moveCount = Number.isFinite(game.movesNb) && game.movesNb > 0 ? Math.ceil(game.movesNb / 2) : '—';
        const descriptionId = 'gr-history-description-' + index;
        const accuracyFor = side => formatHistoryAccuracy(localAccuracy?.[side] ?? game.accuracy?.[side]);

        return (
          <button
            key={game.id}
            type="button"
            className={isActive ? 'gr-remote-item is-active' : 'gr-remote-item'}
            onClick={() => onSelect(game)}
            disabled={Boolean(openingId)}
            aria-busy={openingId === game.id}
            aria-pressed={isActive}
            aria-label={`Review ${game.white.name} versus ${game.black.name}`}
            aria-describedby={descriptionId}
          >
            <span className="gr-history-time" title={`${timeType.label} · ${game.timeControl}`}>
              <span className={`gr-history-time-icon gr-history-time-${timeType.tone}`} aria-hidden="true">
                <FontAwesomeIcon icon={openingId === game.id ? faSpinner : timeType.icon} spin={openingId === game.id} />
              </span>
              <span>{game.timeControl}</span>
            </span>
            <span className="gr-history-players">
              {['white', 'black'].map(side => {
                const player = game[side];
                const searched = player.name.trim().toLowerCase() === String(focusUsername || '').trim().toLowerCase();
                return <span key={side} className={`gr-history-player${searched ? ' is-searched' : ''}`} title={`${side === 'white' ? 'White' : 'Black'}: ${player.name}${player.rating > 0 ? ' (' + player.rating + ')' : ''}`}>
                  <span className={`gr-history-piece gr-history-piece-${side}`} aria-hidden="true" />
                  <span className="gr-remote-player">{player.name}</span>
                  {player.rating > 0 && <span className="gr-history-rating">{player.rating}</span>}
                </span>;
              })}
            </span>
            <span className="gr-history-result">
              <span className="gr-history-score">{result}</span>
              {perspective.className !== 'neutral' && <span className={`gr-remote-result gr-remote-result-${perspective.className}`} title={perspective.className === 'win' ? 'Win' : perspective.className === 'loss' ? 'Loss' : 'Draw'}>{perspective.label}</span>}
            </span>
            <span className="gr-history-accuracy" title={localAccuracy ? 'ChessDrills review accuracy' : 'Source accuracy, when available'}>
              <span>{accuracyFor('white')}</span>
              <span>{accuracyFor('black')}</span>
            </span>
            <span className="gr-history-moves">{moveCount}</span>
            <span className="gr-history-date" title={game.date}>{game.date || '—'}</span>
            <span className="gr-history-sr-only" id={descriptionId}>
              {timeType.label}, {game.timeControl}. White {game.white.name} {game.white.rating > 0 ? game.white.rating : 'unrated or rating unavailable'}, accuracy {accuracyFor('white')}. Black {game.black.name} {game.black.rating > 0 ? game.black.rating : 'unrated or rating unavailable'}, accuracy {accuracyFor('black')}. Result {result}, {perspective.className === 'neutral' ? '' : perspective.className + ', '}{moveCount} moves, {game.date || 'date unavailable'}.
            </span>
          </button>
        );
      })}
    </div>
  );
}

// Keep board-derived hooks separate from the workspace render branches so legacy
// React Hooks lint versions can verify their unconditional call order.
function useReviewBoardState({
  gameData, currentPly, reviewSettings, playLastMove, playDraggedSquare, playSelectedSquare, playLegalTargets, puzzleSelectedSquare, puzzleLegalTargets,
}) {
  const currentPosition = gameData && gameData.positions ? gameData.positions[currentPly] : null;
  const currentMove = gameData && gameData.moves && currentPly > 0 ? gameData.moves[currentPly - 1] : null;
  const currentClassification = currentMove && currentMove.classification ? CLASSIFICATION_META[getDisplayClassification(currentMove)] : null;
  const playerSummary = useMemo(() => {
    const headers = gameData && gameData.headers ? gameData.headers : null;
    const white = getHeaderPlayer(headers, 'white');
    const black = getHeaderPlayer(headers, 'black');
    return {
      white: { ...white, rating: Number(white.rating) > 0 ? white.rating : gameData?.importedRatings?.white || '' },
      black: { ...black, rating: Number(black.rating) > 0 ? black.rating : gameData?.importedRatings?.black || '' },
    };
  }, [gameData]);
  const classificationCounts = useMemo(() => getMoveClassificationCounts(gameData && gameData.moves), [gameData]);
  const currentInsight = useMemo(() => getMoveInsight(currentMove, currentClassification, gameData && gameData.match), [currentMove, currentClassification, gameData]);
  const boardSquareStyles = useMemo(() => {
    if (!currentMove) return {};
    const color = reviewColors[getDisplayClassification(currentMove)] || '#d4b35e';
    const styles = {
      [currentMove.from]: { backgroundColor: `${color}55` },
      [currentMove.to]: { backgroundColor: `${color}88` },
    };

    if (currentMove.bestMove && currentMove.bestMove !== currentMove.uci && ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(currentMove.classification)) {
      const bestFrom = currentMove.bestMove.slice(0, 2);
      const bestTo = currentMove.bestMove.slice(2, 4);
      if (!styles[bestFrom]) styles[bestFrom] = {
        ...(styles[bestFrom] || {}),
        backgroundColor: 'rgba(108, 223, 154, 0.18)',
      };
      if (!styles[bestTo]) styles[bestTo] = {
        ...(styles[bestTo] || {}),
        backgroundColor: 'rgba(108, 223, 154, 0.28)',
      };
    }

    return styles;
  }, [currentMove]);
  const boardThemeStyles = useMemo(() => {
    const key = reviewSettings && reviewSettings.boardTheme ? reviewSettings.boardTheme : DEFAULT_THEME;
    return BOARD_THEMES[key] || BOARD_THEMES[DEFAULT_THEME] || {};
  }, [reviewSettings]);
  const pieceThemeUrl = useMemo(() => getPieceThemeUrl(reviewSettings && reviewSettings.pieceTheme), [reviewSettings]);
  const playSquareStyles = useMemo(() => {
    const styles = {};

    if (playLastMove) {
      styles[playLastMove.from] = { backgroundColor: 'rgba(255, 208, 96, 0.24)' };
      styles[playLastMove.to] = { backgroundColor: 'rgba(137, 97, 255, 0.2)' };
    }

    if (playDraggedSquare) {
      styles[playDraggedSquare] = {
        ...(styles[playDraggedSquare] || {}),
        opacity: 0.22,
      };
    }

    if (playSelectedSquare) {
      styles[playSelectedSquare] = {
        ...(styles[playSelectedSquare] || {}),
        boxShadow: 'inset 0 0 0 3px rgba(137, 97, 255, 0.82)',
        backgroundColor: 'rgba(137, 97, 255, 0.22)',
      };
    }

    playLegalTargets.forEach((square) => {
      styles[square] = {
        ...(styles[square] || {}),
        boxShadow: 'inset 0 0 0 3px rgba(255, 208, 96, 0.70)',
        backgroundColor: 'rgba(255, 208, 96, 0.18)',
      };
    });

    return styles;
  }, [playDraggedSquare, playLastMove, playLegalTargets, playSelectedSquare]);
  const puzzleSquareStyles = useMemo(() => {
    const styles = {};

    if (puzzleSelectedSquare) {
      styles[puzzleSelectedSquare] = {
        boxShadow: 'inset 0 0 0 3px rgba(137, 97, 255, 0.82)',
        backgroundColor: 'rgba(137, 97, 255, 0.22)',
      };
    }

    puzzleLegalTargets.forEach((square) => {
      styles[square] = {
        ...(styles[square] || {}),
        boxShadow: 'inset 0 0 0 3px rgba(255, 208, 96, 0.70)',
        backgroundColor: 'rgba(255, 208, 96, 0.18)',
      };
    });

    return styles;
  }, [puzzleLegalTargets, puzzleSelectedSquare]);
  return { currentPosition, currentMove, currentClassification, playerSummary, classificationCounts, currentInsight, boardSquareStyles, boardThemeStyles, pieceThemeUrl, playSquareStyles, puzzleSquareStyles };
}

function FairPlayIndicator({ result, player, overall = false }) {
  const hasScore = Number.isFinite(result?.score);
  const profileLabel = {
    'Too little data': 'Few games',
    'Review check pending': 'Checking…',
    'No strong signal found': 'Clean',
    'Worth reviewing': result?.score < 35 ? 'Sus' : 'Watch',
  };
  const label = (overall ? profileLabel[result?.label] : null) || result?.label || 'Checking…';
  const detail = overall ? `${result?.label || 'Checking…'}. Estimate from recent rated games reviewed on this device.`
    : result?.label === 'Few moves' ? 'Too few usable moves for a result.'
      : result?.label === 'Unavailable' ? 'Stockfish could not complete the analysis.'
        : result?.basis === 'stockfish' ? 'Stockfish screening estimate.'
          : result?.basis === 'combined' ? 'Stockfish and Maia screening estimate.'
            : 'Analyzing Fair Play.';
  const clockDetail = result?.clockEvidence ? ' Move timing contributed to the estimate.' : '';
  return (
    <div className="gr-fair-indicator" role="status" aria-label={`${overall ? 'Overall Fair Play' : 'Fair Play'} for ${player}`} title={`${detail}${clockDetail}`}>
      <div className="gr-fair-indicator-text">
        {hasScore || !overall ? <span>{hasScore ? `${result.score}/100` : 'Fair Play'}</span> : null}
        {overall && hasScore && <span aria-hidden="true">·</span>}
        <strong data-status={hasScore ? label : undefined}>{label}</strong>
      </div>
      <div className={`gr-fair-indicator-line${hasScore ? ' is-scored' : ''}`} aria-hidden="true">
        {hasScore && <span style={{ left: `${result.score}%` }} />}
      </div>
    </div>
  );
}

function getFairPlayGameLink(game, ply) {
  const url = typeof game.url === 'string' ? game.url : '';
  if (game.sourceType === 'chesscom' && /^https:\/\/(?:www\.)?chess\.com\/game\/live\/\d+$/.test(url)) return url;
  if (game.sourceType === 'lichess' && /^[a-z\d]{8}$/i.test(game.id || '')) {
    return `https://lichess.org/${game.id}${Number.isInteger(ply) && ply > 0 ? `#${ply}` : ''}`;
  }
  return null;
}

function RemoteFairPlaySummary({ games, username, source, onSelectGame, scanningRef }) {
  const batchRef = useRef(null);
  const [progress, setProgress] = useState(null);
  const [feedback, setFeedback] = useState('');
  const profileKey = `${source}:${username.trim().toLowerCase()}`;
  const [archiveGames, setArchiveGames] = useState(() => readFairPlayProfileGames(profileKey));
  const [accountStatus, setAccountStatus] = useState(null);
  useEffect(() => {
    const player = username.trim().toLowerCase();
    if (source !== 'chesscom' || player.length < 2) return undefined;

    const controller = new AbortController();
    // Keep recent games usable if the profile endpoint is unavailable.
    const timer = window.setTimeout(() => {
      controller.abort();
      setAccountStatus('unknown');
    }, 5000);
    fetch(`https://api.chess.com/pub/player/${encodeURIComponent(player)}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((profile) => {
        if (!controller.signal.aborted) setAccountStatus(profile?.status || 'unknown');
      })
      .catch(() => {
        if (!controller.signal.aborted) setAccountStatus('unknown');
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [source, username]);
  useEffect(() => () => {
    const batch = batchRef.current;
    batchRef.current = null;
    if (batch) batch.controller.abort();
    scanningRef.current = false;
  }, [scanningRef]);

  const closed = accountStatus === 'closed:fair_play_violations';
  const checkingStatus = source === 'chesscom' && accountStatus === null;
  const profileGames = archiveGames
    ? [...games, ...archiveGames].sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0))
    : games;
  const result = getFairPlayHistory(null, profileGames, username);
  const screening = getFairPlayProfileScreening(null, profileGames, username);
  const partialScore = screening.label === 'Too little data' && screening.hasComparableGames && Number.isFinite(result?.score);
  const pending = getFairPlayReviewQueue(null, profileGames, username).length;
  const highlights = progress ? [] : getFairPlayReviewHighlights(null, profileGames, username);
  const start = async () => {
    if (batchRef.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const batch = { controller, completed: 0, saved: 0 };
    batchRef.current = batch;
    scanningRef.current = true;
    setFeedback('');
    setProgress({ phase: 'loading' });
    let limitedHistory = false;
    try {
      let recent = games;
      try {
        if (source === 'lichess') {
          recent = await getLichessUserRecentGames(username, signal, true);
        } else {
          const archive = await getChessComFairPlayGames(username, signal);
          recent = archive.games;
          limitedHistory = archive.partial;
        }
      } catch (_) {
        if (signal.aborted) return;
        // Game import is still usable when the older archive cannot be loaded.
        limitedHistory = true;
      }
      if (signal.aborted) return;
      // The import list may contain fresher games than the archive endpoint.
      // Retain known history even if a refresh returns fewer games or fails.
      recent = [...recent, ...games].sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0));
      const fetchedIds = new Set(recent.map(game => `${game.sourceType}:${game.id}`));
      const scanGames = [...recent, ...(archiveGames || [])].sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0));
      const retained = saveFairPlayProfileGames(profileKey, scanGames, username);
      limitedHistory = limitedHistory || retained.some(game => !fetchedIds.has(`${game.sourceType}:${game.id}`));
      setArchiveGames(retained);
      const queue = getFairPlayReviewQueue(null, scanGames, username).filter(game => game.pgn);
      // Older scores can be reused. Revisit up to six leading games for move details.
      const backfill = getFairPlayReviewHighlights(null, scanGames, username, 6)
        .filter(({ hasMoveDetails, game }) => !hasMoveDetails && game.pgn)
        .slice(0, FAIR_PLAY_PROFILE_GAME_LIMIT - queue.length);
      queue.unshift(...backfill.map(({ game }) => game));
      if (!queue.length && !getFairPlayProfileScreening(null, scanGames, username).candidatesToCheck.length) {
        const cached = getFairPlayHistory(null, scanGames, username);
        setFeedback(limitedHistory ? 'Could not load older games. Try again.'
          : cached?.games >= 5 ? 'The current scan is up to date.' : 'Need 5 eligible rated games.');
        return;
      }
      const total = queue.length;
      const player = username.trim().toLowerCase();
      let next = 0;
      const updateProgress = () => setProgress({ phase: 'scanning', completed: batch.completed, saved: batch.saved, total });
      updateProgress();
      const scan = async () => {
        const analyzer = createFairPlayBatchAnalyzer();
        try {
          while (!signal.aborted && next < total) {
            const game = queue[next++];
            const parsed = parsePgn(game.pgn);
            if (parsed.ok) {
              const players = Object.fromEntries(['white', 'black'].map((side) => {
                const header = getHeaderPlayer(parsed.headers, side);
                return [side, { rating: Number(header.rating) > 0 ? header.rating : game[side]?.rating }];
              }));
              const side = game.white?.name?.toLowerCase() === player ? 'white' : 'black';
              const report = await new Promise((resolve) => {
                const cancel = analyzer.run(parsed, players, (value) => {
                  signal.removeEventListener('abort', abort);
                  resolve(value);
                }, side);
                const abort = () => {
                  cancel();
                  resolve(null);
                };
                signal.addEventListener('abort', abort, { once: true });
              });
              if (signal.aborted) return;
              if (report && saveFairPlayEvidence(null, game, { [side]: report[side] })) batch.saved += 1;
            }
            batch.completed += 1;
            updateProgress();
          }
        } finally {
          analyzer.dispose();
        }
      };
      // Limit CPU and model memory so the game list stays responsive.
      const concurrency = navigator.hardwareConcurrency >= 4 ? 2 : 1;
      await Promise.all(Array.from({ length: Math.min(concurrency, total) }, scan));
      if (signal.aborted) return;
      const candidates = getFairPlayProfileScreening(null, scanGames, username).candidatesToCheck;
      for (const [index, { game, side, reviewMoves }] of candidates.entries()) {
        if (signal.aborted) return;
        setProgress({ phase: 'verifying', completed: index, total: candidates.length });
        const parsed = parsePgn(game.pgn);
        if (!parsed.ok) continue;
        try {
          const verification = await verifyFairPlayReviewMoves(parsed, side, reviewMoves, signal);
          if (!signal.aborted) saveFairPlayDepthCheck(null, game, side, reviewMoves, verification);
        } catch (_) {
          // A missing verification leaves the candidate pending for a future scan.
        }
      }
      if (!signal.aborted) {
        const coverage = limitedHistory ? ' Older games could not be loaded.' : '';
        setFeedback(total ? `Scored ${batch.saved} of ${total} ${total === 1 ? 'game' : 'games'}.${coverage}`
          : getFairPlayProfileScreening(null, scanGames, username).label === 'Review check pending'
            ? 'Some moves could not be rechecked.' : 'Deeper review complete.');
      }
    } catch (_) {
      if (!signal.aborted) controller.abort();
      if (batchRef.current === batch) setFeedback('The scan stopped. Saved results are available.');
    } finally {
      if (batchRef.current === batch) {
        batchRef.current = null;
        scanningRef.current = false;
        setProgress(null);
      }
    }
  };
  const stop = () => {
    const batch = batchRef.current;
    batchRef.current = null;
    if (batch) batch.controller.abort();
    scanningRef.current = false;
    setProgress(null);
    setFeedback(batch?.saved ? `Scan canceled. ${batch.saved} saved.` : 'Scan canceled.');
  };
  return (
    <section className="gr-fair-profile" aria-label="Reviewed player Fair Play">
      <div className="gr-fair-profile-header">
        <strong>Overall Fair Play</strong>
        {!checkingStatus && !progress && (
          <button type="button" className="gr-button" onClick={start}>
            {!closed && (pending || result) ? 'Update score' : 'Scan games'}
          </button>
        )}
      </div>
      {closed && <span className="gr-fair-closure" role="status">Chess.com closed this account for Fair Play.</span>}
      {checkingStatus ? <span role="status">Checking Chess.com account status…</span> : progress ? (
        <div className="gr-fair-progress">
          <div className="gr-fair-progress-detail">
            <span role="status">{progress.phase === 'loading'
              ? 'Loading game history…'
              : progress.phase === 'verifying' ? `Checking game ${progress.completed + 1} of ${progress.total} at greater depth…`
                : `Scanning ${progress.completed} of ${progress.total} · ${progress.saved} scored`}</span>
            <progress aria-label="Fair Play scan progress" max={progress.total || 1} value={progress.completed} />
          </div>
          <button type="button" className="gr-button" onClick={stop}>Cancel</button>
        </div>
      ) : (
        <>
          {!closed && (
            <FairPlayIndicator result={{
              score: screening.label === 'Too little data' && !partialScore ? undefined : result?.score,
              label: partialScore ? 'Partial score' : screening.label,
            }} player={username} overall />
          )}
          {(screening.total > 0 || highlights.length > 0) && (
            <details className="gr-fair-highlights">
              <summary>
                <span>{screening.reviewed}/{screening.total} scored</span>
                <span className="gr-fair-signals-label">Review signals</span>
              </summary>
              {screening.total > 0 && (
                <div className="gr-fair-coverage" title="Comparable games share a speed category and rating band.">
                  {screening.comparable} comparable {screening.comparable === 1 ? 'game' : 'games'}
                  {screening.confirmed > 0 ? ` · ${screening.confirmed} opponents with rechecked moves` : ''}
                  {!closed && screening.label === 'Too little data' ? ' · Need 25 comparable games and 80% coverage' : ''}
                </div>
              )}
              {highlights.length > 0 && <ul>
                {highlights.map(({ game, opponent, score, moves, clockEvidence, depthCheck }) => {
                  const focus = depthCheck?.plies?.[0] || moves[0]?.ply;
                  const link = getFairPlayGameLink(game, focus);
                  const title = [opponent ? `vs ${opponent}` : 'Reviewed game', game.date].filter(Boolean).join(' · ');
                  return (
                    <li key={`${game.sourceType}:${game.id}`}>
                      <div>
                        {game.pgn ? (
                          <button type="button" className="gr-fair-game-link" onClick={() => onSelectGame(game, focus)}>{title}</button>
                        ) : link ? (
                          <a className="gr-fair-game-link" href={link} target="_blank" rel="noopener noreferrer">{title}</a>
                        ) : <span>{title}</span>}
                        <span>{score}/100</span>
                      </div>
                      {moves.length > 0 && (
                        <small title="Strong moves with low estimated move probability from Maia.">
                          Rare strong moves {moves.map(({ ply, san, chance }) =>
                            `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '…'}${san} (Maia ${chance < 1 ? '<1' : chance}%)`
                          ).join(' · ')}
                        </small>
                      )}
                      {depthCheck && <small>{depthCheck.plies.length} of {moves.length} still strong at depth {depthCheck.depth}</small>}
                      {clockEvidence && <small>Clock timing contributed</small>}
                    </li>
                  );
                })}
              </ul>}
            </details>
          )}
          {feedback && <span role="status">{feedback}</span>}
        </>
      )}
    </section>
  );
}

function ComputerMoveList({ moves, startFen, viewedPly, thinking, onNavigate }) {
  const list = useRef(null);
  const active = viewedPly ?? moves.length;
  const fenFields = startFen?.split(' ') || [];
  const firstNumber = Number(fenFields[5]) || 1;
  const firstOffset = fenFields[1] === 'b' ? 1 : 0;
  useEffect(() => {
    const node = list.current;
    if (!node) return;
    if (viewedPly === null) {
      node.scrollTop = node.scrollHeight;
    } else {
      const selected = node.querySelector('[aria-current="step"]');
      if (selected) {
        const bounds = node.getBoundingClientRect();
        const moveBounds = selected.getBoundingClientRect();
        if (moveBounds.top < bounds.top) node.scrollTop -= bounds.top - moveBounds.top;
        else if (moveBounds.bottom > bounds.bottom) node.scrollTop += moveBounds.bottom - bounds.bottom;
      }
    }
  }, [moves.length, viewedPly]);
  const moveButton = (index, number, black) => moves[index] ? (
    <button type="button" aria-current={active === index + 1 ? 'step' : undefined}
      aria-label={number + (black ? '... ' : '. ') + moves[index].san}
      disabled={thinking} onClick={() => onNavigate(index + 1)}>{moves[index].san}</button>
  ) : <span />;
  return (
    <div className="gr-play-moves" ref={list} aria-label="Game moves">
      {moves.length ? Array.from({ length: Math.ceil((moves.length + firstOffset) / 2) }, (_, row) => {
        const number = firstNumber + row;
        return <div className="gr-play-move-row" key={number}>
          <span>{number}.</span>{moveButton(row * 2 - firstOffset, number, false)}{moveButton(row * 2 + 1 - firstOffset, number, true)}
        </div>;
      }) : <p>Make the first move to begin.</p>}
    </div>
  );
}

function GameReview({ active = true }) {
  const location = useLocation();
  const weaknessGuide = new URLSearchParams(location.search).get('focus') === 'weakness';
  const guidedWeakness = weaknessGuide ? weaknessCategories.find(item => item.key === new URLSearchParams(location.search).get('category')) : null;
  const { user, userDoc, membershipActive, userDocLoading } = useAuth();
  const trainingAccounts = userDoc?.trainingAccounts;
  const ownOnlineAvatar = userDoc?.avatar?.dataUrl || user?.photoURL;
  const trainingIdentityRef = useRef(null);
  trainingIdentityRef.current = { uid: user?.uid, accounts: trainingAccounts, loading: userDocLoading };
  const [accessMessage, setAccessMessage] = useState('');
  const [trainingSave, setTrainingSave] = useState(null);
  const saveRequestsRef = useRef(new WeakSet());
  const autoSaveAttemptedRef = useRef(null);
  const weaknessReviewSavedRef = useRef(null);
  const [offerDismissed, setOfferDismissed] = useState(true);
  const offerVariant = getExperimentVariant("review_pack_offer_v1");
  const authorizeReview = useCallback(async (parsed, action = 'review') => {
    // Free analysis and current-game puzzles do not depend on Firebase.
    if (action === 'review') {
      setAccessMessage('');
      return true;
    }
    if (!user || !membershipActive) {
      setAccessMessage('Combine mistakes from 10, 20 or 30 games with Premium or the free trial. Practice this game free.');
      trackEvent('premium_offer_viewed', { source: 'pack_request' }, null, { persist: false });
      return false;
    }
    try {
      const result = await httpsCallable(functions, 'authorizeGameReview')({ action: 'pack' });
      if (!result.data || result.data.allowed !== true) throw new Error('access_denied');
      setAccessMessage('');
      return true;
    } catch (_) {
      setAccessMessage('Could not verify pack access. Check your connection or membership. Free reviews still work.');
      return false;
    }
  }, [user, membershipActive]);
  const routeModeKey = useRef(null);
  const reviewVisitActive = useRef(false);
  const reviewVisited = useRef(false);
  const [source, setSource] = useState(DEFAULT_SOURCE);
  const [pgnText, setPgnText] = useState('');
  const [pgnImportError, setPgnImportError] = useState('');
  const [gameData, setGameData] = useState(null);
  const reviewTrackedRef = useRef(false);
  const puzzleTrackedRef = useRef(false);
  const [currentPly, setCurrentPly] = useState(0);
  const [guidedPlayback, setGuidedPlayback] = useState(null);
  const guidedPlaybackRef = useRef(null);
  const reviewMoveListRef = useRef(null);
  const [explainedMove, setExplainedMove] = useState(null);
  const stopGuidedPlayback = useCallback(() => {
    if (!guidedPlaybackRef.current) return;
    guidedPlaybackRef.current = null;
    setGuidedPlayback(null);
  }, []);
  const onlineReviewStartPendingRef = useRef(false);
  // A variation never modifies the imported game or its classified moves.
  const [reviewVariation, setReviewVariation] = useState(null);
  const [variationSelectedSquare, setVariationSelectedSquare] = useState(null);
  const [variationEval, setVariationEval] = useState(null);
  const [variationFeedback, setVariationFeedback] = useState(null);
  const [orientation, setOrientation] = useState('white');
  const [engineState, setEngineState] = useState('idle');
  const [engineError, setEngineError] = useState('');
  const [depth, setDepth] = useState(DEFAULT_DEPTH);
  const [multiPv, setMultiPv] = useState(DEFAULT_MULTI_PV);
  const [positionEval, setPositionEval] = useState(null);
  const [gameAnalysis, setGameAnalysis] = useState(null);
  const remoteReviewAccuracy = useRemoteReviewAccuracy(gameData, gameAnalysis);
  const [fairPlay, setFairPlay] = useState(null);
  const [fairPlayReportOpen, setFairPlayReportOpen] = useState(false);
  const [gameProgress, setGameProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('Load a game to start review.');
  const [copied, setCopied] = useState(false);
  const [remoteUsername, setRemoteUsername] = useState('');
  const guidedAccountRouteRef = useRef(null);
  const [remoteGames, setRemoteGames] = useState([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [selectedRemoteGameId, setSelectedRemoteGameId] = useState('');
  const [openingRemoteGameId, setOpeningRemoteGameId] = useState('');
  const remoteSelectionRef = useRef(false);
  const [packBatchSize, setPackBatchSize] = useState(DEFAULT_PACK_BATCH);
  const [packBuilderOpen, setPackBuilderOpen] = useState(false);
  const [firstReviewVisit, setFirstReviewVisit] = useState(false);
  const [packSideFilter, setPackSideFilter] = useState('all');
  const [packSpeedFilter, setPackSpeedFilter] = useState('all');
  const [packRatingFilter, setPackRatingFilter] = useState('all');
  const [packBuilding, setPackBuilding] = useState(false);
  const [packProgress, setPackProgress] = useState({ current: 0, total: 0, label: '' });
  const [, setPackSummary] = useState(null);
  const [packPuzzles, setPackPuzzles] = useState([]);
  const [trainingSource, setTrainingSource] = useState('single');
  const [threatSession, setThreatSession] = useState(null);
  const [playOrientation, setPlayOrientation] = useState('white');
  const [playFen, setPlayFen] = useState('start');
  const [playStartFen, setPlayStartFen] = useState(null);
  const [playHintSquare, setPlayHintSquare] = useState(null);
  const [playStatus, setPlayStatus] = useState('Choose a side and start a game.');
  const [playThinking, setPlayThinking] = useState(false);
  const [playMoveHistory, setPlayMoveHistory] = useState([]);
  const [playPremove, setPlayPremove] = useState(null);
  const [playViewedPly, setPlayViewedPly] = useState(null);
  const playHistoryPosition = useMemo(() => {
    if (playViewedPly === null) return null;
    const game = playStartFen ? new Chess(playStartFen) : new Chess();
    for (const move of playMoveHistory.slice(0, playViewedPly)) if (!game.move(move.san)) return null;
    return game;
  }, [playStartFen, playMoveHistory, playViewedPly]);
  const [playLastMove, setPlayLastMove] = useState(null);
  const [playTimeMs, setPlayTimeMs] = useState(DEFAULT_PLAY_TIME);
  const [playShowEvaluation, setPlayShowEvaluation] = useState(() => {
    try { return window.localStorage.getItem(PLAY_EVALUATION_KEY) === 'true'; } catch (_) { return false; }
  });
  const [playResult, setPlayResult] = useState('');
  const [playResultDismissed, setPlayResultDismissed] = useState(false);
  const playedResultSound = useRef(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [sidebarMode, setSidebarMode] = useState('load');
  const [autoReviewQueued, setAutoReviewQueued] = useState(false);
  const [playScenario, setPlayScenario] = useState('normal');
  const [playOpeningKey, setPlayOpeningKey] = useState('');
  const [activePlayOpeningKey, setActivePlayOpeningKey] = useState('');
  const [activePlayScenario, setActivePlayScenario] = useState('normal');
  const [playStarted, setPlayStarted] = useState(false);
  const [boardWidth, setBoardWidth] = useState(500);
  const [showPositionLines, setShowPositionLines] = useState(false);
  const [playerVisuals, setPlayerVisuals] = useState({ white: null, black: null });
  const [reviewSettings, setReviewSettings] = useState(loadReviewSettings);
  const [puzzleIndex, setPuzzleIndex] = useState(0);
  const [puzzleFen, setPuzzleFen] = useState('start');
  const [threatReplayState, setThreatReplayState] = useState(null);
  const [threatAnswerState, setThreatAnswerState] = useState(null);
  const [puzzleStatus, setPuzzleStatus] = useState('idle');
  const [puzzleFeedback, setPuzzleFeedback] = useState('');
  const [puzzleLesson, setPuzzleLesson] = useState('');
  const [puzzleResults, setPuzzleResults] = useState({});
  const [reviewedMistakes, setReviewedMistakes] = useState(loadReviewedMistakes);
  const [puzzleExplanation, setPuzzleExplanation] = useState(null);
  const [explanationLoading, setExplanationLoading] = useState(false);
  const [explanationBranch, setExplanationBranch] = useState('played');
  const [explanationStep, setExplanationStep] = useState(0);
  const explanationRequestRef = useRef(0);
  const [puzzleHintOpen, setPuzzleHintOpen] = useState(false);
  const [puzzleAutoNext, setPuzzleAutoNext] = useState(true);
  const [puzzleShowSolution, setPuzzleShowSolution] = useState(false);
  const [puzzleSelectedSquare, setPuzzleSelectedSquare] = useState(null);
  const [puzzleLegalTargets, setPuzzleLegalTargets] = useState([]);
  const [playSelectedSquare, setPlaySelectedSquare] = useState(null);
  const [playLegalTargets, setPlayLegalTargets] = useState([]);
  const [playDraggedSquare, setPlayDraggedSquare] = useState(null);
  const [puzzleConfettiActive, setPuzzleConfettiActive] = useState(false);

  const fileInputRef = useRef(null);
  const engineRef = useRef(null);
  const initPromiseRef = useRef(null);
  const engineBackendRef = useRef({ path: null, probe: null });
  const positionRequestRef = useRef(0);
  const variationRequestRef = useRef(0);
  const runRequestRef = useRef(0);
  const cacheRef = useRef(new Map());
  const remoteAbortRef = useRef(null);
  const remoteAutoLoadKeyRef = useRef('');
  const remoteLastLoadedAtRef = useRef(null);
  const remoteLookupSettledRef = useRef(false);
  const remoteFairPlayScanningRef = useRef(false);
  const playEnginePromiseRef = useRef(null);
  const playBoardRef = useRef(null);
  const playPieceMotionRef = useRef(null);
  const playGameRef = useRef(null);
  const playConversionRef = useRef(null);
  if (!playGameRef.current) playGameRef.current = new Chess();
  const boardFrameRef = useRef(null);
  const workspaceRef = useRef(null);
  const autoReviewRunningRef = useRef('');
  const sfxRef = useRef({});
  const lastReviewPlySoundRef = useRef(0);
  const puzzleRequestRef = useRef(0);
  const puzzleAdvanceTimerRef = useRef(null);
  const puzzleConfettiTimerRef = useRef(null);
  const copiedTimerRef = useRef(null);
  const isMountedRef = useRef(true);
  const poolRef = useRef({ handles: [], initPromise: null, runPromise: null, activeRuns: 0, disposed: false });

  const { currentPosition, currentMove, currentClassification, playerSummary, classificationCounts, currentInsight, boardSquareStyles, boardThemeStyles, pieceThemeUrl, playSquareStyles, puzzleSquareStyles } = useReviewBoardState({
    gameData, currentPly, reviewSettings, playLastMove, playDraggedSquare, playSelectedSquare, playLegalTargets, puzzleSelectedSquare, puzzleLegalTargets,
  });
  const hasLoadedGame = Boolean(gameData && gameData.moves && gameData.moves.length);
  const hasFullReview = Boolean(gameAnalysis && gameAnalysis.positions && gameAnalysis.positions.length);
  // These hooks are unconditional; the large component exceeds the lint rule's path-counting limit.
  /* eslint-disable react-hooks/rules-of-hooks */
  const gameRatings = useMemo(() => hasFullReview
    ? estimateGameRatings(gameData?.moves, gameAnalysis.positions, playerSummary)
    : null, [hasFullReview, gameData, gameAnalysis, playerSummary]);
  const variationInsight = useMemo(() => variationFeedback ? getMoveInsight(variationFeedback.move) : null, [variationFeedback]);
  const overviewSummary = useMemo(() => getOverviewSummary(gameData, gameAnalysis), [gameData, gameAnalysis]);
  const reviewSkills = useMemo(() => hasFullReview ? getReviewSkills(gameData?.moves) : null, [hasFullReview, gameData]);
  const reviewTeaching = useMemo(() => getReviewTeaching(currentMove), [currentMove]);
  const [hiddenTeachingMove, setHiddenTeachingMove] = useState(null);
  const teachingHidden = hiddenTeachingMove === currentMove;
  const saveStatus = trainingSave && trainingSave.game === gameData ? trainingSave.message : '';
  const saveBusy = Boolean(trainingSave && trainingSave.game === gameData && trainingSave.busy);
  useEffect(() => {
    if (!hasFullReview || reviewTrackedRef.current) return;
    reviewTrackedRef.current = true;
    trackEvent('game_review_complete', { source: 'game_review', engine: engineBackendRef.current.path === WASM_ENGINE_PATH ? 'stockfish_17_lite' : 'stockfish_11', depth, multi_pv: multiPv }, null, { persist: false });
    if (user?.uid) reportTrainingActivity('game_review', user.uid);
  }, [hasFullReview, depth, multiPv, user]);
  useEffect(() => {
    if (Object.keys(puzzleResults).length === 0 || puzzleTrackedRef.current) return;
    puzzleTrackedRef.current = true;
    trackEvent('mistake_puzzle_attempted', { source: trainingSource }, null, { persist: false });
  }, [puzzleResults, trainingSource]);
  // Hook calls in this component are unconditional; keep their order stable.
  const puzzleQueue = useMemo(() => buildPuzzleQueue(gameData), [gameData]);
  const isThreatTraining = trainingSource === 'threat';
  const isMultiGameTraining = trainingSource === 'pack' || isThreatTraining;
  const activePuzzleQueue = isThreatTraining ? (threatSession ? threatSession.puzzles : []) : trainingSource === 'pack' ? packPuzzles : puzzleQueue;
  const currentPuzzle = activePuzzleQueue[puzzleIndex] || null;
  const conversionPosition = currentPuzzle?.conversionPosition;
  const currentPuzzleResult = currentPuzzle ? puzzleResults[currentPuzzle.id] : '';
  const solvedPuzzleCount = activePuzzleQueue.filter((puzzle) => puzzleResults[puzzle.id] === 'solved').length;
  const canOpenSingleGameViews = hasLoadedGame && !isMultiGameTraining;
  // Sidebar shortcuts select a view inside the current workspace, not a new
  // GameReview instance. Opening Puzzles without data leads to its pack builder.
  useEffect(() => {
    const mode = new URLSearchParams(location.search).get('mode');
    const visitingReview = active && mode !== 'play';
    if (visitingReview && !reviewVisitActive.current) {
      let returning = reviewVisited.current || reviewedMistakes.length > 0;
      try {
        returning = returning || window.localStorage.getItem(GAME_REVIEW_VISITED_KEY) === '1';
        window.localStorage.setItem(GAME_REVIEW_VISITED_KEY, '1');
      } catch (_) {}
      reviewVisited.current = true;
      setPackBuilderOpen(returning);
      setFirstReviewVisit(!returning);
    }
    reviewVisitActive.current = visitingReview;

    if (!active) return;
    const key = `${location.key || ''}:${location.pathname}:${location.search}`;
    if (routeModeKey.current === key) return;
    routeModeKey.current = key;
    if (weaknessGuide) {
      setPackBuilderOpen(true);
      setSidebarMode('load');
    } else if (mode === 'play') setSidebarMode('play');
    else if (mode === 'puzzles') {
      setPackBuilderOpen(true);
      setSidebarMode(hasLoadedGame || activePuzzleQueue.length ? 'puzzles' : 'load');
      if (!hasLoadedGame && !activePuzzleQueue.length) setStatusMessage('Import a game to practice its mistakes, or create a pack from recent games.');
    } else setSidebarMode(canOpenSingleGameViews ? 'overview' : 'load');
  }, [active, location.key, location.pathname, location.search, hasLoadedGame, activePuzzleQueue.length, canOpenSingleGameViews, weaknessGuide, reviewedMistakes.length]);

  useEffect(() => {
    if (!active || !weaknessGuide || userDocLoading) return;
    const params = new URLSearchParams(location.search);
    const platform = params.get('platform');
    const username = params.get('username');
    const key = `${location.key || ''}:${location.search}`;
    if (guidedAccountRouteRef.current === key || !isTrainingAccount(trainingAccounts, platform, username)) return;
    guidedAccountRouteRef.current = key;
    setSource(platform);
    setRemoteUsername(username);
  }, [active, weaknessGuide, userDocLoading, trainingAccounts, location.key, location.search]);

  useEffect(() => {
    if (!active) return;
    const requested = new URLSearchParams(location.search).get('mode');
    const mode = sidebarMode === 'play' ? 'play' : sidebarMode === 'puzzles' || (sidebarMode === 'load' && packBuilderOpen && requested === 'puzzles') ? 'puzzles' : 'review';
    window.dispatchEvent(new CustomEvent('chessdrills:review-mode', { detail: mode }));
  }, [active, sidebarMode, packBuilderOpen, location.search]);

  const isPlayMode = sidebarMode === 'play';
  const isConversionMode = isPlayMode && Boolean(playStartFen);
  const showPlayEvaluation = active && isPlayMode && playStarted && playShowEvaluation;
  useLayoutEffect(() => () => {
    if (isPlayMode && active && playPieceMotionRef.current) playPieceMotionRef.current.cancel();
  }, [active, isPlayMode]);
  const isPuzzleMode = sidebarMode === 'puzzles';
  const isReviewVariation = Boolean(reviewVariation) && !isPlayMode && !isPuzzleMode;
  const isCompactPractice = isPuzzleMode && activePuzzleQueue.length > 0;
  const showPremiumOffer = !isThreatTraining && solvedPuzzleCount > 0 && !membershipActive && !offerDismissed;
  const premiumOfferVisible = showPremiumOffer && isCompactPractice && optionsOpen;
  useEffect(() => {
    if (premiumOfferVisible) {
      trackEvent('premium_offer_viewed', { source: 'puzzle_complete', variant: offerVariant }, null, { persist: false });
    }
  }, [premiumOfferVisible, offerVariant]);


  useEffect(() => {
    setOptionsOpen(false);
    if (sidebarMode === 'moves') onlineReviewStartPendingRef.current = false;
  }, [sidebarMode]);
  const stagePlayerSummary = isMultiGameTraining && currentPuzzle
    ? {
        white: {
          name: currentPuzzle.whiteName || 'White',
          rating: currentPuzzle.whiteRating || '',
          title: currentPuzzle.whiteTitle || '',
        },
        black: {
          name: currentPuzzle.blackName || 'Black',
          rating: currentPuzzle.blackRating || '',
          title: currentPuzzle.blackTitle || '',
        },
      }
    : playerSummary;
  const effectiveBoardOrientation = isMultiGameTraining && currentPuzzle
    ? (currentPuzzle.color === 'b' ? 'black' : 'white')
    : (gameData && gameData.orientation ? gameData.orientation : orientation);
  const isFullReviewProgressActive = engineState === 'analyzing-game'
    || (hasLoadedGame && !hasFullReview && gameProgress > 0 && (autoReviewQueued || engineState === 'starting'));
  const topProgressPercent = Math.max(4, gameProgress || 1);
  const isPersonalPackPopulating = isMultiGameTraining && packBuilding && activePuzzleQueue.length > 0;
  const packBuildProgressText = packProgress.total
    ? `${packProgress.current}/${packProgress.total}`
    : 'working';
  const canCreateRecentPack = Boolean(remoteUsername.trim()) && !packBuilding && !remoteLoading
    && remoteLookupSettledRef.current
    && remoteAutoLoadKeyRef.current === `${source}|${remoteUsername.trim().toLowerCase()}`
    && remoteGames.some((game) => matchesPackFilters(game, remoteUsername.trim(), packSideFilter, packSpeedFilter, packRatingFilter));
  const mistakePuzzleCount = hasFullReview && !isMultiGameTraining
    ? puzzleQueue.filter((puzzle) => !reviewedMistakes.includes(puzzleReviewKey(puzzle))).length : 0;
  const explanationSteps = puzzleExplanation ? puzzleExplanation[explanationBranch] : null;
  const explanationPosition = explanationSteps && explanationSteps[explanationStep];
  const explanationActive = Boolean(puzzleExplanation && currentPuzzle &&
    puzzleExplanation.key === puzzleReviewKey(currentPuzzle));
  const threatReplay = isThreatTraining && isPuzzleMode && currentPuzzle ? currentPuzzle.replay : null;
  const threatReplayStep = threatReplay && threatReplayState?.puzzle === currentPuzzle ? threatReplayState.step : 0;
  const threatReplayPly = threatReplay ? Math.min(threatReplayStep, threatReplay.moves.length) : 0;
  const threatReplayBusy = Boolean(threatReplay && threatReplayStep <= threatReplay.moves.length);
  useLayoutEffect(() => {
    if (!active || !threatReplay) return undefined;
    setThreatReplayState({ puzzle: currentPuzzle, step: 0 });
    setThreatAnswerState(null);
    setPuzzleStatus('idle');
    setPuzzleShowSolution(false);
    setPuzzleHintOpen(false);
    setPuzzleFeedback('');
    setPuzzleLesson('');
    const timers = Array.from({ length: threatReplay.moves.length + 1 }, (_, index) => window.setTimeout(() => {
      setThreatReplayState({ puzzle: currentPuzzle, step: index + 1 });
    }, THREAT_REPLAY_DELAY_MS * (index + 1)));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [active, currentPuzzle, threatReplay]);
  const threatAnswer = isThreatTraining && isPuzzleMode && threatAnswerState?.puzzle === currentPuzzle ? threatAnswerState : null;
  const defenseReply = threatAnswer?.reply;
  const threatBoardAnswer = threatAnswer?.showReply ? defenseReply : threatAnswer;
  useEffect(() => {
    if (!active || !defenseReply) return undefined;
    const timer = window.setTimeout(() => {
      setThreatAnswerState(previous => {
        if (previous !== threatAnswer) return previous;
        return previous.showReply ? null : { ...previous, showReply: true };
      });
    }, THREAT_REPLAY_DELAY_MS * (threatAnswer.showReply ? 2 : 1));
    return () => window.clearTimeout(timer);
  }, [active, defenseReply, threatAnswer]);
  const puzzleControlsBusy = puzzleStatus === 'checking' || explanationLoading || Boolean(defenseReply);
  const puzzleHintAvailable = Boolean(currentPuzzle && !puzzleControlsBusy && !threatReplayBusy && !explanationActive && !puzzleShowSolution && puzzleStatus !== 'solved');
  const threatHintSquare = isThreatTraining && isPuzzleMode && currentPuzzle && currentPuzzle.threat && !threatReplayBusy && !explanationActive && !explanationLoading && !puzzleSelectedSquare && !puzzleShowSolution && puzzleHintOpen && puzzleHintAvailable ? currentPuzzle.threat.target : undefined;
  const animatedPuzzleHintSquare = isThreatTraining
    ? threatHintSquare
    : (!isThreatTraining && isPuzzleMode && currentPuzzle && !explanationActive && !explanationLoading && !puzzleSelectedSquare && puzzleFen === currentPuzzle.beforeFen && ((puzzleShowSolution && puzzleStatus === 'revealed') || (puzzleHintOpen && puzzleHintAvailable)) ? currentPuzzle.bestMove?.slice(0, 2) : undefined);
  const threatMistakeMove = isThreatTraining && currentPuzzle && threatReplay && threatReplay.moves.length
    ? { ...threatReplay.moves[threatReplay.moves.length - 1], classification: currentPuzzle.classification || 'mistake' }
    : null;
  const showThreatMistakeOverlay = Boolean(isThreatTraining && !threatAnswer && (!currentPuzzle?.threat?.kind || currentPuzzle.threat.kind === 'opponent') && threatMistakeMove && !threatReplayBusy && !explanationActive);
  const showPracticeAttention = mistakePuzzleCount > 0 && !isPuzzleMode;
  const shellProgressStyle = { '--gr-top-progress': `${topProgressPercent}%` };
  const sidebarPanelStyle = { '--gr-sidebar-target-height': `${boardWidth}px` };
  const displayedEvaluation = isReviewVariation ? (variationEval || (variationFeedback && variationFeedback.evaluationAfter)) : (gameAnalysis && gameAnalysis.positions && gameAnalysis.positions[currentPly]) || positionEval;
  // Hook calls below are unconditional; preserve their order across every render.
  const puzzlePlayedMarkerId = useMemo(() => `grPuzzleArrowHeadPlayed-${Math.random().toString(36).slice(2, 9)}`, []);
  const puzzleBestMarkerId = useMemo(() => `grPuzzleArrowHeadBest-${Math.random().toString(36).slice(2, 9)}`, []);
  const sidebarHeading = isConversionMode ? 'Convert the advantage' : sidebarMode === 'play' ? 'Play vs Computer' : !hasLoadedGame && !activePuzzleQueue.length && sidebarMode !== 'puzzles' ? 'Import Game' : sidebarMode === 'overview' ? 'Overview' : sidebarMode === 'moves' ? 'Move Review' : sidebarMode === 'puzzles' ? (isThreatTraining ? 'Weakness Training' : trainingSource === 'pack' ? 'Mistake Pack' : 'Practice Mistakes') : 'Import Game';
  const shouldShowLoadView = sidebarMode === 'load';
  const shouldShowOverviewView = canOpenSingleGameViews && sidebarMode === 'overview';
  const shouldMeasureFairPlay = active && hasFullReview && canOpenSingleGameViews &&
    (sidebarMode === 'overview' || sidebarMode === 'moves');
  useEffect(() => {
    if (!shouldMeasureFairPlay) return undefined;
    return runFairPlayIndicator(gameData, playerSummary, (result) => {
      saveFairPlayEvidence(null, gameData.fairPlayImport, result);
      setFairPlay({ game: gameData, result });
    });
  }, [gameData, playerSummary, shouldMeasureFairPlay]);
  const fairPlayResult = fairPlay && fairPlay.game === gameData ? fairPlay.result : null;
  const fairPlayEvidence = getReportEvidence(gameData, fairPlayResult);
  const reportingPgn = gameData?.pgn;
  useEffect(() => { setFairPlayReportOpen(false); }, [reportingPgn]);
  const isMobileSummary = shouldShowLoadView || (shouldShowOverviewView && !gameData?.onlinePilot && !gameData?.postGameReview);

  useEffect(() => {
    if (!active || !window.matchMedia('(max-width: 1100px)').matches) return undefined;
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, sidebarMode]);

  const queueAutoReview = useCallback(() => {
    setSidebarMode('overview');
    setEngineState('analyzing-game');
    setGameProgress(1);
    setStatusMessage('Starting full review...');
    setAutoReviewQueued(true);
  }, []);

  const handlePracticeThisGame = useCallback(() => {
    setTrainingSource('single');
    setPuzzleIndex(0);
    setSidebarMode('puzzles');
  }, []);

  const setPuzzleOutcome = useCallback((puzzleId, outcome) => {
    if (!puzzleId || !outcome) return;
    if (outcome === 'solved' && user?.uid) reportTrainingActivity('review_puzzles', user.uid);

    setPuzzleResults((previous) => {
      const existing = previous[puzzleId];

      if (existing === 'failed') return previous;
      if (existing === outcome) return previous;

      return {
        ...previous,
        [puzzleId]: outcome,
      };
    });
  }, [user]);

  const markPuzzleReviewed = useCallback((puzzle) => {
    const key = puzzleReviewKey(puzzle);
    if (!key) return;
    setReviewedMistakes((previous) => {
      if (previous.includes(key)) return previous;
      const next = [...previous, key].slice(-5000);
      try { window.localStorage.setItem(REVIEWED_PUZZLES_KEY, JSON.stringify(next)); } catch (_) {}
      return next;
    });
  }, []);

  const playSfx = useCallback((key, exclusive = false) => {
    if (!reviewSettings || !reviewSettings.playSounds) return;
    const audio = sfxRef.current && sfxRef.current[key];
    if (!audio) return;

    try {
      if (exclusive) Object.values(sfxRef.current).forEach(other => { if (other !== audio) other.pause(); });
      audio.currentTime = 0;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
    } catch (_) {}
  }, [reviewSettings]);

  const clearPuzzleSelection = useCallback(() => {
    setPuzzleSelectedSquare(null);
    setPuzzleLegalTargets([]);
  }, []);

  const clearPlaySelection = useCallback(() => {
    setPlaySelectedSquare(null);
    setPlayLegalTargets([]);
  }, []);

  const clearPlayDragState = useCallback(() => {
    setPlayDraggedSquare(null);
  }, []);

  const closePlayEngine = useCallback(() => {
    const pending = playEnginePromiseRef.current;
    playEnginePromiseRef.current = null;
    if (pending) pending.then(disposeReviewWorkerHandle, () => {});
  }, []);

  const closeEngineBoard = useCallback(() => {
    playGameRef.current = new Chess();
    if (playPieceMotionRef.current) playPieceMotionRef.current.cancel();
    playPieceMotionRef.current = null;
    closePlayEngine();
    setPlayStarted(false);
    setPlayPremove(null);
    setPlayViewedPly(null);
    playConversionRef.current = null;
    setPlayStartFen(null);
    setPlayHintSquare(null);
    clearPlaySelection();
    clearPlayDragState();
    setPlayThinking(false);
  }, [clearPlayDragState, clearPlaySelection, closePlayEngine]);

  const getLegalTargetsForFen = useCallback((fen, fromSquare) => {
    if (!fen || !fromSquare) return [];

    try {
      const game = new Chess(fen);
      const moves = game.moves({ square: fromSquare, verbose: true });
      if (!moves || !moves.length) return [];
      return moves.map((move) => move.to);
    } catch (_) {
      return [];
    }
  }, []);

  const triggerPuzzleSolvedCelebration = useCallback(() => {
    if (!reviewSettings || reviewSettings.showConfetti === false) return;

    setPuzzleConfettiActive(true);

    if (puzzleConfettiTimerRef.current) {
      window.clearTimeout(puzzleConfettiTimerRef.current);
    }

    puzzleConfettiTimerRef.current = window.setTimeout(() => {
      setPuzzleConfettiActive(false);
      puzzleConfettiTimerRef.current = null;
    }, 1100);
  }, [reviewSettings]);

  const startEngineWorker = useCallback(async (nextMultiPv) => {
    const backend = engineBackendRef.current;
    if (!isMountedRef.current) throw new Error('review closed');
    if (backend.path) return createReviewWorkerHandle(backend.path, nextMultiPv);

    if (backend.probe) {
      const first = await backend.probe;
      if (!isMountedRef.current) throw new Error('review closed');
      return createReviewWorkerHandle(first.enginePath, nextMultiPv);
    }

    // Use one engine version for every search and cached score in this workspace.
    backend.probe = (async () => {
      if (typeof window.WebAssembly !== 'undefined') {
        try {
          return await createReviewWorkerHandle(WASM_ENGINE_PATH, nextMultiPv);
        } catch (_) {
          if (!isMountedRef.current) throw new Error('review closed');
        }
      }
      return createReviewWorkerHandle(LEGACY_ENGINE_PATH, nextMultiPv);
    })();
    try {
      const first = await backend.probe;
      backend.path = first.enginePath;
      return first;
    } finally {
      backend.probe = null;
    }
  }, []);

  const ensureEngineReady = useCallback(async () => {
    if (engineRef.current && !engineRef.current.failed) return engineRef.current;
    if (initPromiseRef.current) return initPromiseRef.current;
    if (engineRef.current) {
      disposeReviewWorkerHandle(engineRef.current);
      engineRef.current = null;
    }

    setEngineState('starting');
    setEngineError('');
    setStatusMessage('Starting Stockfish…');
    initPromiseRef.current = startEngineWorker(multiPv).then((handle) => {
      if (!isMountedRef.current) {
        disposeReviewWorkerHandle(handle);
        throw new Error('review closed');
      }
      engineRef.current = handle;
      setEngineState('ready');
      setStatusMessage('Stockfish is ready.');
      return handle;
    }).catch((error) => {
      if (isMountedRef.current) {
        setEngineState('error');
        setEngineError('Engine startup failed.');
        setStatusMessage('Stockfish failed to start.');
      }
      throw error;
    }).finally(() => {
      initPromiseRef.current = null;
    });
    return initPromiseRef.current;
  }, [multiPv, startEngineWorker]);

  const ensureWorkerPool = useCallback(() => {
    const pool = poolRef.current;
    if (pool.disposed) return Promise.reject(new Error('pool disposed'));
    if (pool.handles.length && pool.handles.every((handle) => handle.failed)) {
      pool.handles = [];
      pool.initPromise = null;
    }
    if (pool.initPromise) return pool.initPromise.then((handles) => handles.filter((handle) => !handle.failed));

    const size = getReviewWorkerCount();
    const startedMultiPv = multiPv;
    pool.initPromise = Promise.all(
      Array.from({ length: size }, () => startEngineWorker(startedMultiPv).catch(() => null))
    ).then((handles) => {
      const ready = handles.filter(Boolean);
      if (pool.disposed) {
        ready.forEach(disposeReviewWorkerHandle);
        throw new Error('pool disposed');
      }
      if (!ready.length) {
        pool.initPromise = null;
        throw new Error('no review workers started');
      }
      pool.handles = ready;
      return ready;
    });

    return pool.initPromise;
  }, [multiPv, startEngineWorker]);

  const stopPoolSearches = useCallback(() => {
    poolRef.current.handles.forEach(stopReviewWorkerHandle);
  }, []);

  const stopSearch = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      await sendCommandsToWorker(engine, ['stop', 'isready'], 'readyok', null, 4000);
    } catch (_) {}
  }, []);

  const evaluateFen = useCallback(async (fen, options) => {
    const { depth: nextDepth, multiPv: nextMultiPv, partialCallback, requestId, searchMoves } = options;
    const cacheKey = getEvaluationCacheKey(fen, nextDepth, nextMultiPv, searchMoves);
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      if (partialCallback) partialCallback(cached);
      return cached;
    }

    const whoIsCheckmated = getWhoIsCheckmated(fen);
    if (whoIsCheckmated) {
      const mateEval = { lines: [{ pv: [], depth: 0, multiPv: 1, mate: whoIsCheckmated === 'w' ? -1 : 1 }] };
      cacheRef.current.set(cacheKey, mateEval);
      if (partialCallback) partialCallback(mateEval);
      return mateEval;
    }

    if (getIsStalemate(fen)) {
      const drawEval = { lines: [{ pv: [], depth: 0, multiPv: 1, cp: 0 }] };
      cacheRef.current.set(cacheKey, drawEval);
      if (partialCallback) partialCallback(drawEval);
      return drawEval;
    }

    const engine = await ensureEngineReady();
    await stopSearch();
    await sendCommandsToWorker(engine, [`setoption name MultiPV value ${nextMultiPv}`, 'isready'], 'readyok', null, 10000);

    let lastPartialAt = -Infinity;
    const results = await sendCommandsToWorker(
      engine,
      [`position fen ${fen}`, `go depth ${nextDepth}${searchMoves && searchMoves.length ? ` searchmoves ${searchMoves.join(" ")}` : ""}`],
      'bestmove',
      partialCallback ? (messages, text) => {
        if (requestId !== undefined && requestId !== positionRequestRef.current && requestId !== runRequestRef.current) {
          return;
        }
        const now = performance.now();
        if (!text.startsWith('info') || !text.includes(' pv ') || now - lastPartialAt < 100) return;
        lastPartialAt = now;
        const parsed = parseEvaluationResults(messages, fen);
        if (parsed.lines.length) partialCallback(parsed);
      } : null,
      45000
    );

    const parsed = parseEvaluationResults(results, fen);
    cacheRef.current.set(cacheKey, parsed);
    return parsed;
  }, [ensureEngineReady, stopSearch]);

  const handleExplainPuzzle = useCallback(async () => {
    if (!currentPuzzle || explanationLoading) return;
    if (explanationActive) {
      setPuzzleExplanation(null);
      return;
    }
    const key = puzzleReviewKey(currentPuzzle);
    const request = ++explanationRequestRef.current;
    setExplanationLoading(true);
    setPuzzleShowSolution(true);
    setPuzzleFen(currentPuzzle.beforeFen);
    try {
      const afterPlayed = new Chess(currentPuzzle.beforeFen);
      const played = afterPlayed.move(uciToMoveObject(currentPuzzle.playedMove));
      const afterBest = new Chess(currentPuzzle.beforeFen);
      const best = afterBest.move(uciToMoveObject(currentPuzzle.bestMove));
      if (!played || !best) throw new Error('Invalid puzzle move');
      const analysisDepth = Math.max(14, depth);
      const playedAnalysis = await evaluateFen(afterPlayed.fen(), { depth: analysisDepth, multiPv: 1 });
      const bestAnalysis = await evaluateFen(afterBest.fen(), { depth: analysisDepth, multiPv: 1 });
      if (request !== explanationRequestRef.current) return;
      const playedSteps = buildExplanationLine(currentPuzzle.beforeFen, played.san, playedAnalysis.lines[0] && playedAnalysis.lines[0].pv);
      const bestSteps = buildExplanationLine(currentPuzzle.beforeFen, best.san, bestAnalysis.lines[0] && bestAnalysis.lines[0].pv);
      setPuzzleExplanation({ key, played: playedSteps, best: bestSteps,
        playedText: explainEngineReply(playedSteps, currentPuzzle.color === 'w' ? 'Black' : 'White'),
        bestText: explainEngineReply(bestSteps, currentPuzzle.color === 'w' ? 'Black' : 'White') });
      setExplanationBranch('played');
      setExplanationStep(0);
    } catch (_) {
      if (request === explanationRequestRef.current) {
        setPuzzleExplanation({ key, error: 'Could not retrieve a verified engine continuation. Try again.', played: [], best: [] });
      }
    } finally {
      if (request === explanationRequestRef.current) setExplanationLoading(false);
    }
  }, [currentPuzzle, depth, evaluateFen, explanationActive, explanationLoading]);

  const variationFen = reviewVariation
    ? reviewVariation.fens[reviewVariation.cursor]
    : null;
  const variationLegalTargets = useMemo(() => (
    variationSelectedSquare && !isPlayMode && !isPuzzleMode
      ? getLegalTargetsForFen(variationFen || gameData?.positions?.[currentPly]?.fen, variationSelectedSquare) : []
  ), [currentPly, gameData, getLegalTargetsForFen, isPlayMode, isPuzzleMode, variationFen, variationSelectedSquare]);

  const exitReviewVariation = useCallback(() => {
    variationRequestRef.current += 1;
    setReviewVariation(null);
    setVariationSelectedSquare(null);
    setVariationEval(null);
    setVariationFeedback(null);
  }, []);

  const handleReviewMove = useCallback(({ sourceSquare, targetSquare }) => {
    stopGuidedPlayback();
    if (!gameData || !gameData.positions || isPlayMode || isPuzzleMode || engineState === 'analyzing-game') return;
    const startingFen = reviewVariation ? variationFen : gameData.positions[currentPly]?.fen;
    if (!startingFen) return;
    const game = new Chess(startingFen);
    let move;
    try {
      move = game.move({ from: sourceSquare, to: targetSquare, promotion: 'q' });
    } catch (_) { return; }
    if (!move) return;
    setVariationSelectedSquare(null);
    if (!reviewVariation) {
      const nextGameMove = gameData.moves?.[currentPly];
      if (nextGameMove && game.fen() === gameData.positions[currentPly + 1]?.fen) {
        setCurrentPly(currentPly + 1);
        return;
      }
      setReviewVariation({ originPly: currentPly, fens: [startingFen, game.fen()], moves: [move.san], cursor: 1 });
      setSidebarMode('moves');
    } else {
      setReviewVariation((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          fens: [...prev.fens.slice(0, prev.cursor + 1), game.fen()],
          moves: [...prev.moves.slice(0, prev.cursor), move.san],
          cursor: prev.cursor + 1,
        };
      });
    }
    playSfx(/[+#]$/.test(move.san || '') ? 'check' : move.promotion ? 'promote' : isCaptureLike(move) ? 'capture' : 'moveSelf', true);
  }, [currentPly, engineState, gameData, isPlayMode, isPuzzleMode, playSfx, reviewVariation, variationFen, stopGuidedPlayback]);

  const handleReviewSquareClick = useCallback((square) => {
    stopGuidedPlayback();
    if (!gameData || isPlayMode || isPuzzleMode) return;
    const fen = variationFen || gameData.positions?.[currentPly]?.fen;
    if (!fen) return;
    const game = new Chess(fen);
    const piece = game.get(square);
    if (piece && piece.color === game.turn()) {
      setVariationSelectedSquare((previous) => previous === square ? null : square);
      return;
    }
    if (!variationSelectedSquare) return;
    handleReviewMove({ sourceSquare: variationSelectedSquare, targetSquare: square });
    setVariationSelectedSquare(null);
  }, [currentPly, gameData, handleReviewMove, isPlayMode, isPuzzleMode, variationFen, variationSelectedSquare, stopGuidedPlayback]);

  // Analyze the position before the selected branch move first. This lets us
  // report the engine's preferred alternative, not its reply to the move played.
  useEffect(() => {
    if (!isReviewVariation || !variationFen || engineState === 'analyzing-game') return undefined;
    const request = ++variationRequestRef.current;
    setVariationEval(null);
    setVariationFeedback(null);
    const timer = window.setTimeout(async () => {
      try {
        if (reviewVariation.cursor > 0) {
          const beforeFen = reviewVariation.fens[reviewVariation.cursor - 1];
          const before = await evaluateFen(beforeFen, { depth, multiPv: 1 });
          if (request !== variationRequestRef.current) return;
          const bestSan = before.lines?.[0]?.pv?.[0] || null;
          const moveIndex = reviewVariation.cursor - 1;
          const playedSan = reviewVariation.moves[moveIndex];
          const moveGame = new Chess(beforeFen);
          let playedMove = null;
          let bestMove = null;
          try { playedMove = moveGame.move(playedSan); } catch (_) { /* Keep branch usable. */ }
          if (bestSan) {
            try { bestMove = new Chess(beforeFen).move(bestSan); } catch (_) { /* Engine line may be incomplete. */ }
          }
          // The result belongs to the position AFTER the played move.
          const after = await evaluateFen(variationFen, {
            depth, multiPv,
            partialCallback: (partial) => {
              if (request === variationRequestRef.current) setVariationEval(partial);
            },
          });
          if (request !== variationRequestRef.current) return;
          setVariationEval(after);
          if (playedMove) {
            const reviewedMove = {
              ...playedMove, ply: reviewVariation.originPly + reviewVariation.cursor,
              uci: moveToUci(playedMove), beforeFen, afterFen: variationFen,
              bestMove: bestMove ? moveToUci(bestMove) : '',
              evaluationBefore: before, evaluationAfter: after,
            };
            reviewedMove.classification = classifyMove(before, after, reviewedMove);
            setVariationFeedback({ cursor: reviewVariation.cursor, move: reviewedMove, evaluationAfter: after });
          }
          return;
        }
        if (request !== variationRequestRef.current) return;
        const result = await evaluateFen(variationFen, {
          depth, multiPv,
          partialCallback: (partial) => {
            if (request === variationRequestRef.current) setVariationEval(partial);
          },
        });
        if (request === variationRequestRef.current) setVariationEval(result);
      } catch (_) {
        // Leave exploratory moves available even when Stockfish is unavailable.
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      variationRequestRef.current += 1;
    };
  }, [depth, engineState, evaluateFen, isReviewVariation, multiPv, reviewVariation, variationFen]);

  const analyzeCurrentPosition = useCallback(async (plyOverride) => {
    if (!gameData || !gameData.positions) return;

    if (!await authorizeReview(gameData)) return;
    const targetPly = typeof plyOverride === 'number' ? plyOverride : currentPly;
    const position = gameData.positions[targetPly];
    if (!position) return;

    positionRequestRef.current += 1;
    const requestId = positionRequestRef.current;
    setEngineState('analyzing-position');
    setStatusMessage(`Analyzing move ${targetPly}…`);
    setEngineError('');

    try {
      const result = await evaluateFen(position.fen, {
        depth,
        multiPv,
        requestId,
        partialCallback: (partial) => {
          if (requestId !== positionRequestRef.current) return;
          setPositionEval(partial);
        },
      });

      if (requestId !== positionRequestRef.current) return;
      setPositionEval(result);
      setEngineState('ready');
      setStatusMessage(`Position ${targetPly} analyzed.`);
    } catch (_) {
      if (requestId !== positionRequestRef.current) return;
      setEngineState('error');
      setEngineError('Position analysis failed.');
      setStatusMessage('Position analysis failed.');
    }
  }, [authorizeReview, currentPly, depth, evaluateFen, gameData, multiPv]);

  const analyzeWholeGame = useCallback(async () => {
    if (!gameData || !gameData.positions || !gameData.moves) return;
    const importGeneration = runRequestRef.current;
    if (!await authorizeReview(gameData) || importGeneration !== runRequestRef.current) return;

    runRequestRef.current += 1;
    const requestId = runRequestRef.current;
    positionRequestRef.current = requestId;
    setEngineState('analyzing-game');
    setEngineError('');
    setGameProgress(1);
    setStatusMessage('Analyzing positions with Stockfish. Move review will be ready when analysis finishes.');

    const pool = poolRef.current;
    pool.activeRuns += 1;
    try {
      const positions = gameData.positions;
      const evaluatedPositions = new Array(positions.length);
      const isCurrent = () => requestId === runRequestRef.current;
      let handles = null;
      let completed = 0;
      let lastProgressAt = -Infinity;
      const updateProgress = (percent, force = false) => {
        const now = performance.now();
        if (!force && now - lastProgressAt < 100) return;
        lastProgressAt = now;
        setGameProgress(percent);
      };
      const markDone = () => {
        if (!isCurrent()) return;
        completed += 1;
        updateProgress(Math.max(1, Math.round((completed / positions.length) * 85)));
      };

      // Cached / trivial (mate, stalemate) positions cost nothing, fill them first.
      const pending = [];
      for (let i = 0; i < positions.length; i += 1) {
        const fen = positions[i].fen;
        const cacheKey = getEvaluationCacheKey(fen, depth, multiPv);
        const cached = cacheRef.current.get(cacheKey);
        if (cached) {
          evaluatedPositions[i] = cached;
          markDone();
          continue;
        }
        const whoIsCheckmated = getWhoIsCheckmated(fen);
        if (whoIsCheckmated) {
          const mateEval = { lines: [{ pv: [], depth: 0, multiPv: 1, mate: whoIsCheckmated === 'w' ? -1 : 1 }] };
          cacheRef.current.set(cacheKey, mateEval);
          evaluatedPositions[i] = mateEval;
          markDone();
          continue;
        }
        if (getIsStalemate(fen)) {
          const drawEval = { lines: [{ pv: [], depth: 0, multiPv: 1, cp: 0 }] };
          cacheRef.current.set(cacheKey, drawEval);
          evaluatedPositions[i] = drawEval;
          markDone();
          continue;
        }
        pending.push(i);
      }

      if (pending.length) {
        // If a previous review is still winding down, tell its workers to stop and let it finish.
        if (pool.runPromise) {
          stopPoolSearches();
          await Promise.race([pool.runPromise.catch(() => {}), waitMs(2500)]);
          if (requestId !== runRequestRef.current) return;
        }

        try {
          // A previous run may have timed out while winding down. Don't reuse its workers yet.
          if (!pool.runPromise) handles = await ensureWorkerPool();
        } catch (_) {
          handles = null;
        }
        if (requestId !== runRequestRef.current) return;

        if (handles && handles.length) {
          let nextPending = 0;

          const runWorker = async (handle) => {
            while (isCurrent()) {
              const pendingIndex = nextPending;
              nextPending += 1;
              if (pendingIndex >= pending.length) return;

              const positionIndex = pending[pendingIndex];
              const fen = positions[positionIndex].fen;
              try {
                const result = await evaluateOnReviewHandle(handle, fen, { depth, multiPv, isCurrent });
                if (requestId !== runRequestRef.current) return;
                cacheRef.current.set(getEvaluationCacheKey(fen, depth, multiPv), result);
                evaluatedPositions[positionIndex] = result;
                markDone();
              } catch (error) {
                // Let another pool worker retry it before falling back to the single worker.
                pending.push(positionIndex);
                return;
              }
            }
          };

          const runPromise = Promise.all(handles.map(runWorker));
          pool.runPromise = runPromise;
          try {
            await runPromise;
          } finally {
            if (pool.runPromise === runPromise) pool.runPromise = null;
          }
          if (requestId !== runRequestRef.current) return;
        }

        // Fallback: anything still missing (pool unavailable or a worker died) runs one at a time.
        for (let i = 0; i < positions.length; i += 1) {
          if (evaluatedPositions[i]) continue;
          if (requestId !== runRequestRef.current) return;
          const result = await evaluateFen(positions[i].fen, {
            depth,
            multiPv,
            requestId,
            partialCallback: null,
          });
          evaluatedPositions[i] = result;
          markDone();
        }
      }

      if (requestId !== runRequestRef.current) return;

      unstable_batchedUpdates(() => {
        setStatusMessage('Checking tactics and finishing the review…');
        updateProgress(85, true);
      });
      const availableHandles = !pool.runPromise && handles ? handles.filter((handle) => !handle.failed) : [];
      const verificationEvaluators = availableHandles.length ? availableHandles.map((handle) => async (fen, options) => {
        const key = getEvaluationCacheKey(fen, options.depth, options.multiPv, options.searchMoves);
        const cached = cacheRef.current.get(key);
        if (cached) return cached;
        const result = await evaluateOnReviewHandle(handle, fen, { ...options, isCurrent });
        if (result && isCurrent()) cacheRef.current.set(key, result);
        return result;
      }) : undefined;
      const classification = classifyEvaluatedGame(gameData.moves, evaluatedPositions, {
        depth, multiPv, evaluateFen, requestId,
        isCurrent, verificationEvaluators,
        trickyGame: gameData,
        onVerificationProgress: (completed, total) => {
          updateProgress(Math.min(94, 85 + Math.round(9 * completed / total)));
        },
        onTrickyProgress: (completed, total) => {
          if (!isCurrent()) return;
          if (!total) setStatusMessage('Checking tactical traps…');
          updateProgress(94 + (total ? Math.round(5 * completed / total) : 0), true);
        },
      });
      if (verificationEvaluators) pool.runPromise = classification;
      let enrichedMoves;
      try {
        enrichedMoves = await classification;
      } finally {
        if (pool.runPromise === classification) pool.runPromise = null;
      }
      if (!enrichedMoves || requestId !== runRequestRef.current) return;
      const updatedGameData = {
        ...gameData,
        moves: enrichedMoves,
      };

      const analysis = {
        positions: evaluatedPositions,
        depth,
        multiPv,
        accuracy: computeAccuracy(evaluatedPositions),
        acpl: computeAcpl(evaluatedPositions, enrichedMoves),
      };
      unstable_batchedUpdates(() => {
        setGameData(updatedGameData);
        setPositionEval(evaluatedPositions[currentPly] || null);
        setGameAnalysis(analysis);
        setGameProgress(100);
        setAutoReviewQueued(false);
        setEngineState('ready');
        setStatusMessage('Full review finished.');
      });
    } catch (_) {
      if (requestId !== runRequestRef.current) return;
      setEngineState('error');
      trackEvent('review_failed', { reason: 'engine_failure' }, null, { persist: false });
      setEngineError('Full game analysis failed.');
      setStatusMessage('Full game analysis failed.');
    } finally {
      pool.activeRuns -= 1;
    }
  }, [authorizeReview, currentPly, depth, ensureWorkerPool, evaluateFen, gameData, multiPv, stopPoolSearches]);

  const handleStop = useCallback(async () => {
    runRequestRef.current += 1;
    positionRequestRef.current += 1;
    stopPoolSearches();
    setPackBuilding(false);
    setPackProgress({ current: 0, total: 0, label: '' });
    await stopSearch();
    setEngineState(engineRef.current ? 'ready' : 'idle');
    setStatusMessage(engineRef.current ? 'Analysis stopped.' : 'Stockfish is idle.');
  }, [stopPoolSearches, stopSearch]);

  const resetReviewStateFromParsed = useCallback((parsed, nextPgn, nextOrientation) => {
    // Invalidate every outstanding analysis before installing another game.
    // Otherwise results from the previous import can overwrite this game.
    runRequestRef.current += 1;
    positionRequestRef.current += 1;
    autoReviewRunningRef.current = '';
    stopPoolSearches();
    setAutoReviewQueued(false);
    setPackBuilding(false);
    setPackProgress({ current: 0, total: 0, label: '' });
    setEngineState('idle');
    setEngineError('');
    setGameAnalysis(null);
    setTrainingSave(null);
    setOfferDismissed(false);
    setPositionEval(null);
    setGameProgress(0);
    onlineReviewStartPendingRef.current = false;
    setCurrentPly(0);
    stopGuidedPlayback();
    setExplainedMove(null);
    exitReviewVariation();
    setSidebarMode('overview');
    const resolvedOrientation = nextOrientation || parsed.orientation || 'white';
    setOrientation(resolvedOrientation);
    setGameData({ ...parsed, orientation: resolvedOrientation });
    reviewTrackedRef.current = false;
    puzzleTrackedRef.current = false;
    trackEvent('game_import_complete', { source: 'game_review' }, null, { persist: false });
    setPgnText(nextPgn);
    setPgnImportError('');
    setTrainingSource('single');
    setPuzzleIndex(0);
    setPuzzleFen('start');
    setPuzzleStatus('idle');
    setPuzzleFeedback('');
    setPuzzleLesson('');
    setPuzzleResults({});
    setPuzzleHintOpen(false);
    setPuzzleShowSolution(false);
    setStatusMessage('Game loaded.');
  }, [exitReviewVariation, stopPoolSearches, stopGuidedPlayback]);

  const saveToTraining = useCallback(async (game, puzzles, analysis, uid, automatic = false) => {
    const requests = saveRequestsRef.current;
    if (requests.has(game)) return;
    requests.add(game);
    setTrainingSave({ game, busy: true, message: '' });
    let message;
    try {
      const review = buildSavedReview(game, puzzles, analysis.depth, analysis.multiPv, automatic ? 3 : 12);
      const result = await trainingRequest({ action: 'save_review', review });
      if (result.added > 0) {
        window.dispatchEvent(new CustomEvent(TRAINING_POSITIONS_ADDED, { detail: uid }));
      }
      if (result.itemLimitReached) {
        message = 'Summary saved. Your 500 position limit is full; some positions were not added.';
      } else {
        message = automatic ? '' : 'Saved to your training history.';
      }
      trackEvent('review_saved', { source: 'game_review', automatic }, null, { persist: false });
    } catch (error) {
      message = error.code === 'functions/resource-exhausted'
        ? 'Your 200 review summary limit is full. Existing training stays available.'
        : 'Could not save this review. Check your connection and Premium or trial access, then retry.';
    } finally {
      requests.delete(game);
      if (isMountedRef.current) {
        setTrainingSave((current) => current && current.game === game ? { game, busy: false, message } : current);
      }
    }
  }, []);

  useEffect(() => {
    if (!user || !membershipActive || userDocLoading || !hasFullReview || !puzzleQueue.length ||
        autoSaveAttemptedRef.current === gameAnalysis ||
        !(gameData?.trainingSaveRequested || isPersonalTrainingReview(trainingAccounts, gameData))) return;
    autoSaveAttemptedRef.current = gameAnalysis;
    saveToTraining(gameData, puzzleQueue, gameAnalysis, user.uid, true);
  }, [user, membershipActive, userDocLoading, hasFullReview, puzzleQueue, gameAnalysis, gameData, saveToTraining, trainingAccounts]);

  useEffect(() => {
    if (!active || !user?.uid || userDocLoading || !hasFullReview ||
        (weaknessReviewSavedRef.current?.uid === user.uid && weaknessReviewSavedRef.current?.analysis === gameAnalysis)) return;
    try {
      if (recordReviewedWeakness(window.localStorage, user.uid, trainingAccounts, gameData)) {
        weaknessReviewSavedRef.current = { uid: user.uid, analysis: gameAnalysis };
      }
    } catch (_) { /* A history write must never interrupt a game review. */ }
  }, [active, user, userDocLoading, hasFullReview, gameAnalysis, gameData, trainingAccounts]);

  const preserveGuestReview = () => {
    try {
      sessionStorage.setItem('chessdrills.guest_review', JSON.stringify({ pgn: gameData.pgn, orientation: gameData.orientation }));
    } catch (_) {}
  };
  useEffect(() => {
    if (!user || !active || hasLoadedGame) return;
    let pending;
    try {
      pending = JSON.parse(sessionStorage.getItem('chessdrills.guest_review') || 'null');
      if (!pending || pending.uid !== user.uid) return;
      sessionStorage.removeItem('chessdrills.guest_review');
    } catch (_) { return; }
    const parsed = parsePgn(pending.pgn, pending.orientation);
    if (parsed.ok) {
      setSource('pgn');
      // Returning from the explicit guest Save action, not an inferred training identity.
      parsed.trainingSaveRequested = true;
      resetReviewStateFromParsed(parsed, pending.pgn, pending.orientation);
      queueAutoReview();
    }
  }, [user, active, hasLoadedGame, resetReviewStateFromParsed, queueAutoReview]);

  const completedPilotKeyRef = useRef(null);
  useEffect(() => {
    if (!active || !user?.uid || !lichessPilotEnabled()) return;
    const id = new URLSearchParams(location.search).get('onlineGame');
    if (!id) { completedPilotKeyRef.current = null; return; }
    const key = user.uid + ':' + id;
    if (completedPilotKeyRef.current === key) return;
    completedPilotKeyRef.current = key;
    const completed = readCompletedPilotReview(user.uid, id);
    const parsed = completed && parsePgn(completed.pgn, completed.color);
    if (!parsed?.ok || parsed.moves.length !== completed.ply || parsed.headers.Site !== "https://lichess.org/" + id || parsed.result === "*") {
      setSidebarMode('load');
      setPackBuilderOpen(false);
      setRemoteError('The completed online game is unavailable. Import it from Lichess.');
      setStatusMessage('The completed online game is unavailable.');
      return;
    }
    parsed.searchedPlayerSide = completed.color;
    parsed.trainingAccount = { source: 'lichess', username: completed.username.toLowerCase(), side: completed.color };
    if (completed.weaknessGame) parsed.weaknessGame = completed.weaknessGame;
    parsed.fairPlayImport = { sourceType: 'lichess', id, rated: completed.rated };
    parsed.onlinePilot = true;
    unstable_batchedUpdates(() => {
      setSource('lichess');
      setSelectedRemoteGameId(id);
      setRemoteUsername(completed.username);
      setPackBuilderOpen(false);
      setOptionsOpen(false);
      resetReviewStateFromParsed(parsed, completed.pgn, completed.color);
      onlineReviewStartPendingRef.current = true;
      setCurrentPly(parsed.moves.length);
      const preview = takeFinishedPreview(completed.pgn, completed.color, completed.uid);
      if (preview) {
        setGameData({ ...parsed, orientation: completed.color, moves: preview.moves });
        setGameAnalysis(preview.analysis);
        setGameProgress(100);
        setEngineState('ready');
        setStatusMessage('Full review finished.');
      } else queueAutoReview();
    });
  }, [active, user, location.search, resetReviewStateFromParsed, queueAutoReview]);

  const handleLoadPgn = useCallback(async () => {
    const parsed = parsePgn(pgnText, orientation);
    if (!parsed.ok) {
      setPgnImportError(parsed.error || 'Could not parse that PGN.');
      return;
    }
    setPgnImportError('');
    if (!await authorizeReview(parsed)) return;
    resetReviewStateFromParsed(parsed, pgnText, orientation);
    queueAutoReview();
  }, [authorizeReview, orientation, pgnText, queueAutoReview, resetReviewStateFromParsed]);

  const handleUseSample = useCallback(async () => {
    const parsed = parsePgn(SAMPLE_PGN, 'white');
    if (parsed.ok) {
      if (!await authorizeReview(parsed)) return;
      resetReviewStateFromParsed(parsed, SAMPLE_PGN, 'white');
      setEngineError('');
      setSource('pgn');
      queueAutoReview();
    }
  }, [authorizeReview, queueAutoReview, resetReviewStateFromParsed]);

  const handleUpload = useCallback((event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const text = String(reader.result || '');
      const parsed = parsePgn(text, orientation);
      if (!parsed.ok) {
        setPgnImportError(parsed.error || 'Could not parse that file.');
        setSource('pgn');
        return;
      }
      setPgnImportError('');
      if (!await authorizeReview(parsed)) return;
      resetReviewStateFromParsed(parsed, text, orientation);
      setStatusMessage(`${file.name} loaded.`);
      setSource('pgn');
      queueAutoReview();
    };
    reader.readAsText(file);
    event.target.value = '';
  }, [authorizeReview, orientation, queueAutoReview, resetReviewStateFromParsed]);

  const handleCopyPgn = useCallback(async () => {
    if (!gameData || !gameData.pgn) return;
    try {
      await navigator.clipboard.writeText(gameData.pgn);
      if (!isMountedRef.current) return;
      setCopied(true);
      if (copiedTimerRef.current) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        if (!isMountedRef.current) return;
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1400);
    } catch (_) {}
  }, [gameData]);

  const handleLoadRemoteGames = useCallback(async () => {
    if (!isMountedRef.current || remoteSelectionRef.current) return;
    const username = remoteUsername.trim();
    if (!username) {
      setRemoteError('Enter a username first.');
      setRemoteGames([]);
      return;
    }

    const requestKey = `${source}|${username.toLowerCase()}`;
    const sameLookup = remoteAutoLoadKeyRef.current === requestKey;
    if (remoteAbortRef.current && sameLookup) return;
    if (remoteAbortRef.current) {
      try { remoteAbortRef.current.abort(); } catch (_) {}
    }
    const controller = new window.AbortController();
    remoteAbortRef.current = controller;

    remoteAutoLoadKeyRef.current = requestKey;
    setRemoteLoading(true);
    setRemoteError('');
    if (!sameLookup) {
      remoteLastLoadedAtRef.current = null;
      remoteLookupSettledRef.current = false;
      setRemoteGames([]);
      setSelectedRemoteGameId('');
    }

    try {
      const publishGames = (games) => {
        if (!isMountedRef.current || controller.signal.aborted || remoteAbortRef.current !== controller) return;
        // Keep the known list visible during a refresh without replacing newer
        // games with a partial older archive if the latest request fails.
        setRemoteGames(previous => {
          if (!sameLookup) return games;
          const merged = new Map(previous.map(game => [game.id, game]));
          for (const game of games) merged.set(game.id, game);
          return Array.from(merged.values())
            .sort((a, b) => b.playedAt - a.playedAt).slice(0, RECENT_PACK_GAME_LIMIT);
        });
      };
      const games = source === 'lichess'
        ? await getLichessUserRecentGames(username, controller.signal)
        : await getChessComUserRecentGames(username, controller.signal, publishGames);
      if (!isMountedRef.current || controller.signal.aborted || remoteAbortRef.current !== controller) return;
      remoteLastLoadedAtRef.current = Date.now();
      setRemoteGames(games);
      if (!games.length) {
        setRemoteError(`No recent ${source === 'lichess' ? 'Lichess' : 'Chess.com'} games were found.`);
      }
    } catch (_) {
      if (!isMountedRef.current || controller.signal.aborted || remoteAbortRef.current !== controller) return;
      remoteLastLoadedAtRef.current = null;
      setRemoteError(`Could not load games from ${source === 'lichess' ? 'Lichess' : 'Chess.com'}.`);
    } finally {
      if (remoteAbortRef.current === controller) {
        remoteAbortRef.current = null;
        remoteLookupSettledRef.current = true;
        if (isMountedRef.current) setRemoteLoading(false);
      }
    }
  }, [remoteUsername, source]);

  useEffect(() => {
    const username = remoteUsername.trim();
    const nextKey = `${source}|${username.toLowerCase()}`;
    const sameLookup = remoteAutoLoadKeyRef.current === nextKey;
    if (!sameLookup) {
      // Invalidate the old lookup before the debounce so it cannot publish stale
      // games or clear the next lookup's loading indicator.
      if (remoteAbortRef.current) {
        try { remoteAbortRef.current.abort(); } catch (_) {}
        remoteAbortRef.current = null;
      }
      remoteAutoLoadKeyRef.current = '';
      remoteLastLoadedAtRef.current = null;
      remoteLookupSettledRef.current = false;
      setRemoteError('');
      setRemoteGames([]);
      setSelectedRemoteGameId('');
      setRemoteLoading(Boolean(active && shouldShowLoadView && username.length >= 2 && source !== 'pgn'));
    }

    if (!active || !shouldShowLoadView || username.length < 2 || source === 'pgn') return undefined;

    const refreshIfStale = () => {
      // The full-history scan owns its requests and workers until it finishes.
      if (!isMountedRef.current || remoteAbortRef.current || remoteSelectionRef.current || remoteFairPlayScanningRef.current) return;
      const loadedAt = remoteLastLoadedAtRef.current;
      if (remoteAutoLoadKeyRef.current !== nextKey || loadedAt === null || Date.now() - loadedAt >= RECENT_GAMES_FRESH_MS) {
        handleLoadRemoteGames();
      }
    };

    // Preserve the typing debounce, but revalidate an existing lookup as soon
    // as the import view is revisited or the browser regains focus.
    let debouncePending = !sameLookup;
    const timerId = window.setTimeout(() => {
      debouncePending = false;
      refreshIfStale();
    }, sameLookup ? 0 : 600);
    const refreshOnFocus = () => {
      if (!debouncePending && document.visibilityState !== 'hidden') refreshIfStale();
    };
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshOnFocus);

    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshOnFocus);
    };
  }, [active, handleLoadRemoteGames, remoteUsername, shouldShowLoadView, source]);

  const handleSelectRemoteGame = useCallback(async (game, focusPly) => {
    if (remoteSelectionRef.current) return;
    remoteSelectionRef.current = true;
    setOpeningRemoteGameId(game.id);
    setSelectedRemoteGameId(game.id);
    setRemoteError('');
    setAccessMessage('');
    try {
      // Yield so React can render the pending state before parsing and checking access.
      await waitMs(0);
      const username = remoteUsername.trim().toLowerCase();
      const nextOrientation = getGameSideForUsername(game, username);
      const parsed = parsePgn(game.pgn, nextOrientation);
      if (!parsed.ok) {
        setRemoteError(parsed.error || 'Could not parse that game.');
        return;
      }
      if (!await authorizeReview(parsed) || !isMountedRef.current) return;
      parsed.importedRatings = { white: game.white?.rating, black: game.black?.rating };
      if (game[nextOrientation]?.name?.trim().toLowerCase() === username) {
        parsed.searchedPlayerSide = nextOrientation;
        parsed.trainingAccount = { source: game.sourceType, username, side: nextOrientation };
        parsed.weaknessGame = {
          id: game.id, sourceType: game.sourceType, playedAt: game.playedAt,
          speedClass: game.speedClass, isRated: game.isRated, white: game.white, black: game.black
        };
      }
      parsed.fairPlayImport = { sourceType: game.sourceType, id: game.id, rated: game.rated };
      unstable_batchedUpdates(() => {
        resetReviewStateFromParsed(parsed, game.pgn, nextOrientation);
        if (Number.isInteger(focusPly) && focusPly > 0 && focusPly <= parsed.moves.length) setCurrentPly(focusPly);
        queueAutoReview();
      });
    } catch (_) {
      if (isMountedRef.current) setRemoteError('Could not open that game. Please try again.');
    } finally {
      remoteSelectionRef.current = false;
      if (isMountedRef.current) setOpeningRemoteGameId('');
    }
  }, [authorizeReview, queueAutoReview, remoteUsername, resetReviewStateFromParsed]);

  const handleBuildPersonalPack = async (event, threatOnly = false, focusCategory = null) => {
    if (packBuilding) return;
    const username = remoteUsername.trim();
    if (!username) {
      setRemoteError('Enter a username first.');
      return;
    }

    const selectedGames = remoteGames
      .filter((game) => matchesPackFilters(game, username, packSideFilter, packSpeedFilter, packRatingFilter))
      .slice(0, packBatchSize);
    const prioritizedGames = selectedGames
      .slice()
      .sort((a, b) => (a.movesNb || 0) - (b.movesNb || 0));

    if (!selectedGames.length) {
      setStatusMessage('No recent games matched the current pack filters.');
      setPackSummary(null);
      setPackPuzzles([]);
      return;
    }

    const importGeneration = runRequestRef.current;
    if (!await authorizeReview(null, threatOnly ? 'review' : 'pack') || importGeneration !== runRequestRef.current || !isMountedRef.current) return;
    setThreatSession(null);
    runRequestRef.current += 1;
    const requestId = runRequestRef.current;

    setEngineError('');
    setPackBuilding(true);
    setPackProgress({ current: 0, total: selectedGames.length, label: '' });
    setPackSummary(null);
    setPackPuzzles([]);
    setPuzzleResults({});
    setPuzzleIndex(0);
    setPuzzleFen('start');
    setPuzzleStatus('idle');
    setPuzzleHintOpen(false);
    setPuzzleShowSolution(false);
    clearPuzzleSelection();
    if (threatOnly || sidebarMode !== 'puzzles') {
      setSidebarMode('load');
    }
    setEngineState('analyzing');
    setStatusMessage(threatOnly ? `Finding training positions in ${selectedGames.length} games...` : `Building Mistake Pack from ${selectedGames.length} games...`);

    let scanHandle = null;
    const isCurrent = () => isMountedRef.current && requestId === runRequestRef.current;
    const isOwnScan = () => {
      const identity = trainingIdentityRef.current;
      return user?.uid && identity.uid === user.uid && !identity.loading &&
        isTrainingAccount(identity.accounts, source, username);
    };
    try {
      // Keep the scan independent of the interactive puzzle evaluator.
      scanHandle = await startEngineWorker(multiPv);
      if (!isCurrent()) return;
      const evaluatePackFen = async (fen, options) => {
        if (!isCurrent()) throw new Error('pack cancelled');
        const key = getEvaluationCacheKey(fen, options.depth, options.multiPv, options.searchMoves);
        const cached = cacheRef.current.get(key);
        if (cached) return cached;
        // Terminal positions use the existing cache/terminal handling without a search.
        if (getWhoIsCheckmated(fen) || getIsStalemate(fen)) return evaluateFen(fen, options);
        const result = await evaluateOnReviewHandle(scanHandle, fen, { ...options, isCurrent });
        if (!result || !isCurrent()) throw new Error('pack cancelled');
        if (!result.lines.length) throw new Error('empty pack evaluation');
        cacheRef.current.set(key, result);
        return result;
      };
      const analyzedGames = [];
      const threatScanCache = new WeakMap();
      const scannedAccount = { source, username };
      let revealedSeedQueue = false;
      let visiblePackQueue = [];
      let visibleThreatQueue = [];
      let scanSaveQueue = Promise.resolve();
      const scanSaveBudget = { remaining: 12 };

      for (let gameIndex = 0; gameIndex < prioritizedGames.length; gameIndex += 1) {
        if (!isCurrent()) {
          return;
        }

        const remoteGame = prioritizedGames[gameIndex];
        const nextOrientation = getGameSideForUsername(remoteGame, username);
        const parsed = parsePgn(remoteGame.pgn, nextOrientation);

        setPackProgress({
          current: gameIndex + 1,
          total: selectedGames.length,
          label: `${remoteGame.white.name} vs ${remoteGame.black.name}`,
        });

        if (!parsed.ok || !parsed.positions || !parsed.positions.length) {
          continue;
        }

        const evaluationIndexes = getPackEvaluationIndexes(parsed);
        if (!evaluationIndexes.length) {
          continue;
        }

        const evaluatedPositions = new Array(parsed.positions.length);
        for (let i = 0; i < evaluationIndexes.length; i += 1) {
          if (!isCurrent()) {
            return;
          }

          const positionIndex = evaluationIndexes[i];
          const position = parsed.positions[positionIndex];
          if (!position) {
            continue;
          }

          const result = await evaluatePackFen(position.fen, {
            depth,
            multiPv,
            requestId,
          });
          evaluatedPositions[positionIndex] = result;
        }

        const enrichedMoves = await classifyEvaluatedGame(parsed.moves, evaluatedPositions, {
          depth, multiPv, evaluateFen: evaluatePackFen, requestId,
          isCurrent,
        });
        if (!enrichedMoves || !isCurrent()) return;
        const analyzedGame = {
          sourceGame: remoteGame,
          gameData: {
            ...parsed,
            moves: enrichedMoves,
          },
        };
        analyzedGames.push(analyzedGame);
        // Keep completed games even if the player leaves before the full scan finishes.
        if (isOwnScan() && remoteGame.sourceType === source && remoteGame[nextOrientation]?.name?.trim().toLowerCase() === username.toLowerCase()) {
          const completed = buildThreatSession([analyzedGame], threatScanCache);
          try { saveWeaknessHistory(window.localStorage, user.uid, source, username, completed.gameResults); } catch (_) { /* Storage may be blocked. */ }
          if (threatOnly && membershipActive && !userDocLoading && scanSaveBudget.remaining > 0) {
            try {
            const conversion = buildThreatSession([analyzedGame], threatScanCache, 'conversion');
            const review = buildWeaknessScanReview(analyzedGame.gameData,
              { puzzles: [...conversion.puzzles, ...completed.puzzles] }, depth, multiPv, Math.min(3, scanSaveBudget.remaining));
            if (review.items.length) {
              scanSaveBudget.remaining -= review.items.length;
              const uid = user.uid;
              scanSaveQueue = scanSaveQueue.then(async () => {
                if (auth.currentUser?.uid !== uid || !isOwnScan()) return;
                const result = await trainingRequest({ action: 'save_review', review });
                if (result.added > 0) window.dispatchEvent(new CustomEvent(TRAINING_POSITIONS_ADDED, { detail: uid }));
                if (result.itemLimitReached) scanSaveBudget.remaining = 0;
              }).catch(error => {
                if (['functions/resource-exhausted', 'functions/permission-denied'].includes(error.code)) scanSaveBudget.remaining = 0;
              });
            }
            } catch (_) { /* Optional training collection must not interrupt the scan. */ }
          }
        }


        if (threatOnly) {
          const partialSession = buildThreatSession(analyzedGames, threatScanCache, threatOnly ? focusCategory : null);
          // Append only: keep existing puzzle objects so the active replay and answer never reset.
          const seen = new Set(visibleThreatQueue.map((puzzle) => puzzle.id));
          visibleThreatQueue = [...visibleThreatQueue, ...partialSession.puzzles.filter((puzzle) => !seen.has(puzzle.id))];
          const nextThreatQueue = visibleThreatQueue;
          const shouldRevealThreatQueue = !revealedSeedQueue && nextThreatQueue.length > 0;
          if (shouldRevealThreatQueue) revealedSeedQueue = true;
          unstable_batchedUpdates(() => {
            setThreatSession({ ...partialSession, scannedAccount, puzzles: nextThreatQueue });
            if (shouldRevealThreatQueue) {
              setTrainingSource('threat');
              setSidebarMode('puzzles');
            }
            setStatusMessage(`${nextThreatQueue.length} puzzles ready.`);
          });
          await waitForNextPaint();
          continue;
        }
        const partialPack = buildPersonalPack(analyzedGames);
        const partialSummary = {
          gamesRequested: selectedGames.length,
          gamesAnalyzed: analyzedGames.length,
          puzzles: partialPack.puzzles.length,
          themes: partialPack.themes,
          topOpenings: partialPack.topOpenings,
          candidateCount: partialPack.candidateCount,
        };

        setPackSummary(partialSummary);

        if (!revealedSeedQueue && partialPack.puzzles.length) {
          visiblePackQueue = partialPack.puzzles.slice(0, PACK_SEED_PUZZLES);
          setPackPuzzles(visiblePackQueue);
          setTrainingSource('pack');
          setSidebarMode('puzzles');
          setStatusMessage(visiblePackQueue.length > 1 ? `${visiblePackQueue.length} puzzles ready.` : '1 puzzle ready.');
          revealedSeedQueue = true;
          await waitForNextPaint();
          continue;
        }

        if (revealedSeedQueue) {
          const nextVisibleQueue = mergePackPuzzleQueue(visiblePackQueue, partialPack.puzzles);
          if (nextVisibleQueue.length !== visiblePackQueue.length) {
            visiblePackQueue = nextVisibleQueue;
            setPackPuzzles((previous) => {
              const merged = mergePackPuzzleQueue(previous, partialPack.puzzles);
              return merged.length === previous.length ? previous : merged;
            });
            setStatusMessage(`${visiblePackQueue.length} puzzles ready.`);
            await waitForNextPaint();
          }
        }
      }

      if (!isCurrent()) {
        return;
      }

      if (!analyzedGames.length) {
        setPackSummary({
          gamesRequested: selectedGames.length,
          gamesAnalyzed: 0,
          puzzles: 0,
          themes: [],
          topOpenings: [],
          candidateCount: 0,
        });
        setTrainingSource(threatOnly ? 'threat' : 'pack');
        setSidebarMode('puzzles');
        setEngineState('ready');
        setStatusMessage('No analyzable games were found for this pack.');
        return;
      }

      const session = buildThreatSession(analyzedGames, threatScanCache, threatOnly ? focusCategory : null);
      setThreatSession({ ...session, scannedAccount, puzzles: threatOnly ? visibleThreatQueue : session.puzzles });
      // Completed games have already been saved incrementally above.
      if (threatOnly) {
        if (!revealedSeedQueue) {
          setTrainingSource('threat');
          setSidebarMode('puzzles');
        }
        setEngineState('ready');
        setStatusMessage(visibleThreatQueue.length ? 'Weakness training ready.' : 'No matching training positions found.');
        return;
      }
      const finalPack = buildPersonalPack(analyzedGames);
      const finalQueue = revealedSeedQueue
        ? mergePackPuzzleQueue(visiblePackQueue, finalPack.puzzles)
        : finalPack.puzzles;

      setPackPuzzles(finalQueue);
      setPackSummary({
        gamesRequested: selectedGames.length,
        gamesAnalyzed: analyzedGames.length,
        puzzles: finalQueue.length,
        themes: finalPack.themes,
        topOpenings: finalPack.topOpenings,
        candidateCount: finalPack.candidateCount,
      });
      if (!revealedSeedQueue) { setTrainingSource('pack'); setSidebarMode('puzzles'); }
      setEngineState('ready');
      setStatusMessage(finalQueue.length ? `Mistake Pack ready with ${finalQueue.length} puzzles.` : 'No strong puzzle spots found.');
    } catch (_) {
      if (!isCurrent()) {
        return;
      }
      setEngineState('error');
      setEngineError('Personal pack analysis failed.');
      setStatusMessage('Personal pack analysis failed.');
    } finally {
      if (scanHandle) disposeReviewWorkerHandle(scanHandle);
      if (isCurrent()) {
        setPackBuilding(false);
        setPackProgress({ current: 0, total: 0, label: '' });
      }
    }
  };

  const ensurePlayEngine = useCallback(() => {
    if (playEnginePromiseRef.current) return playEnginePromiseRef.current;
    // Play only needs one line. Keep it independent of review searches and settings.
    const pending = startEngineWorker(1).catch((error) => {
      if (playEnginePromiseRef.current === pending) playEnginePromiseRef.current = null;
      throw error;
    });
    playEnginePromiseRef.current = pending;
    return pending;
  }, [startEngineWorker]);

  const getBestMoveForCurrentPosition = useCallback(async (fen, movetime) => {
    const pending = ensurePlayEngine();
    const engine = await pending;
    let results;
    try {
      results = await sendCommandsToWorker(
        engine,
        [`position fen ${fen}`, `go movetime ${movetime}`],
        'bestmove',
        null,
        Math.max(8000, movetime + 6000)
      );
    } catch (error) {
      if (playEnginePromiseRef.current === pending) closePlayEngine();
      throw error;
    }

    const bestLine = String(results.find((line) => String(line).startsWith('bestmove')) || '');
    const move = getResultProperty(bestLine, 'bestmove');
    if (!move || move === '(none)') {
      throw new Error('No best move returned.');
    }
    return move;
  }, [closePlayEngine, ensurePlayEngine]);

  const syncPlayState = useCallback((statusText, moveOverride) => {
    setPlayFen(playGameRef.current.fen());
    setPlayMoveHistory(playGameRef.current.history({ verbose: true }));
    if (moveOverride) {
      setPlayLastMove({ from: moveOverride.from, to: moveOverride.to });
    }
    const game = playGameRef.current;
    if (game.in_checkmate()) {
      const winner = game.turn() === 'w' ? 'Black' : 'White';
      setPlayResult(`${winner} wins by checkmate.`);
      setPlayStatus(`${winner} wins by checkmate.`);
      return;
    }
    if (game.in_draw() || game.in_stalemate() || game.in_threefold_repetition()) {
      setPlayResult('Game drawn.');
      setPlayStatus('Game drawn.');
      return;
    }
    setPlayResult('');
    setPlayStatus(statusText);
  }, []);

  const landPlayMove = useCallback(async (game, move, status, sound, animate) => {
    const motion = animate ? startPieceMotion(playBoardRef.current, move, { beforeCommit: true }) : null;
    if (motion) playPieceMotionRef.current = motion;
    try {
      if (motion) await motion.finished;
      if (!isMountedRef.current || playGameRef.current !== game) return false;
      if (!game.game_over()) playSfx(game.in_check() ? 'check' : move.promotion ? 'promote' : isCaptureLike(move) ? 'capture' : sound, true);
      unstable_batchedUpdates(() => syncPlayState(status, move));
      return true;
    } finally {
      if (motion) {
        motion.cancel();
        if (playPieceMotionRef.current === motion) playPieceMotionRef.current = null;
      }
    }
  }, [playSfx, syncPlayState]);

  const makeEngineMove = useCallback(async (scenarioOverride, sideOverride, openingOverride, afterPlayerMove = false) => {
    const game = playGameRef.current;
    if (game.game_over()) return;

    setPlayThinking(true);
    setPlayStatus('Engine thinking…');

    try {
      const scenario = typeof scenarioOverride === 'string' ? scenarioOverride : activePlayScenario;
      const openingKey = typeof openingOverride === 'string' ? openingOverride : activePlayOpeningKey;
      const scriptedMove = openingKey
        ? getAggressiveRepertoireReply(scenario, openingKey, game.history(), game.fen()) || getRepertoireReply(openingKey, game.history(), game.fen(), scenario)
        : getScenarioReply(scenario, game.history(), sideOverride || playOrientation, game.fen());
      if (scriptedMove && afterPlayerMove) await waitMs(SCRIPTED_PLAY_REPLY_DELAY_MS);
      const bestMove = scriptedMove || await getBestMoveForCurrentPosition(game.fen(), playTimeMs);
      if (!isMountedRef.current || playGameRef.current !== game) return;
      const applied = scriptedMove ? game.move(scriptedMove) : game.move(uciToMoveObject(bestMove));
      if (!applied) {
        throw new Error('Engine move was illegal.');
      }
      await landPlayMove(game, applied, 'Your move.', 'moveOpponent', true);
    } catch (_) {
      if (isMountedRef.current && playGameRef.current === game) {
        setEngineError('Engine move failed.');
        setPlayStatus('Engine move failed.');
      }
    } finally {
      if (isMountedRef.current && playGameRef.current === game) setPlayThinking(false);
    }
  }, [activePlayOpeningKey, activePlayScenario, getBestMoveForCurrentPosition, landPlayMove, playOrientation, playTimeMs]);

  const startPlayGame = useCallback(async (side, openingOverride, scenarioOverride, positionFen = null, priorMove = null) => {
    if (!positionFen) await handleStop();
    const nextGame = positionFen ? new Chess(positionFen) : new Chess();
    const selectedOpening = OPENING_CATALOG.find((item) => item.key === (typeof openingOverride === 'string' ? openingOverride : playOpeningKey));
    const requestedScenario = typeof scenarioOverride === 'string' ? scenarioOverride : playScenario;
    const selectedScenario = selectedOpening && !supportsOpeningAttack(requestedScenario, selectedOpening.key) ? 'normal' : requestedScenario;
    if (selectedOpening && (selectedOpening.playerColor || (selectedOpening.orientation === 'black' ? 'b' : 'w')) !== (side === 'white' ? 'w' : 'b')) {
      setEngineError('Choose the matching side for your opening.');
      return;
    }
    const setupMoves = selectedOpening ? [] : getScenarioStartMoves(selectedScenario, side);
    // Black repertoires already contain White's first move. Apply that move
    // before displaying the game, rather than waiting for a worker response.
    if (selectedOpening && side === 'black') {
      const firstReply = getAggressiveRepertoireReply(selectedScenario, selectedOpening.key, [], nextGame.fen())
        || getRepertoireReply(selectedOpening.key, [], nextGame.fen(), selectedScenario);
      if (firstReply && !nextGame.move(firstReply)) {
        setEngineError('Could not start the selected opening.');
        return;
      }
    }
    for (const san of setupMoves) {
      if (!nextGame.move(san)) {
        setEngineError('Training position could not be loaded.');
        return;
      }
    }
    const computerMovesFirst = side === 'black' && !positionFen && !nextGame.history().length;
    if (!computerMovesFirst && nextGame.turn() !== (side === 'white' ? 'w' : 'b')) {
      setEngineError('Training position has the wrong side to move.');
      return;
    }
    playGameRef.current = nextGame;
    if (playPieceMotionRef.current) playPieceMotionRef.current.cancel();
    playPieceMotionRef.current = null;
    setPlayOrientation(side);
    setPlayPremove(null);
    setPlayViewedPly(null);
    setPlayStartFen(positionFen);
    setPlayHintSquare(null);
    setPlayLastMove(priorMove);
    clearPlaySelection();
    clearPlayDragState();
    setPlayThinking(false);
    setPlayResult('');
    setPlayResultDismissed(false);
    playedResultSound.current = null;
    setPlayStatus('Starting game...');
    setActivePlayScenario(selectedScenario);
    setActivePlayOpeningKey(selectedOpening ? selectedOpening.key : '');
    setPlayStarted(true);
    setSidebarMode('play');
    playSfx('gameStart', true);
    syncPlayState(positionFen ? 'Your move. Convert the advantage.' : nextGame.turn() === 'b' && side === 'black' ? 'Your move.' : setupMoves.length ? 'Training position ready. Your move.' : (side === 'black' ? 'Engine to move first…' : 'Your move.'));

    if (computerMovesFirst) {
      await makeEngineMove(selectedScenario, side, selectedOpening ? selectedOpening.key : '');
    }
  }, [clearPlayDragState, clearPlaySelection, handleStop, makeEngineMove, playOpeningKey, playScenario, syncPlayState, playSfx]);

  const computerOutcome = playResult === 'Game drawn.' ? 'draw' : playResult === 'You resigned.' ? 'loss' :
    playResult ? (playResult.startsWith(playOrientation === 'white' ? 'White wins' : 'Black wins') ? 'win' : 'loss') : null;
  const computerPlayerName = userDoc?.username || user?.displayName || 'You';
  const computerPlayerUid = user?.uid;
  const computerReview = useMemo(() => {
    if (!playStarted || playStartFen || !computerOutcome || !playMoveHistory.length) return null;
    const game = new Chess();
    for (const move of playMoveHistory) if (!game.move(move.san)) return null;
    const ownName = String(computerPlayerName).replace(/["\\\r\n]/g, '').slice(0, 80);
    const winner = computerOutcome === 'win' ? playOrientation : playOrientation === 'white' ? 'black' : 'white';
    const result = computerOutcome === 'draw' ? '1/2-1/2' : winner === 'white' ? '1-0' : '0-1';
    game.header('Event', 'ChessDrills computer game', 'White', playOrientation === 'white' ? ownName : 'Computer',
      'Black', playOrientation === 'black' ? ownName : 'Computer', 'Result', result);
    return { pgn: game.pgn(), color: playOrientation, ply: playMoveHistory.length, uid: computerPlayerUid };
  }, [playStarted, playStartFen, computerOutcome, playMoveHistory, playOrientation, computerPlayerUid, computerPlayerName]);
  useEffect(() => {
    if (!active || !isPlayMode || !playStarted || !computerOutcome || playedResultSound.current === playGameRef.current) return;
    playedResultSound.current = playGameRef.current;
    playSfx(computerOutcome === 'draw' ? 'gameDraw' : 'gameEnd', true);
  }, [active, isPlayMode, playStarted, computerOutcome, playSfx]);
  const openComputerReview = () => {
    if (!computerReview) return;
    const parsed = parsePgn(computerReview.pgn, computerReview.color);
    if (!parsed.ok) return;
    parsed.searchedPlayerSide = computerReview.color;
    parsed.postGameReview = true;
    const preview = takeFinishedPreview(computerReview.pgn, computerReview.color, computerReview.uid);
    closeEngineBoard();
    setSource('pgn');
    setSelectedRemoteGameId('');
    resetReviewStateFromParsed(parsed, computerReview.pgn, computerReview.color);
    onlineReviewStartPendingRef.current = true;
    setCurrentPly(parsed.moves.length);
    if (preview) {
      setGameData({ ...parsed, moves: preview.moves });
      setGameAnalysis(preview.analysis);
      setGameProgress(100);
      setEngineState('ready');
      setStatusMessage('Full review finished.');
    } else queueAutoReview();
  };

  const startConversion = useCallback((position) => {
    if (!position || playThinking) return;
    playConversionRef.current = position;
    startPlayGame(position.color === 'b' ? 'black' : 'white', '', 'normal', position.fen, position.lastMove);
  }, [playThinking, startPlayGame]);

  const toggleConversionHint = useCallback(async () => {
    if (!playStartFen || !playStarted || playThinking || playResult) return;
    if (playHintSquare) {
      setPlayHintSquare(null);
      return;
    }

    const game = playGameRef.current;
    setPlayThinking(true);
    try {
      const move = await getBestMoveForCurrentPosition(game.fen(), playTimeMs);
      if (isMountedRef.current && playGameRef.current === game) setPlayHintSquare(move.slice(0, 2));
    } catch (_) {
      if (isMountedRef.current && playGameRef.current === game) setPlayStatus('Hint unavailable. Try again.');
    } finally {
      if (isMountedRef.current && playGameRef.current === game) setPlayThinking(false);
    }
  }, [getBestMoveForCurrentPosition, playHintSquare, playResult, playStarted, playStartFen, playThinking, playTimeMs]);

  const handlePlayDrop = useCallback(async ({ sourceSquare, targetSquare }, fromClick = false) => {
    if (playResult || playViewedPly !== null) return;
    // Returning a piece or releasing it outside the board cancels the drag.
    if (!sourceSquare || sourceSquare === targetSquare || typeof targetSquare !== 'string' || !/^[a-h][1-8]$/.test(targetSquare)) {
      clearPlaySelection();
      clearPlayDragState();
      return;
    }
    const displayed = playFen === 'start' ? new Chess() : new Chess(playFen);
    const color = playOrientation[0];
    if (displayed.turn() !== color) {
      const options = premoveChoices(displayed, color, sourceSquare, targetSquare);
      const choice = options.find(uci => uci.length === 4 || uci[4] === 'q');
      if (choice) { setPlayPremove(choice); playSfx('premove', true); }
      clearPlaySelection(); clearPlayDragState();
      return;
    }
    if (playThinking || playPieceMotionRef.current) return;
    setPlayPremove(null);
    clearPlaySelection();
    clearPlayDragState();
    const game = playGameRef.current;
    const playerTurn = playOrientation === 'white' ? 'w' : 'b';
    if (game.turn() !== playerTurn) return;

    const move = game.move({
      from: sourceSquare,
      to: targetSquare,
      promotion: 'q',
    });

    if (!move) {
      playSfx('illegal');
      return;
    }

    setPlayHintSquare(null);
    setPlayThinking(true);
    if (!await landPlayMove(game, move, 'Engine thinking…', 'moveSelf', fromClick)) return;
    if (game.game_over()) {
      setPlayThinking(false);
      return;
    }
    await makeEngineMove(undefined, undefined, undefined, true);
  }, [clearPlayDragState, clearPlaySelection, landPlayMove, makeEngineMove, playOrientation, playResult, playSfx, playThinking, playFen, playViewedPly]);

  const handlePlaySquareClick = useCallback((square) => {
    if (playResult || playViewedPly !== null) return;

    const game = playFen === "start" ? new Chess() : new Chess(playFen);
    const playerTurn = playOrientation === 'white' ? 'w' : 'b';
    const ownTurn = game.turn() === playerTurn;
    const targets = from => ownTurn ? getLegalTargetsForFen(game.fen(), from) : Array.from('abcdefgh', file => Array.from('12345678', rank => file + rank)).flat().filter(to => premoveChoices(game, playerTurn, from, to).length);
    const piece = game.get(square);

    if (!playSelectedSquare) {
      if (!piece || piece.color !== playerTurn) return;
      setPlaySelectedSquare(square);
      setPlayLegalTargets(targets(square));
      return;
    }

    if (square === playSelectedSquare) {
      clearPlaySelection();
      return;
    }

    if (!ownTurn && targets(playSelectedSquare).includes(square)) { handlePlayDrop({ sourceSquare: playSelectedSquare, targetSquare: square }, true); return; }
    if (piece && piece.color === playerTurn) {
      setPlaySelectedSquare(square);
      setPlayLegalTargets(targets(square));
      return;
    }

    handlePlayDrop({ sourceSquare: playSelectedSquare, targetSquare: square }, true);
  }, [clearPlaySelection, getLegalTargetsForFen, handlePlayDrop, playOrientation, playResult, playSelectedSquare, playFen, playViewedPly]);

  useEffect(() => {
    if (!playPremove) return;
    if (playResult || !playStarted || playViewedPly !== null) { setPlayPremove(null); return; }
    if (playThinking || playPieceMotionRef.current || playGameRef.current.turn() !== playOrientation[0]) return;
    const from = playPremove.slice(0, 2), to = playPremove.slice(2, 4);
    setPlayPremove(null);
    if (playGameRef.current.moves({ square: from, verbose: true }).some(move => move.to === to)) void handlePlayDrop({ sourceSquare: from, targetSquare: to }, true);
  }, [playPremove, playResult, playStarted, playThinking, playFen, playOrientation, playViewedPly, handlePlayDrop]);
  const cancelPlayPremove = useCallback(() => { setPlayPremove(null); clearPlaySelection(); }, [clearPlaySelection]);
  const navigatePlayHistory = useCallback((ply) => {
    if (playThinking || !playMoveHistory.length) return;
    const nextPly = Math.max(0, Math.min(playMoveHistory.length, ply));
    if (nextPly < playMoveHistory.length) cancelPlayPremove();
    setPlayViewedPly(nextPly === playMoveHistory.length ? null : nextPly);
  }, [cancelPlayPremove, playMoveHistory.length, playThinking]);
  useEffect(() => {
    if (!active || !isPlayMode || !playStarted) return undefined;
    const cancel = event => { if (event.key === 'Escape' && !['INPUT','TEXTAREA','SELECT'].includes(event.target?.tagName)) cancelPlayPremove(); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [active, isPlayMode, playStarted, cancelPlayPremove]);

  const goToPreviousPuzzle = useCallback(() => {
    if (!activePuzzleQueue.length || puzzleControlsBusy) return;
    setPuzzleIndex((value) => Math.max(0, value - 1));
  }, [activePuzzleQueue.length, puzzleControlsBusy]);

  const goToNextPuzzle = useCallback(() => {
    if (!activePuzzleQueue.length || puzzleControlsBusy) return;
    setPuzzleIndex((value) => Math.min(activePuzzleQueue.length - 1, value + 1));
  }, [activePuzzleQueue.length, puzzleControlsBusy]);

  const togglePuzzleHint = useCallback(() => {
    if (!puzzleHintAvailable) return;
    setPuzzleHintOpen((value) => !value);
  }, [puzzleHintAvailable]);

  const scannedAccount = threatSession?.scannedAccount;
  const practiceUserId = user?.uid;
  const recordHangingPractice = useCallback(() => {
    if (practiceUserId && scannedAccount) {
      const { source: platform, username } = scannedAccount;
      if (!userDocLoading && isTrainingAccount(trainingAccounts, platform, username)) {
        try { markWeaknessPractice(window.localStorage, practiceUserId, platform, username); } catch (_) { /* Storage may be blocked. */ }
      }
    }
  }, [practiceUserId, scannedAccount, trainingAccounts, userDocLoading]);

  const commitThreatAnswer = useCallback((uci) => {
    if (!currentPuzzle?.threat) return null;
    const game = new Chess(currentPuzzle.beforeFen);
    const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    if (!move) return null;
    setThreatAnswerState({ puzzle: currentPuzzle, move, fen: game.fen() });
    return move;
  }, [currentPuzzle]);

  const handleRevealPuzzleSolution = useCallback(() => {
    if (!currentPuzzle || puzzleControlsBusy || threatReplayBusy || puzzleStatus === 'solved' || (currentPuzzle.threat && puzzleStatus === 'revealed') || explanationActive) return;

    clearPuzzleSelection();
    setPuzzleFen(currentPuzzle.beforeFen);
    setPuzzleShowSolution(true);
    setPuzzleHintOpen(false);
    if (currentPuzzle.threat) {
      commitThreatAnswer(currentPuzzle.threat.capture);
      setPuzzleStatus('revealed');
      setPuzzleOutcome(currentPuzzle.id, 'failed');
      setPuzzleFeedback(`Solution: ${currentPuzzle.threat.captureSan}`);
      setPuzzleLesson(describePracticeMove(currentPuzzle.beforeFen, currentPuzzle.threat.capture));
      return;
    }
    setPuzzleStatus('revealed');
    setPuzzleOutcome(currentPuzzle.id, 'failed');
    markPuzzleReviewed(currentPuzzle);
    setPuzzleFeedback(`Best move: ${currentPuzzle.bestSan}.`);
    setPuzzleLesson(describePracticeMove(currentPuzzle.beforeFen, currentPuzzle.bestMove));
  }, [clearPuzzleSelection, currentPuzzle, markPuzzleReviewed, setPuzzleOutcome, puzzleControlsBusy, threatReplayBusy, puzzleStatus, explanationActive, commitThreatAnswer]);

  const handlePuzzleDrop = useCallback(async ({ sourceSquare, targetSquare, piece }) => {
    if (!currentPuzzle || (currentPuzzle.threat && (threatReplayBusy || defenseReply || puzzleStatus === 'revealed')) || puzzleStatus === 'checking' || puzzleStatus === 'solved') {
      return;
    }

    clearPuzzleSelection();
    const game = new Chess(currentPuzzle.beforeFen);
    const shouldPromote = /P$/i.test(String(piece || '')) && (targetSquare[1] === '1' || targetSquare[1] === '8');
    let move = game.move({
      from: sourceSquare,
      to: targetSquare,
      promotion: shouldPromote ? 'q' : undefined,
    });

    if (!move) {
      playSfx('illegal');
      return;
    }

    if (currentPuzzle.threat) {
      const threat = currentPuzzle.threat;
      const isDefense = threat.kind === 'defense';
      let matingReply = isDefense ? findMateInOne(game) : null;
      // The board promotes to a queen by default. Allow a defensive underpromotion on the same square.
      if (matingReply && move.promotion) {
        for (const promotion of ['n', 'r', 'b', 'q']) {
          game.undo();
          move = game.move({ from: sourceSquare, to: targetSquare, promotion });
          matingReply = findMateInOne(game);
          if (!matingReply) break;
        }
      }
      // A hanging-piece exercise accepts the engine capture or another safe legal capture of the same target.
      const accepted = isDefense ? !matingReply : threat.kind ? threat.answers.includes(moveToUci(move)) : move.to === threat.target && Boolean(move.captured) && !game.moves({ verbose: true }).some(reply => reply.to === move.to && reply.captured);
      if (accepted) {
        commitThreatAnswer(moveToUci(move));
        if (!threat.kind) recordHangingPractice();
        setPuzzleStatus('solved');
        setPuzzleOutcome(currentPuzzle.id, 'solved');
        setPuzzleShowSolution(true);
        setPuzzleHintOpen(false);
        triggerPuzzleSolvedCelebration();
        setPuzzleFeedback('Correct.');
        setPuzzleLesson(describePracticeMove(currentPuzzle.beforeFen, moveToUci(move)));
      } else {
        setPuzzleStatus('failed');
        setPuzzleOutcome(currentPuzzle.id, 'failed');
        if (matingReply) {
          const fen = game.fen();
          game.move(matingReply);
          setThreatAnswerState({ puzzle: currentPuzzle, move, fen, reply: { move: matingReply, fen: game.fen() } });
          setPuzzleHintOpen(false);
          setPuzzleFeedback('Checkmate. Try again.');
        } else {
          setPuzzleFeedback('Try again.');
        }
      }
      return;
    }

    playSfx(/[+#]$/.test(move.san || '') ? 'check' : move.promotion ? 'promote' : isCaptureLike(move) ? 'capture' : 'moveSelf', true);
    setPuzzleHintOpen(false);
    setPuzzleShowSolution(false);
    setPuzzleStatus('checking');
    setPuzzleFeedback('Checking move…');
    setPuzzleFen(game.fen());

    const attemptedUci = moveToUci(move);
    const attemptedSan = move.san;

    try {
      let accepted = attemptedUci === currentPuzzle.bestMove;

      if (!accepted) {
        puzzleRequestRef.current += 1;
        const candidateEval = await evaluateFen(game.fen(), {
          depth,
          multiPv: 1,
          requestId: `puzzle-${puzzleRequestRef.current}`,
        });

        const candidatePerspectiveCp = getPerspectivePositionCp(candidateEval, currentPuzzle.color);
        const cpLossFromBest = Math.max(0, currentPuzzle.beforePerspectiveCp - candidatePerspectiveCp);
        const cpGainVsPlayed = candidatePerspectiveCp - currentPuzzle.afterPerspectiveCp;

        accepted = cpLossFromBest <= 45 || (cpGainVsPlayed >= 110 && cpLossFromBest <= 110);
      }

      if (accepted) {
        setPuzzleStatus('solved');
        setPuzzleOutcome(currentPuzzle.id, 'solved');
        markPuzzleReviewed(currentPuzzle);
        triggerPuzzleSolvedCelebration();
        setPuzzleLesson(describePracticeMove(currentPuzzle.beforeFen, attemptedUci));
        setPuzzleFeedback(
          attemptedUci === currentPuzzle.bestMove
            ? `Best move found: ${attemptedSan}.`
            : `${attemptedSan} is much better than ${currentPuzzle.playedSan}. Engine best was ${currentPuzzle.bestSan}.`
        );
        return;
      }

      setPuzzleOutcome(currentPuzzle.id, 'failed');
      setPuzzleStatus('failed');
      setPuzzleFen(currentPuzzle.beforeFen);
      setPuzzleFeedback(`${attemptedSan} falls short. Try again.`);
    } catch (_) {
      setPuzzleOutcome(currentPuzzle.id, 'failed');
      setPuzzleStatus('failed');
      setPuzzleFen(currentPuzzle.beforeFen);
      setPuzzleFeedback('That move could not be scored cleanly. Try again or reveal the solution.');
    }
  }, [clearPuzzleSelection, currentPuzzle, depth, evaluateFen, markPuzzleReviewed, playSfx, puzzleStatus, setPuzzleOutcome, triggerPuzzleSolvedCelebration, threatReplayBusy, defenseReply, commitThreatAnswer, recordHangingPractice]);

  const handlePuzzleSquareClick = useCallback((square) => {
    if (!currentPuzzle || threatReplayBusy || defenseReply || puzzleStatus === 'checking' || puzzleStatus === 'solved') {
      return;
    }

    const game = new Chess(currentPuzzle.threat ? currentPuzzle.beforeFen : puzzleFen || currentPuzzle.beforeFen);
    const piece = game.get(square);
    if (currentPuzzle.threat) {
      if (puzzleStatus === 'revealed') return;
      const threat = currentPuzzle.threat;
      if (threat.kind || puzzleSelectedSquare || (piece && piece.color === game.turn())) {
        if (piece && piece.color === game.turn()) {
          if (puzzleSelectedSquare === square) clearPuzzleSelection();
          else { setPuzzleSelectedSquare(square); setPuzzleLegalTargets(getLegalTargetsForFen(game.fen(), square)); }
          return;
        }
        if (!puzzleSelectedSquare) return;
        const selectedPiece = game.get(puzzleSelectedSquare);
        handlePuzzleDrop({ sourceSquare: puzzleSelectedSquare, targetSquare: square, piece: selectedPiece ? `${selectedPiece.color}${selectedPiece.type.toUpperCase()}` : undefined });
        return;
      }
      if (!piece || piece.color !== currentPuzzle.color) return;
      if (square === threat.target) {
        commitThreatAnswer(threat.capture);
        recordHangingPractice();
        setPuzzleStatus('solved');
        setPuzzleOutcome(currentPuzzle.id, 'solved');
        setPuzzleShowSolution(true);
        setPuzzleHintOpen(false);
        triggerPuzzleSolvedCelebration();
        setPuzzleFeedback('Correct.');
      } else {
        setPuzzleStatus('failed');
        setPuzzleOutcome(currentPuzzle.id, 'failed');
        setPuzzleFeedback('Try again.');
      }
      return;
    }

    if (!puzzleSelectedSquare) {
      if (!piece || piece.color !== currentPuzzle.color) return;
      setPuzzleSelectedSquare(square);
      setPuzzleLegalTargets(getLegalTargetsForFen(game.fen(), square));
      return;
    }

    if (square === puzzleSelectedSquare) {
      clearPuzzleSelection();
      return;
    }

    if (piece && piece.color === currentPuzzle.color) {
      setPuzzleSelectedSquare(square);
      setPuzzleLegalTargets(getLegalTargetsForFen(game.fen(), square));
      return;
    }

    const selectedPiece = game.get(puzzleSelectedSquare);
    const pieceCode = selectedPiece ? `${selectedPiece.color}${selectedPiece.type.toUpperCase()}` : undefined;
    handlePuzzleDrop({ sourceSquare: puzzleSelectedSquare, targetSquare: square, piece: pieceCode });
  }, [clearPuzzleSelection, currentPuzzle, getLegalTargetsForFen, handlePuzzleDrop, puzzleFen, puzzleSelectedSquare, puzzleStatus, threatReplayBusy, defenseReply, setPuzzleOutcome, triggerPuzzleSolvedCelebration, commitThreatAnswer, recordHangingPractice]);

  useEffect(() => {
    if (!gameData || !gameData.positions || !gameData.positions[currentPly]) return;
    if (!gameAnalysis || !gameAnalysis.positions || !gameAnalysis.positions[currentPly]) {
      setPositionEval(null);
      return;
    }
    setPositionEval(gameAnalysis.positions[currentPly]);
  }, [currentPly, gameAnalysis, gameData]);

  useEffect(() => {
    if (!autoReviewQueued || !gameData || !gameData.positions || !gameData.moves || !gameData.moves.length) {
      return undefined;
    }

    const autoReviewKey = `${gameData.pgn || ''}|${gameData.moves.length}`;
    if (autoReviewRunningRef.current === autoReviewKey) {
      return undefined;
    }

    autoReviewRunningRef.current = autoReviewKey;
    let cancelled = false;

    const run = async () => {
      try {
        await analyzeWholeGame();
      } finally {
        if (autoReviewRunningRef.current === autoReviewKey) {
          autoReviewRunningRef.current = '';
        }
        if (!cancelled) {
          setAutoReviewQueued(false);
        }
      }
    };

    run();

    return () => {
      cancelled = true;
    };
  }, [analyzeWholeGame, autoReviewQueued, gameData]);


  useEffect(() => {
    if (!activePuzzleQueue.length) {
      setPuzzleIndex(0);
      setPuzzleFen(hasLoadedGame && currentPosition ? currentPosition.fen : 'start');
      setPuzzleStatus('idle');
      setPuzzleHintOpen(false);
      setPuzzleShowSolution(false);
      setPuzzleFeedback('');
      setPuzzleLesson('');
      return;
    }

    if (puzzleIndex >= activePuzzleQueue.length) {
      setPuzzleIndex(0);
    }
  }, [activePuzzleQueue, currentPosition, hasLoadedGame, puzzleIndex]);

  useEffect(() => {
    if (!currentPuzzle) return;

    clearPuzzleSelection();
    setThreatAnswerState(null);
    setPuzzleFen(currentPuzzle.beforeFen);
    setPuzzleStatus('idle');
    setPuzzleHintOpen(false);
    setPuzzleShowSolution(false);
    setPuzzleFeedback('');
    setPuzzleLesson('');
    explanationRequestRef.current += 1;
    setPuzzleExplanation(null);
    setExplanationLoading(false);
    setExplanationStep(0);
  }, [clearPuzzleSelection, currentPuzzle]);

  useEffect(() => {
    if (puzzleAdvanceTimerRef.current) {
      window.clearTimeout(puzzleAdvanceTimerRef.current);
      puzzleAdvanceTimerRef.current = null;
    }

    if (!active || !isPuzzleMode || !puzzleAutoNext || puzzleStatus !== 'solved' || !currentPuzzle || explanationLoading || explanationActive) {
      return undefined;
    }

    if (puzzleIndex >= activePuzzleQueue.length - 1) {
      return undefined;
    }

    puzzleAdvanceTimerRef.current = window.setTimeout(() => {
      goToNextPuzzle();
      puzzleAdvanceTimerRef.current = null;
    }, 850);

    return () => {
      if (puzzleAdvanceTimerRef.current) {
        window.clearTimeout(puzzleAdvanceTimerRef.current);
        puzzleAdvanceTimerRef.current = null;
      }
    };
  }, [active, isPuzzleMode, puzzleAutoNext, activePuzzleQueue.length, currentPuzzle, explanationActive, explanationLoading, goToNextPuzzle, puzzleIndex, puzzleStatus]);

  // Mark the workspace closed during the unmount commit, before a queued
  // recent-games debounce or fetch callback can run ahead of passive cleanup.
  useLayoutEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
      if (remoteAbortRef.current) {
        const controller = remoteAbortRef.current;
        remoteAbortRef.current = null;
        try { controller.abort(); } catch (_) {}
      }
      if (copiedTimerRef.current) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const syncSettings = () => setReviewSettings(loadReviewSettings());

    syncSettings();

    if (typeof Audio !== 'undefined') {
      const base = '';
      const sounds = {
        capture: new Audio(base + '/sounds/capture.mp3'),
        illegal: new Audio(base + '/sounds/illegal.mp3'),
        moveSelf: new Audio(base + '/sounds/move-self.mp3'),
        moveOpponent: new Audio(base + '/sounds/move-opponent.mp3'),
        brilliant: new Audio(base + '/sounds/brilliant.wav'),
        gameStart: new Audio(base + '/sounds/game-start.mp3'),
        gameEnd: new Audio(base + '/sounds/game-end.mp3'),
        gameDraw: new Audio(base + '/sounds/game-draw.mp3'),
        check: new Audio(base + '/sounds/move-check.mp3'),
        promote: new Audio(base + '/sounds/promote.mp3'),
        premove: new Audio(base + '/sounds/premove.mp3'),
      };

      Object.values(sounds).forEach((audio) => {
        if (!audio) return;
        audio.preload = 'auto';
        audio.volume = 0.55;
      });

      sfxRef.current = sounds;
    }

    window.addEventListener('storage', syncSettings);
    window.addEventListener('focus', syncSettings);

    return () => {
      window.removeEventListener('storage', syncSettings);
      window.removeEventListener('focus', syncSettings);
      if (puzzleAdvanceTimerRef.current) {
        window.clearTimeout(puzzleAdvanceTimerRef.current);
        puzzleAdvanceTimerRef.current = null;
      }
      if (puzzleConfettiTimerRef.current) {
        window.clearTimeout(puzzleConfettiTimerRef.current);
        puzzleConfettiTimerRef.current = null;
      }
      if (copiedTimerRef.current) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      Object.values(sfxRef.current || {}).forEach((audio) => {
        try {
          audio.pause();
          audio.src = '';
        } catch (_) {}
      });
      sfxRef.current = {};
    };
  }, []);

  useEffect(() => {
    if (isPuzzleMode) {
      lastReviewPlySoundRef.current = currentPly;
      return;
    }

    if (!gameData || !gameData.moves || !gameData.moves.length) {
      lastReviewPlySoundRef.current = 0;
      return;
    }

    const previousPly = lastReviewPlySoundRef.current;
    if (previousPly === currentPly) return;

    lastReviewPlySoundRef.current = currentPly;

    if (currentPly <= 0) return;

    const move = gameData.moves[currentPly - 1];
    const key = move && move.classification === 'brilliant' ? 'brilliant' : getReviewMoveSoundKey(move, gameData);
    if (key) playSfx(key);
  }, [currentPly, gameData, isPuzzleMode, playSfx]);

  useEffect(() => () => {
    runRequestRef.current += 1;
    positionRequestRef.current += 1;
    disposeReviewWorkerHandle(engineRef.current);
    const pool = poolRef.current;
    pool.disposed = true;
    pool.handles.forEach(disposeReviewWorkerHandle);
    pool.handles = [];
  }, []);

  useEffect(() => closePlayEngine, [closePlayEngine]);

  useEffect(() => {
    if (active && isPlayMode) ensurePlayEngine().catch(() => {});
  }, [active, ensurePlayEngine, isPlayMode]);

  // Warm up the review workers while the person is still picking a game,
  // so clicking a game doesn't wait on engine startup.
  useEffect(() => {
    if (!active || isPlayMode) return undefined;
    const timerId = window.setTimeout(() => {
      ensureWorkerPool().catch(() => {});
    }, 250);
    return () => window.clearTimeout(timerId);
  }, [active, ensureWorkerPool, isPlayMode]);

  // Preserve all review data and ongoing searches when navigating away.
  // Release only the idle warm-up pool after a short navigation grace period.
  useEffect(() => {
    if (active) return undefined;
    let timerId;
    const release = () => {
      if (!releaseIdleReviewPool(poolRef.current)) timerId = window.setTimeout(release, 2000);
    };
    timerId = window.setTimeout(release, 2000);
    return () => window.clearTimeout(timerId);
  }, [active]);


  useReviewBoardWidth({ boardFrameRef, workspaceRef, active, hasLoadedGame, isCompactPractice, showPlayEvaluation, sidebarMode, setBoardWidth });

  const keyReviewPlies = useMemo(() => hasFullReview && !isFullReviewProgressActive
    ? getKeyReviewPlies(gameData?.moves) : [], [hasFullReview, isFullReviewProgressActive, gameData]);
  const reviewMoveCount = gameData?.moves?.length || 0;
  const alternative = useMemo(() => getReviewAlternative(currentMove, currentPly - 1), [currentMove, currentPly]);
  const explanationLine = useMemo(() => getReviewContinuation(currentMove?.afterFen, currentMove?.evaluationAfter), [currentMove]);
  const explanationOpen = Boolean(currentMove && explainedMove === currentMove);
  const reviewEvaluation = isReviewVariation
    ? (variationFeedback?.cursor === reviewVariation.cursor ? variationFeedback.evaluationAfter : variationEval)
    : gameAnalysis?.positions?.[currentPly] || currentMove?.evaluationAfter;
  const reviewScore = reviewEvaluation?.lines?.[0];
  const reviewScoreLabel = Number.isFinite(reviewScore?.mate) ? `${reviewScore.mate < 0 ? '-' : '+'}M${Math.abs(reviewScore.mate)}`
    : Number.isFinite(reviewScore?.cp) ? `${reviewScore.cp > 0 ? '+' : ''}${(reviewScore.cp / 100).toFixed(2)}` : '';

  const navigateReviewTo = useCallback((ply) => {
    stopGuidedPlayback();
    exitReviewVariation();
    setVariationSelectedSquare(null);
    setCurrentPly(clamp(ply, 0, reviewMoveCount));
  }, [stopGuidedPlayback, exitReviewVariation, reviewMoveCount]);

  const navigateReviewStep = useCallback((direction) => {
    stopGuidedPlayback();
    if (reviewVariation) {
      exitReviewVariation();
      setCurrentPly(stepReviewPly(reviewVariation.originPly, direction, reviewMoveCount));
    } else {
      setVariationSelectedSquare(null);
      setCurrentPly(ply => stepReviewPly(ply, direction, reviewMoveCount));
    }
  }, [stopGuidedPlayback, reviewVariation, exitReviewVariation, reviewMoveCount]);

  const playNextReviewMoment = useCallback(() => {
    if (guidedPlaybackRef.current) {
      stopGuidedPlayback();
      return;
    }
    if (!active || sidebarMode !== 'moves' || !hasFullReview || isFullReviewProgressActive || currentPly >= reviewMoveCount) return;
    const target = keyReviewPlies.find(ply => ply > currentPly) ?? reviewMoveCount;
    if (target <= currentPly) return;
    exitReviewVariation();
    setOptionsOpen(false);
    setExplainedMove(null);
    const playback = { game: gameData, target };
    guidedPlaybackRef.current = playback;
    setGuidedPlayback(playback);
  }, [active, sidebarMode, hasFullReview, isFullReviewProgressActive, currentPly, reviewMoveCount, keyReviewPlies, gameData, exitReviewVariation, stopGuidedPlayback]);

  // Schedule from each COMMITTED board position, not a precomputed interval.
  // This makes every intervening move visible even on slower devices.
  useLayoutEffect(() => {
    if (!guidedPlayback) return undefined;
    if (!active || sidebarMode !== 'moves' || optionsOpen || isReviewVariation ||
        !hasFullReview || isFullReviewProgressActive || gameData !== guidedPlayback.game || currentPly >= guidedPlayback.target) {
      stopGuidedPlayback();
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (guidedPlaybackRef.current === guidedPlayback) setCurrentPly(currentPly + 1);
    }, GUIDED_REVIEW_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [guidedPlayback, active, sidebarMode, optionsOpen, isReviewVariation, hasFullReview, isFullReviewProgressActive, gameData, currentPly, stopGuidedPlayback]);

  useEffect(() => {
    const onVisibility = () => { if (document.hidden) stopGuidedPlayback(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { document.removeEventListener('visibilitychange', onVisibility); guidedPlaybackRef.current = null; };
  }, [stopGuidedPlayback]);

  useLayoutEffect(() => {
    const list = reviewMoveListRef.current;
    const selected = list?.querySelector('.gr-move-cell.is-active, .gr-inline-variation button.is-active');
    if (!selected) return;
    const frame = list.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    if (row.top < frame.top) list.scrollTop -= frame.top - row.top;
    else if (row.bottom > frame.bottom) list.scrollTop += row.bottom - frame.bottom;
  }, [currentPly, reviewVariation, sidebarMode]);

  const showBestReviewMove = () => {
    if (!alternative || isReviewVariation) return;
    stopGuidedPlayback();
    exitReviewVariation();
    setExplainedMove(null);
    setReviewVariation(alternative);
  };


  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event) => {
      if (event.target && event.target.closest && event.target.closest('[role="dialog"]')) return;
      const tagName = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : '';
      if (tagName === 'input' || tagName === 'textarea' || tagName === 'select' || (event.target && event.target.isContentEditable)) {
        return;
      }

      if (isPuzzleMode) {
        if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if ((event.code === 'Space' || event.key === ' ') && !['button', 'summary', 'a'].includes(tagName)) {
          event.preventDefault();
          togglePuzzleHint();
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          goToPreviousPuzzle();
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          goToNextPuzzle();
        }
        return;
      }

      if (isConversionMode) {
        if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if ((event.code === 'Space' || event.key === ' ') && tagName !== 'button') {
          event.preventDefault();
          toggleConversionHint();
        }
        return;
      }

      if (isPlayMode) {
        if (!playStarted || playThinking || (playResult && !playResultDismissed) ||
            event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
            event.target?.closest?.('[contenteditable]:not([contenteditable="false"])')) return;
        const ply = playViewedPly ?? playMoveHistory.length;
        if (event.key === 'ArrowLeft') navigatePlayHistory(ply - 1);
        else if (event.key === 'ArrowRight') navigatePlayHistory(ply + 1);
        else if (event.key === 'Home') navigatePlayHistory(0);
        else if (event.key === 'End') navigatePlayHistory(playMoveHistory.length);
        else return;
        event.preventDefault();
        return;
      }

      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key === 'Escape' && guidedPlaybackRef.current) {
        event.preventDefault();
        stopGuidedPlayback();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        navigateReviewStep(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        navigateReviewStep(1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        navigateReviewTo(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        navigateReviewTo(reviewMoveCount);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gameData, active, reviewVariation, isPlayMode, isPuzzleMode, isThreatTraining, exitReviewVariation, togglePuzzleHint, goToPreviousPuzzle, goToNextPuzzle, isConversionMode, toggleConversionHint, playStarted, playThinking, playResult, playResultDismissed, playViewedPly, playMoveHistory.length, navigatePlayHistory, navigateReviewStep, navigateReviewTo, reviewMoveCount, stopGuidedPlayback]);

  useEffect(() => {
    const headers = gameData && gameData.headers ? gameData.headers : null;
    if (!headers) {
      setPlayerVisuals({ white: null, black: null });
      return undefined;
    }

    let cancelled = false;
    const whiteName = headers.White || 'White';
    const blackName = headers.Black || 'Black';
    const site = String(headers.Site || '').toLowerCase();
    const shouldUseChessCom = !gameData.postGameReview && (source === 'chesscom' || site.indexOf('chess.com') !== -1);

    const onlineAvatar = (gameData.onlinePilot || gameData.postGameReview) && gameData.searchedPlayerSide && ownOnlineAvatar;
    setPlayerVisuals(onlineAvatar ? { white: null, black: null, [gameData.searchedPlayerSide]: onlineAvatar } : { white: null, black: null });

    if (!shouldUseChessCom) {
      return undefined;
    }

    const fetchProfile = async (name) => {
      try {
        const response = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(String(name || '').toLowerCase())}`);
        if (!response.ok) return null;
        const data = await response.json();
        return data && data.avatar ? data.avatar : null;
      } catch (_) {
        return null;
      }
    };

    Promise.all([fetchProfile(whiteName), fetchProfile(blackName)]).then(([whiteAvatar, blackAvatar]) => {
      if (cancelled) return;
      setPlayerVisuals({ white: whiteAvatar, black: blackAvatar });
    });

    return () => {
      cancelled = true;
    };
  }, [gameData, source, selectedRemoteGameId, ownOnlineAvatar]);

  const moveCount = gameData && gameData.moves ? gameData.moves.length : 0;
  const openMoveReview = () => {
    // Online handoff deliberately opens Overview at the final position.
    // Start the first explicit review at move 1, but preserve later navigation
    // and intentional jumps from the Overview classification list.
    if (onlineReviewStartPendingRef.current && (gameData?.onlinePilot || gameData?.postGameReview) && currentPly === moveCount && !reviewVariation) {
      setCurrentPly(Math.min(1, moveCount));
    }
    onlineReviewStartPendingRef.current = false;
    setOptionsOpen(false);
    setSidebarMode('moves');
  };
  const reviewBoardFen = isReviewVariation && variationFen ? variationFen : isPlayMode && playStarted ? (playHistoryPosition?.fen() || playFen) : isPuzzleMode && currentPuzzle
    ? (isThreatTraining ? (threatBoardAnswer ? threatBoardAnswer.fen : threatReplay ? threatReplay.fens[threatReplayPly] : currentPuzzle.beforeFen) : explanationActive && explanationPosition ? explanationPosition.fen : puzzleFen)
    : currentMove
      ? (currentMove.afterFen || (currentPosition ? currentPosition.fen : currentMove.beforeFen))
      : currentPosition
        ? currentPosition.fen
        : 'start';
  const annotationPosition = useMemo(() => { if (reviewBoardFen === "start") return null; const game = new Chess(); return game.load(reviewBoardFen) ? game : null; }, [reviewBoardFen]);
  const boardAnnotations = useBoardAnnotations(isPlayMode ? 'computer' : isPuzzleMode ? currentPuzzle?.id : gameData, active && (isPlayMode ? playStarted : isPuzzleMode ? Boolean(currentPuzzle) && !explanationActive : hasLoadedGame), reviewBoardFen, isPlayMode ? clearPlaySelection : isPuzzleMode ? clearPuzzleSelection : () => setVariationSelectedSquare(null));
  /* eslint-enable react-hooks/rules-of-hooks */
  const showBoardPlayers = hasLoadedGame && !isPlayMode && !isPuzzleMode && (sidebarMode === 'overview' || sidebarMode === 'moves');
  const bottomBoardSide = effectiveBoardOrientation === 'black' ? 'black' : 'white';
  const topBoardSide = bottomBoardSide === 'white' ? 'black' : 'white';
  const historicalMove = playViewedPly > 0 ? playMoveHistory[playViewedPly - 1] : null;
  const playDisplayStyles = playHistoryPosition ? (historicalMove ? { [historicalMove.from]: { backgroundColor: 'rgba(255,208,96,.24)' }, [historicalMove.to]: { backgroundColor: 'rgba(137,97,255,.2)' } } : {}) : { ...playSquareStyles };
  if (playPremove && !playHistoryPosition) for (const square of [playPremove.slice(0, 2), playPremove.slice(2, 4)]) playDisplayStyles[square] = { ...playDisplayStyles[square], backgroundColor: 'rgba(129,92,199,.45)', boxShadow: 'inset 0 0 0 3px #ae94ed' };
  const livePlayStyles = isPlayMode && playStarted ? withCheckHighlight(playDisplayStyles, playHistoryPosition || (playFen === 'start' ? new Chess() : new Chess(playFen))) : playSquareStyles;
  const turnLabel = reviewBoardFen.split(' ')[1] === 'b' ? 'Black to move' : 'White to move';
  const animatedHintSquare = isPlayMode ? playHintSquare : animatedPuzzleHintSquare;
  const BoardMotion = isThreatTraining && isPuzzleMode && currentPuzzle ? ThreatPieceMotion : ReviewPieceMotion;
  const statusTone = engineState === 'error' ? 'error' : engineState === 'ready' ? 'ready' : engineState === 'idle' ? 'idle' : 'working';

  const saveActionContent = (
    <>
      <FontAwesomeIcon icon={saveBusy ? faSpinner : faSave} spin={saveBusy} />
      <span>{saveBusy ? 'Saving…' : 'Save to Personalized Training'}</span>
    </>
  );
  const saveAction = hasFullReview && (user && membershipActive
    ? <button type="button" className="gr-option-row" disabled={saveBusy || userDocLoading} onClick={() => saveToTraining(gameData, puzzleQueue, gameAnalysis, user.uid)} title="Save this game and its mistakes to Personalized Training" aria-label={saveBusy ? 'Saving to Personalized Training' : 'Save game and mistakes to Personalized Training'}>{saveActionContent}</button>
    : !user
      ? <Link className="gr-option-row" to="/signup?from=%2Fmy-games&source=save_review" onClick={preserveGuestReview} title="Sign up to save games and mistakes to Personalized Training" aria-label="Sign up to save to Personalized Training">{saveActionContent}</Link>
      : <Link className="gr-option-row" to={{ pathname: "/about", state: { from: "/my-games" } }} title="Premium required to save games and mistakes to Personalized Training" aria-label="Premium required to save to Personalized Training">{saveActionContent}</Link>);
  const premiumOffer = showPremiumOffer && (
    <div className="gr-inline-offer">
      <p>Build a practice pack from more of your games.</p>
      <Link to={{ pathname: "/about", state: { from: "/my-games?mode=puzzles" } }}
        onClick={() => trackEvent('premium_offer_clicked', { source: 'puzzle_complete', variant: offerVariant }, null, { persist: false })}>{offerVariant === 'B' ? 'Train mistakes from more games' : 'See Premium'}</Link>
      <button type="button" className="gr-offer-dismiss" aria-label="Dismiss Premium suggestion" onClick={() => { setOfferDismissed(true); trackEvent('premium_offer_dismissed', { source: 'puzzle_complete', variant: offerVariant }, null, { persist: false }); }}>Not now</button>
    </div>
  );

  return (
    <div className={`gr-page gr-page-refresh${isCompactPractice ? ' gr-practice-active' : ''}${sidebarMode === 'moves' ? ' gr-moves-active' : ''}${isMobileSummary ? ' gr-mobile-summary' : ''}`}>
      {active && isPlayMode && !isConversionMode && playStarted && computerOutcome && !playResultDismissed && <GameResultPopup
        title={computerOutcome === 'win' ? 'You won' : computerOutcome === 'loss' ? 'You lost' : 'Draw'}
        outcome={computerOutcome} reason={playResult === 'You resigned.' ? 'Resignation' : computerOutcome === 'draw' ? 'Draw' : 'Checkmate'}
        multiplayer boardAnchor={playBoardRef.current} playerColor={playOrientation} coachTheme={reviewSettings.coachTheme} detail="Computer game" review={computerReview} analyze={analyzeFinishedGame}
        players={[{ side: playOrientation, name: userDoc?.username || user?.displayName || 'You', avatar: ownOnlineAvatar, won: computerOutcome === 'win' },
          { side: playOrientation === 'white' ? 'black' : 'white', name: 'Computer', won: computerOutcome === 'loss' }]}
        onReview={computerReview ? openComputerReview : null} onNewGame={closeEngineBoard} onClose={() => setPlayResultDismissed(true)} />}
      <TopNav title="Game Review" hideHero />
      <div className={`gr-shell gr-shell-review${showBoardPlayers ? ' gr-shell-with-players' : ''}${shouldShowOverviewView ? ' gr-shell-overview' : ''}`} style={shellProgressStyle} ref={workspaceRef}>
        {!isPlayMode && isFullReviewProgressActive && (
          <div className="gr-top-progress-shell" aria-hidden="true">
            <div className="gr-top-progress-track">
              <div className="gr-top-progress-fill" />
            </div>
          </div>
        )}

        <div className="gr-stage-shell">

          <section className="gr-stage-card gr-stage-card-board">
            <div className="gr-stage-board-only">
              <div className={`gr-board-frame${showBoardPlayers ? ' gr-board-with-players' : ''}`} ref={boardFrameRef}>
                {!isPlayMode && !isPuzzleMode && hasLoadedGame && <EvaluationBar evaluation={displayedEvaluation} />}
                {showPlayEvaluation && <LiveEvaluationBar fen={reviewBoardFen} orientation={playOrientation} paused={playThinking} drawn={playResult === 'Game drawn.'} />}
                <div className="gr-board-stack hint-motion-board" data-hint-piece={animatedHintSquare} style={{ width: `${boardWidth}px` }} {...boardAnnotations.handlers}>
                  {showBoardPlayers && <ReviewBoardPlayer player={playerSummary[topBoardSide]} avatarUrl={playerVisuals[topBoardSide]} clock={getReviewClock(gameData, topBoardSide, currentPly)} placement="top" side={topBoardSide} />}
                  {showBoardPlayers && <ReviewBoardPlayer player={playerSummary[bottomBoardSide]} avatarUrl={playerVisuals[bottomBoardSide]} clock={getReviewClock(gameData, bottomBoardSide, currentPly)} placement="bottom" side={bottomBoardSide} />}
                  {animatedHintSquare && <HintPieceMotion square={animatedHintSquare} />}
                  <BoardMotion key={isThreatTraining && isPuzzleMode ? currentPuzzle?.id : "review"} gameData={isThreatTraining && isPuzzleMode && currentPuzzle ? (threatReplay || currentPuzzle) : gameData} currentPly={isThreatTraining && isPuzzleMode ? threatReplayPly + (threatAnswer?.showReply ? 2 : threatAnswer ? 1 : 0) : currentPly} finalMove={threatBoardAnswer?.move} fen={reviewBoardFen} orientation={effectiveBoardOrientation} enabled={Boolean(isThreatTraining && isPuzzleMode && currentPuzzle) || (!isPlayMode && !isPuzzleMode && !isReviewVariation)} playBoardRef={isPlayMode && active ? playBoardRef : null} onMoveLanded={active && isThreatTraining && isPuzzleMode ? (move) => playSfx(getReviewMoveSoundKey(move, { orientation: effectiveBoardOrientation })) : undefined}>
                  <Chessboard
                    key={`review-board-${isPlayMode ? playOrientation : effectiveBoardOrientation}${isPuzzleMode ? `-puzzle-${currentPuzzle?.id || puzzleIndex}` : ''}`}
                    width={boardWidth}
                    transitionDuration={!(isThreatTraining && isPuzzleMode) && (isPuzzleMode || isReviewVariation) ? BOARD_TRANSITION_MS : 0}
                    position={reviewBoardFen}
                    orientation={isPlayMode && playStarted ? playOrientation : effectiveBoardOrientation}
                    {...(isPlayMode ? { draggable: playStarted && !playResult && playViewedPly === null, allowDrag: ({ piece }) => piece?.[0] === playOrientation[0] && !playResult && playViewedPly === null } : {})}
                    arePiecesDraggable={isPlayMode ? playStarted && !playResult && playViewedPly === null : isPuzzleMode ? Boolean(currentPuzzle) && (!isThreatTraining || (Boolean(currentPuzzle.threat) && !threatReplayBusy && !defenseReply && puzzleStatus !== 'revealed')) && !explanationActive && puzzleStatus !== 'checking' && puzzleStatus !== 'solved' : hasLoadedGame && engineState !== 'analyzing-game'}
                    onDrop={isPlayMode ? (playStarted ? handlePlayDrop : undefined) : isPuzzleMode ? handlePuzzleDrop : handleReviewMove}
                    onSquareClick={isPlayMode ? (playStarted ? handlePlaySquareClick : undefined) : isPuzzleMode && !explanationActive ? handlePuzzleSquareClick : handleReviewSquareClick}
                    onSquareRightClick={isPlayMode ? clearPlaySelection : isPuzzleMode ? clearPuzzleSelection : () => setVariationSelectedSquare(null)}
                    showNotation
                    squareStyles={withCheckHighlight(withAnnotationHighlights(isPlayMode ? (playHintSquare ? { ...livePlayStyles, [playHintSquare]: { ...livePlayStyles[playHintSquare], boxShadow: 'inset 0 0 0 4px #f4ca42' } } : livePlayStyles) : isPuzzleMode ? (explanationActive && explanationPosition && explanationPosition.move
                      ? { [explanationPosition.move.slice(0, 2)]: { backgroundColor: 'rgba(255,208,96,0.2)' }, [explanationPosition.move.slice(2, 4)]: { backgroundColor: 'rgba(255,208,96,0.32)' } }
                      : isThreatTraining && currentPuzzle && currentPuzzle.threat ? (threatReplayBusy ? {} : { ...puzzleSquareStyles, ...(showThreatMistakeOverlay && threatMistakeMove ? { [threatMistakeMove.to]: { backgroundColor: currentPuzzle.classification === 'blunder' ? 'rgba(255, 91, 86, 0.22)' : 'rgba(242, 172, 98, 0.2)' } } : {}), ...(puzzleShowSolution && !threatAnswer ? { [currentPuzzle.threat.target]: { boxShadow: 'inset 0 0 0 4px #e8b64d' } } : puzzleHintOpen ? { [currentPuzzle.threat.target]: { boxShadow: 'inset 0 0 0 4px #f4ca42' } } : {}) }) : puzzleSquareStyles) : isReviewVariation || variationSelectedSquare ? { ...(isReviewVariation ? {} : boardSquareStyles), ...(variationSelectedSquare ? { [variationSelectedSquare]: { backgroundColor: 'rgba(255, 208, 96, 0.35)' } } : {}), ...Object.fromEntries(variationLegalTargets.map((sq) => [sq, { backgroundColor: 'rgba(78, 178, 112, 0.3)' }])) } : boardSquareStyles, boardAnnotations.squares), annotationPosition)}
                    pieceTheme={pieceThemeUrl}
                    {...boardThemeStyles}
                  />
                  </BoardMotion>
                  <BoardAnnotations arrows={boardAnnotations.arrows} side={isPlayMode ? playOrientation : effectiveBoardOrientation} />
                  {isConversionMode && <TrainingLastMoveArrow move={playLastMove} orientation={playOrientation} boardSize={boardWidth} />}
                  {isPlayMode ? null : isReviewVariation ? (
                    <BoardOverlay
                      move={variationFeedback && variationFeedback.cursor === reviewVariation.cursor ? variationFeedback.move : null}
                      orientation={effectiveBoardOrientation}
                      classification={variationFeedback && variationFeedback.cursor === reviewVariation.cursor ? CLASSIFICATION_META[variationFeedback.move.classification] : null}
                      boardSize={boardWidth}
                    />
                  ) : isPuzzleMode ? (
                    (!threatReplayBusy && showThreatMistakeOverlay) ? (
                      <>
                        <ThreatMoveOverlay move={threatMistakeMove} orientation={effectiveBoardOrientation} boardSize={boardWidth} />
                        <TrainingLastMoveArrow move={threatMistakeMove} orientation={effectiveBoardOrientation} boardSize={boardWidth} mistake />
                      </>
                    ) : null
                  ) : null}
                  {isPlayMode ? null : isReviewVariation ? null : isPuzzleMode ? (
                    (!threatReplayBusy && (explanationActive || puzzleFen === (currentPuzzle ? currentPuzzle.beforeFen : ''))) ? (
                      <div className="gr-board-overlay" aria-hidden="true">
                        <svg viewBox={`0 0 ${boardWidth} ${boardWidth}`} className="gr-board-arrow gr-board-arrow-puzzle">
                          <defs>
                            <marker id={puzzlePlayedMarkerId} markerWidth="10" markerHeight="10" refX="7" refY="5" orient="auto" markerUnits="userSpaceOnUse">
                              <path d="M0,0 L10,5 L0,10 z" className="gr-board-arrow-played-head" />
                            </marker>
                            <marker id={puzzleBestMarkerId} markerWidth="10" markerHeight="10" refX="7" refY="5" orient="auto" markerUnits="userSpaceOnUse">
                              <path d="M0,0 L10,5 L0,10 z" className="gr-board-arrow-best-head" />
                            </marker>
                          </defs>
                          {currentPuzzle ? (() => {
                            const tutorialArrow = explanationActive && explanationPosition ? explanationPosition.move : '';
                            const playedArrow = getUciArrow(tutorialArrow || (currentPuzzle.threat ? (puzzleShowSolution && !threatAnswer && (!currentPuzzle.threat.kind || puzzleStatus === 'revealed') ? currentPuzzle.threat.capture : '') : currentPuzzle.playedMove));
                            const bestArrow = getUciArrow(currentPuzzle.threat ? '' : currentPuzzle.bestMove);
                            const playedFrom = playedArrow ? getSquareCenter(playedArrow.from, effectiveBoardOrientation, boardWidth) : null;
                            const playedTo = playedArrow ? getSquareCenter(playedArrow.to, effectiveBoardOrientation, boardWidth) : null;
                            const bestFrom = bestArrow ? getSquareCenter(bestArrow.from, effectiveBoardOrientation, boardWidth) : null;
                            const bestTo = bestArrow ? getSquareCenter(bestArrow.to, effectiveBoardOrientation, boardWidth) : null;
                            const playedPath = isKnightArrow(playedArrow)
                              ? getKnightArrowPath(playedFrom, playedTo)
                              : getArrowPath(playedFrom, playedTo);
                            const bestPath = isKnightArrow(bestArrow)
                              ? getKnightArrowPath(bestFrom, bestTo)
                              : getArrowPath(bestFrom, bestTo);

                            return (
                              <>
                                {playedFrom && playedTo && (!explanationActive || tutorialArrow) ? (
                                  <path
                                    d={playedPath}
                                    className="gr-board-arrow-played-line"
                                    markerEnd={`url(#${puzzlePlayedMarkerId})`}
                                  />
                                ) : null}
                                {!explanationActive && puzzleShowSolution && bestFrom && bestTo ? (
                                  <path
                                    d={bestPath}
                                    className={`gr-board-arrow-best-line${puzzleStatus === 'revealed' && !explanationLoading ? ' shared-hint-arrow-motion' : ''}`}
                                    style={hintArrowMotionStyle(bestFrom, bestTo, boardWidth / 8, isKnightArrow(bestArrow))}
                                    markerEnd={`url(#${puzzleBestMarkerId})`}
                                  />
                                ) : null}
                              </>
                            );
                          })() : null}
                        </svg>
                      </div>
                    ) : null
                  ) : (
                    <BoardOverlay move={currentMove} orientation={effectiveBoardOrientation} classification={currentClassification} boardSize={boardWidth} hideTeaching={teachingHidden} />
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>

        <aside className="gr-sidebar">
          <section className={`gr-panel gr-sidebar-shell${isConversionMode ? ' gr-conversion-sidebar' : ''}`} style={sidebarPanelStyle}>
            <div className="gr-sidebar-topbar">
              <div className="gr-sidebar-title-wrap">
                <h2>{sidebarHeading}</h2>
              </div>
              <div className="gr-workspace-heading-actions">
                {isCompactPractice ? <span className="gr-session-count" aria-label={`Puzzle ${puzzleIndex + 1} of ${activePuzzleQueue.length}`}>{puzzleIndex + 1} / {activePuzzleQueue.length}</span> : null}
                {(hasLoadedGame || isMultiGameTraining) && sidebarMode !== 'load' && sidebarMode !== 'play' && <button type="button" className="gr-button gr-options-toggle gr-import-shortcut" title={(isPuzzleMode || sidebarMode === 'moves') && canOpenSingleGameViews ? 'Back to overview' : 'Import another game'} aria-label={(isPuzzleMode || sidebarMode === 'moves') && canOpenSingleGameViews ? 'Back to overview' : 'Import another game'} onClick={() => { setSidebarMode((isPuzzleMode || sidebarMode === 'moves') && canOpenSingleGameViews ? 'overview' : 'load'); setOptionsOpen(false); }}><FontAwesomeIcon icon={faArrowLeft} /></button>}
                {isPlayMode && !isConversionMode && user?.uid && lichessPilotEnabled() && <Link className="gr-button gr-options-toggle gr-import-shortcut" title="Back to Play Chess" aria-label="Back to Play Chess" to={ONLINE_PATH}><FontAwesomeIcon icon={faArrowLeft} /></Link>}
                {isConversionMode && <button type="button" className="gr-button gr-options-toggle gr-import-shortcut" title="Back to mistake training" aria-label="Back to mistake training" onClick={() => { closeEngineBoard(); setSidebarMode('puzzles'); }}><FontAwesomeIcon icon={faArrowLeft} /></button>}
                <button type="button" className="gr-button gr-options-toggle" onClick={() => { stopGuidedPlayback(); setOptionsOpen((value) => !value); }} aria-expanded={optionsOpen} aria-controls="gr-workspace-options">Options</button>
              </div>
            </div>
            {sidebarMode !== 'play' && (
              <div className="gr-session-tools">
                {accessMessage && <div className="gr-inline-notice" role="status"><p>{accessMessage}</p><Link to={{ pathname: "/about", state: { from: "/my-games?mode=puzzles" } }}>View Premium</Link></div>}
              </div>
            )}
            {optionsOpen ? (
              <div id="gr-workspace-options" className="gr-workspace-options">
                <div className="gr-sidebar-actions">
                  <button
                    type="button"
                    className={`${sidebarMode === 'load' || (!hasLoadedGame && !activePuzzleQueue.length) ? 'gr-panel-gear is-active' : 'gr-panel-gear'} gr-tooltip-anchor`}
                    onClick={() => setSidebarMode('load')}
                    aria-label="Load games or paste PGN"
                    data-tooltip="Load games or PGN"
                  >
                    <FontAwesomeIcon icon={faUpload} /><span>Import</span>
                  </button>
                  <button
                    type="button"
                    className={`${shouldShowOverviewView ? 'gr-panel-gear is-active' : 'gr-panel-gear'} gr-tooltip-anchor`}
                    onClick={() => canOpenSingleGameViews && setSidebarMode('overview')}
                    aria-label="Show accuracy overview"
                    data-tooltip="Accuracy overview"
                    disabled={!canOpenSingleGameViews}
                  >
                    <FontAwesomeIcon icon={faBars} /><span>Overview</span>
                  </button>
                  <button
                    type="button"
                    className={`${isPuzzleMode ? 'gr-panel-gear is-active' : 'gr-panel-gear'}${showPracticeAttention ? ' is-attention' : ''} gr-tooltip-anchor`}
                    onClick={() => (hasLoadedGame || activePuzzleQueue.length) && setSidebarMode('puzzles')}
                    aria-label={mistakePuzzleCount ? `Practice ${mistakePuzzleCount} mistakes from this game` : 'Create practice puzzles from your mistakes'}
                    data-tooltip={mistakePuzzleCount ? `Practice your mistakes (${mistakePuzzleCount})` : 'Practice mistakes'}
                    disabled={!hasLoadedGame && !activePuzzleQueue.length}
                  >
                    <FontAwesomeIcon icon={faChessKnight} /><span>Practice</span>
                    {showPracticeAttention ? <span className="gr-gear-badge" aria-hidden="true">{mistakePuzzleCount}</span> : null}
                  </button>
                  <button
                    type="button"
                    className={`${canOpenSingleGameViews && sidebarMode === 'moves' ? 'gr-panel-gear is-active' : 'gr-panel-gear'} gr-tooltip-anchor`}
                    onClick={() => canOpenSingleGameViews && openMoveReview()}
                    aria-label="Open Game Review"
                    data-tooltip="Game Review"
                    disabled={!canOpenSingleGameViews}
                  >
                    <FontAwesomeIcon icon={faListOl} /><span>Review</span>
                  </button>
                  <button
                    type="button"
                    className={`${isPlayMode ? 'gr-panel-gear is-active' : 'gr-panel-gear'} gr-tooltip-anchor`}
                    onClick={() => setSidebarMode('play')}
                    aria-label="Play vs Computer"
                    data-tooltip="Play vs Computer"
                  >
                    <FontAwesomeIcon icon={faPlay} /><span>Computer</span>
                  </button>
                  <button
                    type="button"
                    className={`${settingsOpen ? 'gr-panel-gear is-active' : 'gr-panel-gear'} gr-tooltip-anchor`}
                    onClick={() => setSettingsOpen((value) => !value)}
                    aria-expanded={settingsOpen ? 'true' : 'false'}
                    aria-label="Review settings"
                    data-tooltip="Review settings"
                  >
                    <FontAwesomeIcon icon={faCog} /><span>Settings</span>
                  </button>
                </div>

                {sidebarMode === 'moves' && hasLoadedGame && !isReviewVariation && (
                  <div className="gr-review-analysis-options" aria-label="Review analysis tools">
                    <button type="button" className="gr-button" aria-label={showPositionLines ? "Hide engine lines" : "Show engine lines for this position"} aria-pressed={showPositionLines}
                      onClick={() => { setOptionsOpen(false); if (showPositionLines) setShowPositionLines(false); else { setShowPositionLines(true); analyzeCurrentPosition(); } }}>
                      <FontAwesomeIcon icon={engineState === 'analyzing-position' ? faSpinner : faSearch} spin={engineState === 'analyzing-position'} />{showPositionLines ? 'Hide engine lines' : 'Engine lines'}
                    </button>
                    <button type="button" className="gr-button" disabled={engineState === 'analyzing-game'} aria-label="Reanalyze full game"
                      onClick={() => { setOptionsOpen(false); setShowPositionLines(false); analyzeWholeGame(); }}>
                      <FontAwesomeIcon icon={engineState === 'analyzing-game' ? faSpinner : faChartLine} spin={engineState === 'analyzing-game'} /> Reanalyze
                    </button>
                  </div>
                )}
                {isPlayMode && (
                  <label className="gr-play-eval-toggle">
                    <input type="checkbox" checked={playShowEvaluation} onChange={(event) => {
                      const checked = event.target.checked;
                      setPlayShowEvaluation(checked);
                      try { window.localStorage.setItem(PLAY_EVALUATION_KEY, String(checked)); } catch (_) {}
                    }} />
                    Show evaluation bar
                  </label>
                )}
                {settingsOpen ? (
                  <div className="gr-settings-drawer gr-settings-drawer-shell">
                    {sidebarMode === 'play' ? (
                      <div className="gr-settings-row">
                        <label className="gr-compact-field"><span>Computer thinking time</span>
                          <select value={playTimeMs} onChange={(event) => setPlayTimeMs(parseInt(event.target.value, 10))}>
                            <option value={250}>Fast</option><option value={500}>Normal</option><option value={1000}>Slow</option>
                          </select>
                        </label>
                      </div>
                    ) : sidebarMode === 'overview' || sidebarMode === 'moves' || sidebarMode === 'puzzles' ? (
                      <div className="gr-settings-row">
                        <label className="gr-compact-field"><span>Depth</span><select value={depth} onChange={(event) => setDepth(parseInt(event.target.value, 10))}>{[8, 10, 12, 14, 16].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
                        <label className="gr-compact-field"><span>Lines</span><select value={multiPv} onChange={(event) => setMultiPv(parseInt(event.target.value, 10))}>{[1, 2, 3].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
                      </div>
                    ) : (
                      <div className="gr-inline-actions">
                        <button type="button" className="gr-button" onClick={handleUseSample}><FontAwesomeIcon icon={faPlay} /><span>Sample</span></button>
                        <button type="button" className="gr-button" onClick={handleCopyPgn} disabled={!gameData || !gameData.pgn}><FontAwesomeIcon icon={faCopy} /><span>{copied ? 'Copied' : 'Copy PGN'}</span></button>
                        <button type="button" className="gr-button" onClick={() => fileInputRef.current && fileInputRef.current.click()}><FontAwesomeIcon icon={faUpload} /><span>Upload</span></button>
                      </div>
                    )}
                  </div>
                ) : null}
                <div className="gr-option-list">
                  {!isPlayMode && saveAction}
                  {!isPlayMode && saveStatus && <p className="gr-save-status" role="status">{saveStatus}</p>}
                  {shouldShowOverviewView && positionEval?.lines?.length ? (
                    <details className="gr-option-disclosure">
                      <summary className="gr-option-row">Engine lines</summary>
                      <div className="gr-mini-lines">
                        {positionEval.lines.map((line) => (
                          <div key={`${line.multiPv}-${line.depth}-${line.pv.join('-')}`} className="gr-mini-line">
                            <span className="gr-mini-line-eval">{typeof line.mate === 'number' ? `M${Math.abs(line.mate)}` : getPositionLabel({ lines: [line] })}</span>
                            <span className="gr-mini-line-text">{line.pv.length ? line.pv.join(' ') : 'No continuation.'}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  ) : null}
                  {isCompactPractice && (
                    <button type="button" className="gr-button gr-button-secondary gr-puzzle-auto-next" aria-pressed={puzzleAutoNext} onClick={() => setPuzzleAutoNext((value) => !value)}>Auto next: {puzzleAutoNext ? 'On' : 'Off'}</button>
                  )}
                  {isCompactPractice && (
                    <details className="gr-option-disclosure">
                      <summary className="gr-option-row">Position details</summary>
                      <div className="gr-option-content">
                        {currentPuzzle && (
                          <section className="gr-practice-option-section" aria-label="Position details">
                            <div className="gr-puzzle-chip-row">
                              <span className="gr-puzzle-chip">Played {currentPuzzle.playedSan}</span>
                              <span className="gr-puzzle-chip">Move {currentPuzzle.turnNumber}</span>
                              <span className={`gr-puzzle-chip gr-puzzle-chip-${currentPuzzle.classification}`}>{CLASSIFICATION_META[currentPuzzle.classification]?.label || currentPuzzle.classification}</span>
                              <span className="gr-puzzle-chip">Swing {currentPuzzle.lossLabel}</span>
                              {currentPuzzle.themeLabel ? <span className="gr-puzzle-chip">{currentPuzzle.themeLabel}</span> : null}
                            </div>
                          </section>
                        )}
                      </div>
                    </details>
                  )}
                  {isCompactPractice && (isMultiGameTraining || (canCreateRecentPack && activePuzzleQueue.some((puzzle) => puzzleResults[puzzle.id]))) && (
                    <details className="gr-option-disclosure">
                      <summary className="gr-option-row">Build Mistake Pack</summary>
                      <div className="gr-puzzle-build-controls">
                        <label className="gr-puzzle-build-field">
                          <span>Recent games</span>
                          <select value={packBatchSize} onChange={(event) => setPackBatchSize(parseInt(event.target.value, 10))} aria-label="Recent games for Mistake Pack">
                            {PACK_BATCH_OPTIONS.map((value) => (
                              <option key={value} value={value}>Last {value}</option>
                            ))}
                          </select>
                        </label>
                        <label className="gr-puzzle-build-field"><span>Game type</span><select value={packRatingFilter} onChange={(event) => setPackRatingFilter(event.target.value)} aria-label="Rated game filter">
                              <option value="all">Both</option>
                              <option value="rated">Rated</option>
                              <option value="unrated">Unrated</option>
                            </select></label>
                        <button
                          type="button"
                          className="gr-button gr-button-primary gr-puzzle-build-btn"
                          onClick={handleBuildPersonalPack}
                          disabled={!canCreateRecentPack}
                          aria-label="Create Mistake Pack from recent games"
                        >
                          <FontAwesomeIcon icon={packBuilding ? faSpinner : faChessKnight} spin={packBuilding} />
                          <span>{packBuilding ? 'Building...' : 'Create Pack'}</span>
                        </button>
                      </div>
                    </details>
                  )}
                  {isCompactPractice && premiumOffer}
                </div>
              </div>
            ) : null}

            <div className="gr-sidebar-body">
              {isConversionMode ? (
                <div className="gr-sidebar-view gr-conversion-panel">
                  <div className="gr-puzzle-title" role="status">{playResult || (playStatus.startsWith('Your move.') ? turnLabel : playStatus)}</div>
                  <div className="gr-puzzle-action-row">
                    <button type="button" className="gr-button gr-button-secondary gr-puzzle-action-btn" disabled={playThinking || Boolean(playResult)} aria-pressed={Boolean(playHintSquare)} aria-keyshortcuts="Space" title="Hint (Space)" onClick={toggleConversionHint}>
                      <FontAwesomeIcon icon={faSearch} />{playHintSquare ? 'Hide hint' : 'Hint'}
                    </button>
                    <button type="button" className="gr-button gr-button-secondary gr-puzzle-action-btn" disabled={playThinking} onClick={() => startConversion(playConversionRef.current)}>Restart</button>
                  </div>
                </div>
              ) : isPlayMode ? (
                <div className="gr-sidebar-view gr-sidebar-view-play">
                  <section className="gr-view-section gr-training-panel">
                    <label className="gr-play-opening-picker">
                      <span>Opening</span>
                      <select aria-label="Choose your opening" value={playOpeningKey} onChange={(event) => { setPlayOpeningKey(event.target.value); if (event.target.value && !supportsOpeningAttack(playScenario, event.target.value)) setPlayScenario('normal'); }}>
                        <option value="">Any Opening</option>
                        {OPENING_CATALOG.filter((item) => Array.isArray(item.lines) && item.lines.some((line) => Array.isArray(line.moves) && line.moves.length >= 2)).map((item) => (
                          <option key={item.key} value={item.key}>{item.title} ({item.playerColor === 'b' || item.orientation === 'black' ? 'Black' : 'White'})</option>
                        ))}
                      </select>
                    </label>
                    <label className="gr-play-opening-picker">
                      <span>Scenario</span>
                      <select aria-label="Training scenario" value={playScenario} onChange={(event) => setPlayScenario(event.target.value)}>
                        {TRAINING_SCENARIOS.map((scenario) => (
                          <option key={scenario.id} value={scenario.id} disabled={Boolean(playOpeningKey) && !supportsOpeningAttack(scenario.id, playOpeningKey)}>
                            {scenario.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="gr-inline-actions gr-play-start-actions">
                      {playOpeningKey ? (
                        <button type="button" className="gr-button gr-button-primary" onClick={() => startPlayGame(OPENING_CATALOG.find((item) => item.key === playOpeningKey)?.playerColor === 'b' || OPENING_CATALOG.find((item) => item.key === playOpeningKey)?.orientation === 'black' ? 'black' : 'white')} disabled={playThinking}>Play my opening</button>
                      ) : (
                        <>
                          <button type="button" className="gr-button gr-button-primary" onClick={() => startPlayGame('white')} disabled={playThinking}>Play White</button>
                          <button type="button" className="gr-button gr-button-primary" onClick={() => startPlayGame('black')} disabled={playThinking}>Play Black</button>
                        </>
                      )}
                    </div>
                    {playStarted ? (
                      <div className="gr-play-session">
                        <strong>{activePlayOpeningKey ? `${OPENING_CATALOG.find((item) => item.key === activePlayOpeningKey)?.title || 'Your opening'} vs ${TRAINING_SCENARIOS.find((item) => item.id === activePlayScenario)?.title || 'Normal Game'}` : TRAINING_SCENARIOS.find((item) => item.id === activePlayScenario)?.title || 'Normal Game'}</strong>
                        <p aria-live="polite">{playResult || playStatus}</p>
                        {playResultDismissed && computerReview && <button type="button" className="gr-button gr-button-primary" onClick={openComputerReview}>Game Review</button>}
                        <div className="gr-play-session-actions">
                          <button type="button" className="gr-button" disabled={playThinking} onClick={() => { setPlayOpeningKey(activePlayOpeningKey); setPlayScenario(activePlayScenario); startPlayGame(playOrientation, activePlayOpeningKey, activePlayScenario); }}>Restart</button>
                          <button type="button" className="gr-button" disabled={playThinking || Boolean(playResult)} onClick={() => { setPlayResult('You resigned.'); setPlayStatus('You resigned.'); }}>Resign</button>
                          <button type="button" className="gr-button" onClick={closeEngineBoard}>End game</button>
                        </div>
                        <ComputerMoveList moves={playMoveHistory} startFen={playStartFen} viewedPly={playViewedPly} thinking={playThinking}
                          onNavigate={navigatePlayHistory} />
                        <div className="gr-computer-history">
                          <button type="button" aria-label="First position" disabled={playThinking || !playMoveHistory.length} onClick={() => navigatePlayHistory(0)}><FontAwesomeIcon icon={faFastBackward} /></button>
                          <button type="button" aria-label="Previous move" disabled={playThinking || (playViewedPly ?? playMoveHistory.length) === 0} onClick={() => navigatePlayHistory((playViewedPly ?? playMoveHistory.length) - 1)}><FontAwesomeIcon icon={faStepBackward} /></button>
                          <button type="button" aria-label="Next move" disabled={playThinking || playViewedPly === null || playViewedPly >= playMoveHistory.length} onClick={() => navigatePlayHistory(playViewedPly + 1)}><FontAwesomeIcon icon={faStepForward} /></button>
                          <button type="button" disabled={playViewedPly === null} onClick={() => navigatePlayHistory(playMoveHistory.length)}>Live</button>
                        </div>
                        {playViewedPly !== null && <small>Viewing previous moves. Return to Live to play.</small>}
                        {playPremove && <button type="button" className="gr-button" onClick={cancelPlayPremove}>Cancel premove</button>}
                      </div>
                    ) : null}
                  </section>
                </div>
              ) : shouldShowLoadView ? (
                <div className="gr-sidebar-view gr-sidebar-view-load">
                  <section className="gr-view-section">
                    {firstReviewVisit && !hasLoadedGame && !weaknessGuide && <p className="gr-import-intro">Pick a game to review, then practice the moves you missed.</p>}
                    <div className="gr-source-tabs">
                      {SOURCE_TABS.map((tab) => (
                        <button
                          key={tab.key}
                          type="button"
                          className={source === tab.key ? 'gr-source-tab is-active' : 'gr-source-tab'}
                          onClick={() => { setSource(tab.key); setPgnImportError(''); }}
                          disabled={Boolean(openingRemoteGameId)}
                          aria-label={tab.key === 'pgn' ? 'Paste or upload PGN' : `Load recent ${tab.label} games`}
                        >
                          {tab.logoPath ? (
                            <span className="gr-source-tab-logo-wrap">
                              <svg className="gr-source-tab-logo" width="24" height="24" viewBox="0 0 1200 1200" role="img" aria-label={tab.logoAlt} focusable="false">
                                <path fill="#ffffff" transform="translate(0 1200) scale(1 -1)" d={tab.logoPath} />
                              </svg>
                            </span>
                          ) : (
                            <span className="gr-source-tab-badge">{tab.badge}</span>
                          )}
                          <span>{tab.label}</span>
                        </button>
                      ))}
                    </div>

                    {source === 'pgn' ? (
                      <div className="gr-pgn-panel">
                        <textarea
                          className="gr-pgn-input"
                          value={pgnText}
                          onChange={(event) => { setPgnText(event.target.value); setPgnImportError(''); }}
                          aria-invalid={Boolean(pgnImportError)}
                          aria-describedby={pgnImportError ? 'gr-pgn-import-error' : undefined}
                          spellCheck={false}
                          placeholder="Paste a PGN here"
                        />
                        <div className="gr-inline-actions">
                          <button type="button" className="gr-button gr-button-primary" onClick={handleLoadPgn}>
                            <FontAwesomeIcon icon={faPaste} />
                            <span>Load PGN</span>
                          </button>
                          <button type="button" className="gr-button" onClick={() => fileInputRef.current && fileInputRef.current.click()}>
                            <FontAwesomeIcon icon={faUpload} />
                            <span>Upload</span>
                          </button>
                        </div>
                        {pgnImportError && <div id="gr-pgn-import-error" className="gr-error" role="alert">{pgnImportError}</div>}
                      </div>
                    ) : (
                      <div className="gr-remote-panel">
                        <form className="gr-remote-toolbar" autoComplete="off" onSubmit={(event) => { event.preventDefault(); handleLoadRemoteGames(); }}>
                          <label className="gr-compact-field gr-compact-field-wide">
                            <span>{source === 'lichess' ? 'Lichess username' : 'Chess.com username'}</span>
                            <input
                              className="gr-text-input"
                              type="search"
                              name="player-lookup"
                              autoComplete="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              value={remoteUsername}
                              disabled={Boolean(openingRemoteGameId)}
                              onChange={(event) => setRemoteUsername(event.target.value)}
                              placeholder={source === 'lichess' ? 'Enter a Lichess username' : 'Enter a Chess.com username'}
                            />
                          </label>
                          <button type="submit" className="gr-button gr-button-primary" aria-label="Load recent games" disabled={remoteLoading || Boolean(openingRemoteGameId)}>
                            <FontAwesomeIcon icon={remoteLoading ? faSpinner : faUser} spin={remoteLoading} />
                            <span>{remoteLoading ? 'Loading…' : 'Load'}</span>
                          </button>
                        </form>
                        {user && !userDocLoading && !hasTrainingAccounts(trainingAccounts) && (
                          <Link className="gr-weakness-guide-note" to="/profile#chess-accounts" title="Only your designated accounts are tracked automatically">Set my training accounts</Link>
                        )}
                        {openingRemoteGameId ? (
                          <div className="gr-remote-state" role="status" aria-live="polite">
                            <FontAwesomeIcon icon={faSpinner} spin />
                            <span>Opening your game review…</span>
                          </div>
                        ) : null}
                        {remoteLookupSettledRef.current && remoteAutoLoadKeyRef.current === `${source}|${remoteUsername.trim().toLowerCase()}` && <RemoteFairPlaySummary key={`${source}:${remoteUsername.trim().toLowerCase()}`} games={remoteGames} username={remoteUsername} source={source} onSelectGame={handleSelectRemoteGame} scanningRef={remoteFairPlayScanningRef} />}
                        <RemoteGameList
                          games={remoteGames}
                          selectedId={selectedRemoteGameId}
                          onSelect={handleSelectRemoteGame}
                          loading={remoteLoading && !remoteGames.length}
                          openingId={openingRemoteGameId}
                          error={remoteError}
                          emptyMessage=""
                          focusUsername={remoteUsername}
                          reviewedAccuracy={remoteReviewAccuracy}
                        />

                        <details className="gr-option-disclosure gr-advanced-training" open={packBuilderOpen} onToggle={(event) => setPackBuilderOpen(event.currentTarget.open)}>
                          <summary className="gr-option-row" aria-label="Mistake Packs and weakness training" title="Show or hide training options" />
                          <section className="gr-pack-builder">
                            <div className="gr-pack-builder-grid gr-shared-training-filters">
                              <label className="gr-compact-field">
                                <span>Games</span>
                                <select value={packBatchSize} onChange={(event) => setPackBatchSize(parseInt(event.target.value, 10))} aria-label="Number of recent games">
                                  {PACK_BATCH_OPTIONS.map((value) => (
                                    <option key={value} value={value}>Last {value}</option>
                                  ))}
                                </select>
                              </label>
                              <label className="gr-compact-field">
                                <span>Game type</span>
                                <select value={packRatingFilter} onChange={(event) => setPackRatingFilter(event.target.value)} aria-label="Rated game filter">
                                  <option value="all">Rated &amp; unrated</option>
                                  <option value="rated">Rated</option>
                                  <option value="unrated">Unrated</option>
                                </select>
                              </label>
                              <label className="gr-compact-field">
                                <span>Side</span>
                                <select value={packSideFilter} onChange={(event) => setPackSideFilter(event.target.value)} aria-label="Side filter">
                                  <option value="all">Both colors</option>
                                  <option value="white">White</option>
                                  <option value="black">Black</option>
                                </select>
                              </label>
                              <label className="gr-compact-field">
                                <span>Time control</span>
                                <select value={packSpeedFilter} onChange={(event) => setPackSpeedFilter(event.target.value)} aria-label="Speed filter">
                                  <option value="all">All</option>
                                  <option value="rapid">Rapid</option>
                                  <option value="blitz">Blitz</option>
                                </select>
                              </label>
                            </div>

                            <div className="gr-inline-actions gr-pack-actions">
                              <div className="gr-pack-action-tooltip" tabIndex={canCreateRecentPack ? undefined : 0} data-tooltip="Create practice positions from mistakes in your selected recent games." aria-label="Create practice positions from mistakes in your selected recent games.">
                                <button type="button" className="gr-button gr-button-primary" onClick={handleBuildPersonalPack} disabled={!canCreateRecentPack} aria-label="Create Mistake Pack from recent games">
                                  <FontAwesomeIcon icon={packBuilding ? faSpinner : faChessKnight} spin={packBuilding} />
                                  <span>{packBuilding ? 'Building...' : 'Create Mistake Pack'}</span>
                                </button>
                              </div>
                              {weaknessGuide && !canCreateRecentPack && !packBuilding && (
                                <span className="gr-weakness-guide-note" role="status">{remoteLoading ? 'Loading your games…' : 'Load your games to start weakness training.'}</span>
                              )}
                              {guidedWeakness && canCreateRecentPack && !packBuilding && <span className="gr-weakness-guide-note">Focus: {guidedWeakness.title}</span>}
                              <div className="gr-pack-action-tooltip" tabIndex={canCreateRecentPack ? undefined : 0} data-tooltip="Practice recurring weaknesses found in your recent games." aria-label="Practice recurring weaknesses found in your recent games.">
                                <button type="button" className={`gr-button gr-button-secondary gr-threat-entry${weaknessGuide && canCreateRecentPack ? ' gr-weakness-guide-ready' : ''}`} onClick={(event) => handleBuildPersonalPack(event, true, guidedWeakness?.key)} disabled={!canCreateRecentPack}>{guidedWeakness?.key === 'conversion' ? 'Practice winning positions' : 'Start weakness training'}{weaknessGuide && canCreateRecentPack ? ' ✦' : ''}</button>
                              </div>
                              {isThreatTraining && threatSession && threatSession.puzzles.length > 0 && <button type="button" className="gr-button gr-resume-weakness" onClick={() => setSidebarMode('puzzles')}><FontAwesomeIcon icon={faPlay} /><span>Resume weakness training</span></button>}
                              {trainingSource === 'pack' && packPuzzles.length ? (
                                <button type="button" className="gr-button" onClick={() => setSidebarMode('puzzles')} aria-label="Open Mistake Pack">
                                  <FontAwesomeIcon icon={faPlay} />
                                  <span>Open pack</span>
                                </button>
                              ) : null}
                            </div>

                            {packBuilding ? (
                              <div className={packPuzzles.length ? 'gr-pack-status gr-pack-status-live' : 'gr-pack-status'}>
                                <span>{(packPuzzles.length || threatSession?.puzzles.length) ? `${packPuzzles.length || threatSession.puzzles.length} ready` : `Analyzing ${packProgress.current}/${packProgress.total}`}</span>
                                {packProgress.label ? <strong>{packProgress.label}</strong> : null}
                              </div>
                            ) : null}

                          </section>
                        </details>
                      </div>
                    )}
                  </section>
                </div>
              ) : isPuzzleMode ? (
                <div className="gr-sidebar-view gr-sidebar-view-puzzles">
                  {!activePuzzleQueue.length ? (
                    <section className="gr-view-section gr-puzzle-card gr-puzzle-card-empty">
                      <div className="gr-puzzle-title">{isThreatTraining ? (packBuilding ? 'Scanning games…' : 'No matching training positions found') : 'No clean training spots found'}</div>
                      {isThreatTraining && !packBuilding && <div className="gr-puzzle-copy">Try scanning more games or changing the filters.</div>}
                      {!isThreatTraining && <div className="gr-puzzle-copy">{trainingSource === 'pack' ? 'This batch did not produce a strong queue of personalized training spots. Adjust the filters or build a new pack.' : 'This game did not produce a strong queue of better-move positions. Open the move review or load another game.'}</div>}
                      <div className="gr-inline-actions">
                        {!isMultiGameTraining ? (
                          <button type="button" className="gr-button gr-button-primary" onClick={openMoveReview}>
                            <FontAwesomeIcon icon={faListOl} />
                            <span>Open moves</span>
                          </button>
                        ) : null}
                        <button type="button" className={isMultiGameTraining ? 'gr-button gr-button-primary' : 'gr-button'} onClick={() => setSidebarMode('load')}>
                          <FontAwesomeIcon icon={faUpload} />
                          <span>{isThreatTraining ? 'Adjust filters' : trainingSource === 'pack' ? 'Adjust pack' : 'Load another'}</span>
                        </button>
                      </div>
                    </section>
                  ) : (
                    <>
                      {isPersonalPackPopulating ? (
                        <section className="gr-view-section gr-pack-live-card">
                          <div className="gr-pack-live-topline">
                            <span>Finding more puzzles</span>
                            <strong>{packBuildProgressText}</strong>
                          </div>
                          
                        </section>
                      ) : null}

                      {trainingSource === 'pack' && !packBuilding && threatSession && threatSession.gamesAffected >= 2 && threatSession.puzzles.length >= 2 && (
                        <section className="gr-view-section gr-threat-focus">
                          <strong>You have recurring tactical mistakes.</strong>
                          <span>Found in {threatSession.gamesAffected} of {threatSession.gamesAnalyzed} games.</span>
                          <button type="button" className="gr-button gr-button-primary" disabled={puzzleControlsBusy} onClick={() => { setPuzzleIndex(0); setTrainingSource('threat'); }}>Train this weakness</button>
                        </section>
                      )}
                      <section className="gr-view-section gr-puzzle-card gr-puzzle-card-primary">
                        <PracticeCoach theme={reviewSettings.coachTheme}
                          tone={puzzleStatus === 'solved' ? 'correct' : puzzleStatus === 'failed' ? 'wrong' : puzzleStatus === 'revealed' ? 'revealed' : puzzleHintOpen ? 'hint' : 'neutral'}
                          heading={<div className="gr-puzzle-title">{threatReplayBusy ? 'Watch the moves' : currentPuzzle ? currentPuzzle.goalLabel : 'Find the move'}</div>}>
                          {currentPuzzle && (!isThreatTraining || (!threatReplayBusy && !threatAnswer)) && (
                            <div className="gr-puzzle-kicker">{isThreatTraining ? turnLabel : `${currentPuzzle.sideLabel} to move`}</div>
                          )}
                          <div className="gr-puzzle-feedback cd-practice-coach-status" role="status">
                            {puzzleStatus !== 'idle' && puzzleFeedback && <div className="gr-puzzle-copy">{puzzleFeedback}</div>}
                            {puzzleHintOpen && currentPuzzle && (
                              <div className="gr-puzzle-hint">{currentPuzzle.threat ? `Look at ${currentPuzzle.threat.target}.` : getPuzzleHintText(currentPuzzle)}</div>
                            )}
                            {(puzzleStatus === 'solved' || puzzleStatus === 'revealed') && puzzleLesson && <div className="gr-puzzle-lesson">{puzzleLesson}</div>}
                          </div>
                        </PracticeCoach>
                      </section>

                      <div className="gr-puzzle-action-row">
                        <button type="button" className="gr-button gr-button-secondary gr-puzzle-action-btn" onClick={togglePuzzleHint} disabled={!puzzleHintAvailable} aria-pressed={puzzleHintOpen} aria-label={puzzleHintOpen ? 'Hide hint' : 'Hint'} title="Hint (Space)">
                          <FontAwesomeIcon icon={faSearch} />
                          <span>{puzzleHintOpen ? 'Hide hint' : 'Hint'}</span>
                        </button>
                        <button type="button" className="gr-button gr-button-secondary gr-puzzle-action-btn" onClick={handleRevealPuzzleSolution} disabled={!currentPuzzle || puzzleControlsBusy || threatReplayBusy || puzzleStatus === 'solved' || (isThreatTraining && puzzleStatus === 'revealed') || explanationActive}>
                          <FontAwesomeIcon icon={faPlay} />
                          <span>Solution</span>
                        </button>
                      </div>
                      <div className="gr-puzzle-progress-cells" role="group" aria-label="Puzzle progress">
                        {activePuzzleQueue.map((puzzle, index) => {
                          const result = puzzleResults[puzzle.id];
                          const isActive = index === puzzleIndex;
                          return (
                            <button
                              key={puzzle.id}
                              type="button"
                              className={`gr-puzzle-progress-cell is-${result || 'pending'}${isActive ? ' is-active' : ''}`}
                              aria-label={`Puzzle ${index + 1}: ${result || 'not completed'}`}
                              aria-current={isActive ? 'step' : undefined}
                              onClick={() => setPuzzleIndex(index)}
                              disabled={puzzleControlsBusy}
                            />
                          );
                        })}
                      </div>

                      {currentPuzzle && !isThreatTraining && (puzzleStatus === 'solved' || puzzleStatus === 'revealed' || currentPuzzleResult) ? (
                        <section className="gr-puzzle-explain">
                          <button type="button" className="gr-button gr-button-secondary gr-puzzle-explain-toggle" onClick={handleExplainPuzzle} disabled={explanationLoading}>
                            {explanationLoading ? 'Analyzing with Stockfish...' : explanationActive ? 'Hide explanation' : 'Why is this better?'}
                          </button>
                          {explanationActive ? (
                            puzzleExplanation.error ? <div className="gr-puzzle-explain-copy">{puzzleExplanation.error}</div> : (
                              <>
                                <div className="gr-puzzle-explain-switch">
                                  <button type="button" className={explanationBranch === 'played' ? 'is-active' : ''} onClick={() => { setExplanationBranch('played'); setExplanationStep(0); }}>Your move: {currentPuzzle.playedSan}</button>
                                  <button type="button" className={explanationBranch === 'best' ? 'is-active' : ''} onClick={() => { setExplanationBranch('best'); setExplanationStep(0); }}>Best: {currentPuzzle.bestSan}</button>
                                </div>
                                <div className="gr-puzzle-explain-copy">{explanationBranch === 'played' ? puzzleExplanation.playedText : puzzleExplanation.bestText}</div>
                                <div className="gr-puzzle-explain-copy">{explanationStep === 0 ? 'Start here, then step forward to see what happens.' : `Move ${explanationStep}: ${explanationPosition && explanationPosition.san}. The arrow shows the move just played.`}</div>
                                <div className="gr-puzzle-explain-nav">
                                  <button type="button" className="gr-button gr-button-secondary" disabled={explanationStep === 0} onClick={() => setExplanationStep((value) => Math.max(0, value - 1))}>Previous</button>
                                  <span>{explanationStep + 1}/{explanationSteps.length}</span>
                                  <button type="button" className="gr-button gr-button-secondary" disabled={explanationStep >= explanationSteps.length - 1} onClick={() => setExplanationStep((value) => Math.min(explanationSteps.length - 1, value + 1))}>Next</button>
                                </div>
                                <div className="gr-puzzle-explain-note">Stockfish continuation, not a guaranteed human response. Different defenses can change the line.</div>
                              </>
                            )
                          ) : null}
                        </section>
                      ) : null}
                      <div className="gr-practice-bottom">
                        <div className="gr-puzzle-footer">
                          <button
                            type="button"
                            className="gr-button gr-puzzle-next-btn"
                            onClick={goToPreviousPuzzle}
                            disabled={puzzleControlsBusy || puzzleIndex <= 0}
                            title="Previous puzzle (Left arrow)"
                          >
                            <FontAwesomeIcon icon={faStepBackward} />
                            <span>Previous</span>
                          </button>

                          <button
                            type="button"
                            className="gr-button gr-button-primary gr-puzzle-next-btn"
                            onClick={isThreatTraining && !packBuilding && puzzleIndex === activePuzzleQueue.length - 1 && (puzzleStatus === 'solved' || puzzleStatus === 'revealed') ? () => setSidebarMode('load') : goToNextPuzzle}
                            disabled={puzzleControlsBusy || (puzzleIndex >= activePuzzleQueue.length - 1 && !(isThreatTraining && !packBuilding && (puzzleStatus === 'solved' || puzzleStatus === 'revealed')))}
                            title="Next puzzle (Right arrow)"
                          >
                            <span>{isThreatTraining && !packBuilding && puzzleIndex === activePuzzleQueue.length - 1 && (puzzleStatus === 'solved' || puzzleStatus === 'revealed') ? 'Done' : 'Next'}</span>
                            <FontAwesomeIcon icon={faStepForward} />
                          </button>
                        </div>

                      </div>
                    </>
                  )}
                  {(conversionPosition || (isThreatTraining && packPuzzles.length > 0)) && (
                    <div className="gr-inline-actions gr-weakness-actions">
                      {conversionPosition && (
                        <button
                          type="button"
                          className="gr-button gr-button-secondary gr-conversion-btn"
                          disabled={puzzleControlsBusy}
                          onClick={() => startConversion(conversionPosition)}
                          title="Play this position against Stockfish and see if you can finish the win."
                        >
                          Convert a winning position
                        </button>
                      )}
                      {isThreatTraining && packPuzzles.length > 0 && <button type="button" className="gr-button gr-button-secondary" onClick={() => { setPuzzleIndex(0); setTrainingSource('pack'); }}>Back to Mistake Pack</button>}
                    </div>
                  )}
                </div>
              ) : shouldShowOverviewView ? (
                <div className="gr-sidebar-view gr-sidebar-view-overview">
                  <section className="gr-view-section gr-loader-summary-card gr-overview-card">
                    <OverviewTooltips />


                    {!hasFullReview || isFullReviewProgressActive || engineError ? (
                      <div className={`gr-status-strip is-${statusTone}`}>
                        <span>{hasFullReview ? 'Full review finished.' : statusMessage}</span>
                        {isFullReviewProgressActive ? <span>{Math.max(1, gameProgress || 1)}%</span> : null}
                      </div>
                    ) : null}
                    {engineError ? <div className="gr-error">{engineError}</div> : null}

                    {hasFullReview && <>
                      <div className="gr-overview-coach">
                        <img src={`/coaches/${reviewSettings.coachTheme === 'princess' ? 'princess-coach' : 'learn-coach'}.svg`} alt="ChessDrills coach" />
                        <p>{overviewSummary}</p>
                      </div>
                      <OverviewEvaluationGraph positions={gameAnalysis.positions} moves={gameData.moves} />
                    </>}
                    <div className="gr-overview-player-grid">
                      <span className="gr-overview-label" aria-hidden="true" />
                      <div className="gr-overview-player gr-overview-white"><OverviewAvatar name={stagePlayerSummary.white.name} avatarUrl={playerVisuals.white} searched={gameData?.searchedPlayerSide === 'white'} won={gameData?.result === '1-0'} /><div className="gr-score-name" title={stagePlayerSummary.white.name}>{stagePlayerSummary.white.name}</div></div>
                      <div className="gr-overview-player gr-overview-black"><OverviewAvatar name={stagePlayerSummary.black.name} avatarUrl={playerVisuals.black} searched={gameData?.searchedPlayerSide === 'black'} won={gameData?.result === '0-1'} /><div className="gr-score-name" title={stagePlayerSummary.black.name}>{stagePlayerSummary.black.name}</div></div>
                      <span className="gr-overview-label">Accuracy</span>
                      <div className="gr-overview-white gr-overview-stat"><span className="gr-score-accuracy">{hasFullReview ? gameAnalysis.accuracy.white.toFixed(1) : "--"}</span></div>
                      <div className="gr-overview-black gr-overview-stat"><span className="gr-score-accuracy">{hasFullReview ? gameAnalysis.accuracy.black.toFixed(1) : "--"}</span></div>
                      <span className="gr-overview-label">{fairPlayEvidence ? <button type="button" className="gr-fair-report-toggle" aria-expanded={fairPlayReportOpen} onClick={() => setFairPlayReportOpen(open => !open)}>Fair Play <span aria-hidden="true">{fairPlayReportOpen ? '⌃' : '⌄'}</span></button> : 'Fair Play'}</span>
                      <div className="gr-overview-white">{hasFullReview && <FairPlayIndicator player={stagePlayerSummary.white.name} result={fairPlayResult?.white} />}</div>
                      <div className="gr-overview-black">{hasFullReview && <FairPlayIndicator player={stagePlayerSummary.black.name} result={fairPlayResult?.black} />}</div>
                      {fairPlayReportOpen && fairPlayEvidence && <FairPlayReport key={gameData.pgn} evidence={fairPlayEvidence} />}
                    </div>

                    <div className="gr-count-table" aria-label="Move classification summary">
                      {[
                        { key: 'brilliant', label: 'Brilliant', symbol: '!!' },
                        { key: 'critical', label: 'Great', symbol: '!' },
                        { key: 'tricky', label: 'Tricky', symbol: '!?' },
                        { key: 'book', label: 'Book', symbol: '▣' },
                        { key: 'best', label: 'Best', symbol: '★' },
                        { key: 'excellent', label: 'Excellent', symbol: '👍' },
                        { key: 'good', label: 'Good', symbol: '✓' },
                        { key: 'inaccuracy', label: 'Inaccuracy', symbol: '?!' },
                        { key: 'mistake', label: 'Mistake', symbol: '?' },
                        { key: 'miss', label: 'Miss', symbol: '×' },
                        { key: 'blunder', label: 'Blunder', symbol: '??' },
                      ].map((row) => {
                        const whiteCount = classificationCounts.white[row.key];
                        const blackCount = classificationCounts.black[row.key];
                        const jumpTo = (color) => {
                          const target = gameData && gameData.moves && gameData.moves.find((move) => getDisplayClassification(move) === row.key && move.color === color);
                          if (target) { setCurrentPly(target.ply); setSidebarMode('moves'); }
                        };
                        return (
                          <div key={row.key} className={`gr-count-row gr-count-row-compact gr-overview-count-${row.key}`}>
                            <span className="gr-count-label">{row.label}</span>
                            <button type="button" className="gr-count-side" disabled={!whiteCount}
                              data-overview-tooltip={`${whiteCount} ${row.label.toLowerCase()} moves by White${whiteCount ? '. Click to inspect.' : ''}`}
                              aria-label={`White: ${whiteCount} ${row.label} moves. Jump to first.`}
                              onClick={() => jumpTo('w')}>{whiteCount}</button>
                            <button type="button" className="gr-count-icon-button" disabled={!whiteCount && !blackCount}
                              data-overview-tooltip={`${row.label}: White ${whiteCount}, Black ${blackCount}. Click to inspect.`}
                              aria-label={`${row.label}: White ${whiteCount}, Black ${blackCount}. Jump to first.`}
                              onClick={() => jumpTo(whiteCount ? 'w' : 'b')}>
                              <span className={`gr-count-icon gr-count-icon-${row.key}`} aria-hidden="true">{row.symbol}</span>
                            </button>
                            <button type="button" className="gr-count-side" disabled={!blackCount}
                              data-overview-tooltip={`${blackCount} ${row.label.toLowerCase()} moves by Black${blackCount ? '. Click to inspect.' : ''}`}
                              aria-label={`Black: ${blackCount} ${row.label} moves. Jump to first.`}
                              onClick={() => jumpTo('b')}>{blackCount}</button>
                          </div>
                        );
                      })}
                    </div>

                    {hasFullReview && gameRatings && (
                      <div className="gr-game-rating" aria-label="Estimated game ratings">
                        <div className="gr-game-rating-title" tabIndex={0} aria-label="Game Rating. This gives an estimate of a player's rating based on a single game." data-overview-tooltip="This gives an estimate of a player's rating based on a single game.">Game Rating
                        </div>
                        <div className="gr-game-rating-values">
                          {['white', 'black'].map(side => {
                            const estimate = gameRatings[side];
                            const description = estimate
                              ? `${side}: estimated ${estimate.rating} Elo, ${estimate.meaningfulMoves} meaningful moves${estimate.lowConfidence ? ', low confidence' : ''}`
                              : `${side}: not enough meaningful moves`;
                            const won = gameData?.result === (side === 'white' ? '1-0' : '0-1');
                            return <div key={side} className={`gr-game-rating-player gr-game-rating-${side}${won ? ' is-winner' : ''}`} data-overview-tooltip={description} aria-label={description}>
                              <span className="gr-game-rating-number">{estimate ? estimate.rating : '—'}</span>
                              {estimate?.lowConfidence && <span className="gr-game-rating-confidence">Low confidence</span>}
                            </div>;
                          })}
                        </div>
                      </div>
                    )}

                  {reviewSkills && <div className="gr-review-skills" aria-label="Game performance estimates">
                    {['Opening', 'Tactics', 'Strategy', 'Endgame'].map(category => <div className="gr-review-skill-row" key={category}>
                      {['white', 'black'].map(side => {
                        const skill = reviewSkills[side][category];
                        return <ReviewSkillIcon key={side} skill={skill} side={side} category={category} />;
                      })}
                      <span>{category}</span>
                    </div>)}
                  </div>}
                  </section>
                    <div className="gr-overview-actions">
                      <button
                        type="button"
                        className="gr-button gr-open-review-btn gr-open-review-btn-top"
                        onClick={openMoveReview}
                        disabled={!hasLoadedGame}
                      >
                        <FontAwesomeIcon icon={faListOl} />
                        <span>{hasFullReview ? 'Review game' : 'Open moves'}</span>
                      </button>
                      {!hasFullReview ? (
                        <button type="button" className="gr-button gr-overview-practice-btn is-waiting" disabled aria-label="Practice puzzles unlock when the review finishes">
                          <FontAwesomeIcon icon={faChessKnight} />
                          <span>Practice</span>
                        </button>
                      ) : mistakePuzzleCount > 0 ? (
                        <button type="button" className="gr-button gr-button-primary gr-overview-practice-btn is-ready" onClick={handlePracticeThisGame} aria-label={`Practice ${mistakePuzzleCount} mistakes from this game`}>
                          <FontAwesomeIcon icon={faChessKnight} />
                          <span>Practice</span>
                        </button>
                      ) : null}
                    </div>
                </div>
              ) : (
                <div className={`gr-sidebar-view gr-sidebar-view-moves${hasFullReview && !isMultiGameTraining && puzzleQueue.length ? ' gr-has-practice-footer' : ''}`}>
                  <div className="gr-move-summary">
                    {isReviewVariation ? (
                      <div className="gr-coach-message" role="status" aria-live="polite">
                        <img className="gr-coach-avatar" src={`/coaches/${reviewSettings.coachTheme === 'princess' ? 'princess-coach' : 'learn-coach'}.svg`} alt="ChessDrills coach" />
                        <div className={`gr-insight-bubble gr-insight-bubble-${variationFeedback && variationFeedback.cursor === reviewVariation.cursor ? variationFeedback.move.classification : 'neutral'}`}>
                          <div className="gr-review-coach-heading">
                            {variationFeedback?.cursor === reviewVariation.cursor && <span className={`gr-coach-grade gr-move-badge-${variationFeedback.move.classification}`} aria-hidden="true">{({ best: '★', brilliant: '!!', critical: '!', tricky: '!?', excellent: '!', good: '✓', forced: '→', book: '▣', inaccuracy: '?!', mistake: '?', miss: '×', blunder: '??' })[variationFeedback.move.classification] || '·'}</span>}
                            <div className="gr-insight-title">
                            {reviewVariation.cursor === 0 ? 'Try a different move' : variationFeedback && variationFeedback.cursor === reviewVariation.cursor
                              ? variationInsight.title
                              : `Analyzing ${reviewVariation.moves[reviewVariation.cursor - 1]}…`}
                            </div>
                            {reviewScoreLabel && <span className="gr-coach-evaluation" title="Evaluation from White's perspective">{reviewScoreLabel}</span>}
                          </div>
                          <div className="gr-insight-body">
                            {reviewVariation.cursor === 0 ? 'Play either side to explore a different continuation.' : variationFeedback && variationFeedback.cursor === reviewVariation.cursor
                              ? variationInsight.body
                              : 'Evaluating your move and checking the strongest alternative…'}
                          </div>
                        </div>
                      </div>
                    ) : currentMove ? (
                      <div className="gr-coach-message">
                        <img className="gr-coach-avatar" src={`/coaches/${reviewSettings.coachTheme === 'princess' ? 'princess-coach' : 'learn-coach'}.svg`} alt="ChessDrills coach" />
                        <div className={`gr-insight-bubble gr-insight-bubble-${currentInsight.tone || 'neutral'}`}>
                          <div className="gr-review-coach-heading">
                            {currentClassification && <span className={`gr-coach-grade gr-move-badge-${currentClassification.className}`} aria-hidden="true">{({ best: '★', brilliant: '!!', critical: '!', tricky: '!?', excellent: '!', good: '✓', forced: '→', book: '▣', inaccuracy: '?!', mistake: '?', miss: '×', blunder: '??' })[currentClassification.className] || '·'}</span>}
                            <div className="gr-insight-title">{currentInsight.title}</div>
                            {reviewScoreLabel && <span className="gr-coach-evaluation" title="Evaluation from White's perspective">{reviewScoreLabel}</span>}
                          </div>
                          <div className="gr-insight-body">{currentInsight.body}</div>
                          {explanationOpen && <div className="gr-review-detail" id="gr-review-explanation">
                            {reviewTeaching && !currentInsight.teachingIncluded && <div className="gr-teaching-note">{reviewTeaching.text}</div>}
                            {explanationLine.length > 0 && <div className="gr-review-continuation"><strong>Possible continuation</strong><span>{explanationLine.join(' ')}</span></div>}
                            {reviewTeaching && <button type="button" className="gr-teaching-action" aria-pressed={!teachingHidden} onClick={() => setHiddenTeachingMove(teachingHidden ? null : currentMove)}>{teachingHidden ? `Show ${reviewTeaching.action || 'idea'}` : `Hide ${reviewTeaching.action || 'idea'}`}</button>}
                          </div>}
                        </div>
                      </div>
                    ) : hasLoadedGame ? (
                      <div className="gr-coach-message">
                        <img className="gr-coach-avatar" src={`/coaches/${reviewSettings.coachTheme === 'princess' ? 'princess-coach' : 'learn-coach'}.svg`} alt="ChessDrills coach" />
                        <div className="gr-insight-bubble gr-insight-bubble-neutral">
                          <div className="gr-review-coach-heading"><div className="gr-insight-title">Starting position</div>{reviewScoreLabel && <span className="gr-coach-evaluation" title="Evaluation from White's perspective">{reviewScoreLabel}</span>}</div>
                          <div className="gr-insight-body">Choose a move or go to the next key moment.</div>
                        </div>
                      </div>
                    ) : null}

                    {!hasFullReview || isFullReviewProgressActive || engineError ? (
                      <div className={`gr-status-strip is-${statusTone}`}>
                        <span>{hasFullReview ? 'Full review finished.' : statusMessage}</span>
                        {engineState === 'analyzing-game' ? <span>{gameProgress}%</span> : null}
                      </div>
                    ) : null}
                    {engineError ? <div className="gr-error">{engineError}</div> : null}
                  </div>

                  <div className="gr-review-coach-actions" aria-label="Coach actions">
                    <button type="button" className="gr-coach-action" aria-expanded={explanationOpen && !isReviewVariation} aria-controls={explanationOpen && !isReviewVariation ? 'gr-review-explanation' : undefined}
                      disabled={isReviewVariation || !currentMove || (!reviewTeaching && !explanationLine.length)}
                      onClick={() => { stopGuidedPlayback(); if (!explanationOpen) setHiddenTeachingMove(null); setExplainedMove(explanationOpen ? null : currentMove); }}><FontAwesomeIcon icon={faLightbulb} /><span>Explain</span></button>
                    <button type="button" className="gr-coach-action" aria-label="Best" disabled={!alternative || isReviewVariation || isFullReviewProgressActive}
                      title={!alternative ? 'No different legal best move available' : 'Explore the stronger move'} onClick={showBestReviewMove}><FontAwesomeIcon icon={faStar} /><span>Best</span></button>
                    <button type="button" className="gr-coach-action gr-coach-next" aria-label={guidedPlayback ? 'Pause guided review' : 'Review the next key moment'} disabled={!hasFullReview || isFullReviewProgressActive || currentPly >= moveCount}
                      onClick={playNextReviewMoment}><span>{guidedPlayback ? 'Pause' : 'Next'}</span><FontAwesomeIcon icon={guidedPlayback ? faPause : faArrowRight} /></button>
                  </div>
                  <div className="gr-moves-head">
                    <span>Moves</span>
                    {isReviewVariation ? <button type="button" className="gr-variation-return" onClick={exitReviewVariation}>↩ Game</button>
                      : <span>{currentPly === 0 ? 'Start' : `${currentPly}/${moveCount}`}</span>}
                  </div>
                  <div className="gr-move-list" ref={reviewMoveListRef}>
                    {isReviewVariation && reviewVariation.originPly === 0 ? (
                      <div className="gr-inline-variation" aria-label="Alternative moves from the starting position">
                        <div className="gr-inline-variation-trunk"><span className="gr-inline-variation-label">Alternative from start</span></div>
                        <div className="gr-inline-variation-moves">{reviewVariation.moves.map((move, index) => <button key={index} type="button" className={reviewVariation.cursor === index + 1 ? 'is-active' : ''} onClick={() => setReviewVariation((prev) => ({ ...prev, cursor: index + 1 }))}>{Math.floor(index / 2) + 1}{index % 2 ? '...' : '.'} {move}</button>)}</div>
                      </div>
                    ) : null}
                    {gameData && gameData.moves && gameData.moves.length ? (
                      Array.from({ length: Math.ceil(gameData.moves.length / 2) }, (_, rowIndex) => {
                        const whiteMove = gameData.moves[rowIndex * 2];
                        const blackMove = gameData.moves[rowIndex * 2 + 1];

                        const branch = isReviewVariation && Math.floor((reviewVariation.originPly - 1) / 2) === rowIndex && reviewVariation.originPly > 0;
                        return (
                          <React.Fragment key={rowIndex}>
                          <div className={`gr-move-row${rowIndex % 2 === 0 ? ' gr-move-row-alt' : ''}`}>
                            <div className="gr-move-number">{rowIndex + 1}</div>
                            {[whiteMove, blackMove].map((move) => {
                              if (!move) {
                                return <div key={`${rowIndex}-empty`} className="gr-move-cell is-empty" />;
                              }

                              const displayClassification = getDisplayClassification(move);
                              const meta = displayClassification ? CLASSIFICATION_META[displayClassification] : null;
                              const isActive = currentPly === move.ply && !isReviewVariation;
                              const badge = {
                                brilliant: '!!', critical: '!', tricky: '!?', book: '▣', best: '★',
                                excellent: '👍', good: '✓', forced: '→',
                                inaccuracy: '?!', mistake: '?', miss: '×', blunder: '??',
                              }[displayClassification] || '·';

                              return (
                                <button
                                  key={move.ply}
                                  type="button"
                                  className={isActive ? 'gr-move-cell is-active gr-tooltip-anchor' : 'gr-move-cell gr-tooltip-anchor'}
                                  title={`${move.san}: ${meta ? meta.label : 'Not analysed'}`}
                                  data-tooltip={`${move.san}: ${meta ? meta.label : 'Not classified'}`}
                                  aria-label={`Move ${move.ply}: ${move.san}, ${meta ? meta.label : 'not classified'}`}
                                  aria-current={isActive ? 'step' : undefined}
                                  onClick={() => navigateReviewTo(move.ply)}
                                >
                                  <span className="gr-move-san">{move.san}</span>
                                  {meta && ['brilliant', 'critical', 'tricky', 'book', 'inaccuracy', 'mistake', 'miss', 'blunder'].includes(displayClassification) ? <span className={`gr-move-badge gr-move-badge-${meta.className}`}>{badge}</span> : null}
                                </button>
                              );
                            })}
                          </div>
                          {branch ? (
                            <div className="gr-inline-variation" aria-label="Alternative moves from this position">
                              <div className="gr-inline-variation-trunk">
                                <span className="gr-inline-variation-label">Alternative</span>
                                <button type="button" className={reviewVariation.cursor === 0 ? 'is-active' : ''} onClick={() => setReviewVariation((prev) => ({ ...prev, cursor: 0 }))} title="Return to the branch starting position">{gameData.moves[reviewVariation.originPly - 1]?.san || 'Start'}</button>
                              </div>
                              <div className="gr-inline-variation-moves">
                                {reviewVariation.moves.map((move, index) => (
                                  <button key={index} type="button" className={reviewVariation.cursor === index + 1 ? 'is-active' : ''}
                                    onClick={() => setReviewVariation((prev) => ({ ...prev, cursor: index + 1 }))}
                                    title={`Go to variation move ${index + 1}`}>
                                    <span>{Math.floor((reviewVariation.originPly + index) / 2) + 1}{(reviewVariation.originPly + index) % 2 ? '...' : '.'}</span> {move}
                                    {variationFeedback && variationFeedback.cursor === index + 1 ? <b className={`gr-variation-rating-${variationFeedback.move.classification}`}>{({best:'★',excellent:'!',good:'✓',inaccuracy:'?!',mistake:'?',blunder:'??',critical:'!'})[variationFeedback.move.classification] || ''}</b> : null}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : null}
                          </React.Fragment>
                        );
                      })
                    ) : (
                      <div className="gr-empty">Load a game to see the move list.</div>
                    )}
                  </div>
                  {!isReviewVariation && showPositionLines && (
                    <div className="gr-review-engine-lines" role="status">
                      <button type="button" onClick={() => setShowPositionLines(false)} aria-label="Hide engine lines" title="Hide engine lines">×</button>
                      {positionEval && positionEval.lines && positionEval.lines.length ? positionEval.lines.map((line, i) => (
                        <div key={i}><strong>{getPositionLabel({ lines: [line] })}</strong> {line.pv.slice(0, 6).join(' ')}</div>
                      )) : <span>{engineState === 'analyzing-position' ? 'Analyzing…' : 'Choose Engine lines in Options to analyze this position.'}</span>}
                    </div>
                  )}
                  {hasFullReview && !isFullReviewProgressActive && <div className="gr-review-graph-area">
                    <OverviewEvaluationGraph positions={gameAnalysis.positions} moves={gameData.moves} selectedPly={currentPly} onNavigate={navigateReviewTo} />
                  </div>}
                  <div className="gr-control-dock gr-review-navigation" aria-label="Move navigation">
                    <button type="button" className="gr-dock-btn gr-tooltip-anchor" onClick={() => navigateReviewTo(0)} aria-label="Jump to the first move" data-tooltip="Jump to first move"><FontAwesomeIcon icon={faFastBackward} /></button>
                    <button type="button" className="gr-dock-btn gr-tooltip-anchor" onClick={() => navigateReviewStep(-1)} aria-label="Review the previous move" data-tooltip="Previous move"><FontAwesomeIcon icon={faStepBackward} /></button>
                    <button type="button" className="gr-dock-btn gr-tooltip-anchor" onClick={() => navigateReviewStep(1)} aria-label="Review the next move" data-tooltip="Next move"><FontAwesomeIcon icon={faStepForward} /></button>
                    <button type="button" className="gr-dock-btn gr-tooltip-anchor" onClick={() => navigateReviewTo(moveCount)} aria-label="Jump to the final move" data-tooltip="Final move"><FontAwesomeIcon icon={faFastForward} /></button>
                  </div>
                  {hasFullReview && !isMultiGameTraining && puzzleQueue.length ? (
                    <div className="gr-review-practice-row">
                      <button
                        type="button"
                        className="gr-button gr-button-primary gr-practice-inline-btn"
                        onClick={handlePracticeThisGame}
                        aria-label="Practice missed moves from this game"
                      >
                        <FontAwesomeIcon icon={faChessKnight} />
                        <span>Practice mistakes ({puzzleQueue.length})</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
            <input ref={fileInputRef} type="file" accept=".pgn,text/plain" onChange={handleUpload} hidden />
          </section>
        </aside>
      </div>

      <ReviewConfetti active={puzzleConfettiActive} />


    </div>
  );
}

export default GameReview;

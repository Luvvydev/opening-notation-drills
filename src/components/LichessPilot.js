import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useHistory, useLocation } from "react-router-dom";
import Chessboard from "chessboardjsx";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faBolt, faRobot, faChessKnight, faChevronRight, faChevronLeft, faChevronDown, faChevronUp } from "@fortawesome/free-solid-svg-icons";
import OnlineGameChat from "./OnlineGameChat";
import { auth } from "../firebase";
import { useAuth } from "../auth/AuthProvider";
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES, getPublicBoardAppearance } from "../theme/boardThemes";
import { loadSettings } from "./openingTrainer/otStorage";
import { ONLINE_PATH, PRESETS, createPilotAuthorization, completePilotAuthorization,
  readPilotSession, restorePilotSession, readPilotActivity, getPilotCooldownMs, readPilotCallback, lichessRequest, registerPilotCancellationMonitor, canNavigateDuringPilotCancellation } from "../online/lichessPilot";
import { PilotController } from "../online/PilotController";
import { displayedClock, legalMoveChoices, premoveChoices, replayPosition, terminalGameResult } from "../online/lichessPosition";
import { completedPilotReview, saveCompletedPilotReview } from "../online/pilotReview";
import "./GameReview.css";
import { startPieceMotion } from "./pieceMotion";
import useReviewBoardWidth from "./useReviewBoardWidth";
import "./EvaluationBar.css";
import "./LichessPilot.css";
import GameResultPopup from "./GameResultPopup";
import { BoardAnnotations, useBoardAnnotations } from "./OnlineBoardAnnotations";
import { useMultiplayerProgression } from "../online/multiplayerProgression";
import { createGameAudio, isLowTime, moveSoundFile, withCheckHighlight } from "./liveGameFeedback";

const RESULT_PREVIEW_REVIEW = { preview: true };
const previewAnalysis = async () => ({ counts: { brilliant: 1, critical: 2, best: 8 }, summary: "Example feedback for layout inspection only." });
function LocalResultPreview({ outcome }) {
  const [open, setOpen] = useState(true);
  const [anchor, setAnchor] = useState(null);
  const width = Math.max(240, Math.min(760, window.innerHeight - 120, window.innerWidth - 32));
  const playerColor = "white";
  return <section className="gr-page gr-page-refresh lichess-pilot" style={{ padding: 24 }}>
    <div style={{ display: "grid", justifyContent: "center", gap: 12 }}>
      <strong>Local result preview (example data)</strong>
      <div ref={setAnchor} style={{ position: "relative", width }}><Chessboard width={width} position={START_POSITION.chess.fen()} draggable={false} showNotation {...BOARD_THEMES[DEFAULT_THEME]} /></div>
      <div className="lp-actions"><button onClick={() => setOpen(true)}>Show result</button><Link className="lp-link" to="/online-play">Return to Play Chess</Link></div>
    </div>
    {open && anchor && <GameResultPopup multiplayer boardAnchor={anchor} playerColor={playerColor}
      title={outcome === "win" ? "You won" : outcome === "loss" ? "You lost" : "Draw"}
      outcome={outcome} reason={outcome === "draw" ? "Draw" : "Checkmate"} detail="Rated · 10+0"
      players={[{ side: "white", name: "You", rating: 1000, won: outcome === "win" }, { side: "black", name: "Opponent", won: outcome === "loss" }]}
      ratingChange={outcome === "win" ? 8 : outcome === "loss" ? -8 : 0}
      review={RESULT_PREVIEW_REVIEW} analyze={previewAnalysis} onReview={() => setOpen(false)} onNewGame={() => setOpen(false)} onClose={() => setOpen(false)} />}
  </section>;
}

const analyzeResult = (review, signal) => import("./GameReview").then(module => module.analyzeFinishedGame(review, signal));

const PLAY_COMPUTER = "/my-games?mode=play";
const START_POSITION = replayPosition("startpos", "");
const PREFERENCE = "chessdrills.onlinePlay.preference.v1";
const getName = player => player?.name || player?.id || (player?.aiLevel ? "Stockfish" : "Opponent");
const presetName = time => time.time === 30 ? "Classical" : "Rapid";
const formatClock = ms => {
  if (ms === null) return "--:--";
  const seconds = Math.ceil(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
};

function readPreference() {
  try {
    const data = JSON.parse(localStorage.getItem(PREFERENCE));
    if (PRESETS.some(p => p.label === data?.preset)) return { preset: data.preset, rated: data.rated === true };
  } catch (_) {}
  return { preset: "10+0", rated: false };
}

function PlayerClock({ state, side, turn, receivedAt, connected, initial, own, gameId, playAudio }) {
  const [now, setNow] = useState(Date.now);
  const running = connected && state?.status === "started" && turn === side;
  const warned = useRef(null);
  useEffect(() => {
    setNow(Date.now());
    if (!running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, [running, receivedAt]);
  const clock = state ? displayedClock(state, side, turn, receivedAt, now, connected) : initial;
  const low = Boolean(state && isLowTime(clock));
  useEffect(() => {
    if (!own || !running || !low || !gameId || warned.current === gameId || clock <= 0) return;
    warned.current = gameId;
    playAudio("tenseconds");
  }, [own, running, low, gameId, clock, playAudio]);
  return <span className={"gr-board-player-clock lp-clock" + (running ? " is-turn" : "") + (low ? " is-low" : "")}>{formatClock(clock)}</span>;
}

function PlayerRow({ player, own, avatar, placement, side, game, position, view, initial, playAudio }) {
  const name = getName(player);
  const initials = name.split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join("");
  const turn = position.chess.turn() === "w" ? "white" : "black";
  return <div className={`gr-board-player gr-board-player-${placement}`}>
    {own && avatar ? <img className="gr-board-player-avatar" src={avatar} alt="" /> :
      <span className="gr-board-player-avatar" aria-hidden="true">{name === "Opponent" ? "?" : initials}</span>}
    <span className="gr-board-player-name" title={name}>{name}</span>
    {Number.isFinite(player?.rating) && <span className="gr-board-player-elo">({player.rating}{player.provisional ? "?" : ""})</span>}
    <PlayerClock state={game?.state} side={side} turn={turn} connected={view.connected}
      receivedAt={view.receivedAt || 0} initial={initial} own={own} gameId={view.gameId} playAudio={playAudio} />
  </div>;
}

function OnlineBoard({ controller, view, settings, width, initial, account, avatar, playAudio, historicalPosition }) {
  const [selected, setSelected] = useState(null);
  const [promotion, setPromotion] = useState(null);
  const { game, color = "white", connected, gameId, premove, optimistic } = view;
  const side = color || "white";
  const livePosition = optimistic || view.position || START_POSITION;
  const position = historicalPosition || livePosition;
  const browsing = Boolean(historicalPosition);
  const appearance = useMemo(() => getPublicBoardAppearance(settings), [settings]);
  const board = useRef(null);
  const previous = useRef(null);
  const skipMotion = useRef(null);
  const activeMotion = useRef(null);
  const interactive = view.phase === "playing" && connected && !browsing;
  const annotations = useBoardAnnotations(gameId, Boolean(gameId) && ["playing", "finished"].includes(view.phase), position.ply);
  const ownTurn = position.chess.turn() === side[0];
  const fen = position.chess.fen();
  const ply = livePosition.ply;
  const lastMove = livePosition.lastMove;
  const liveFen = livePosition.chess.fen();
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { gameId, ply, fen: liveFen, browsing };
    if (browsing !== before?.browsing && activeMotion.current) activeMotion.current.cancel();
    if (!lastMove || !before || before.gameId !== gameId || ply !== before.ply + 1 || before.fen === liveFen) return;
    if (activeMotion.current) activeMotion.current.cancel();
    const uci = lastMove.from + lastMove.to + (lastMove.promotion || "");
    if (skipMotion.current === uci) skipMotion.current = null;
    else if (!browsing && !before.browsing) {
      Promise.resolve().then(() => {
        if (previous.current?.fen !== liveFen || previous.current.browsing || !board.current) return;
        const motion = startPieceMotion(board.current, lastMove);
        activeMotion.current = motion;
        if (motion) motion.finished.then(() => { motion.cancel(); if (activeMotion.current === motion) activeMotion.current = null; });
      });
    }
    if (view.phase === "playing" && !livePosition.chess.in_checkmate()) {
      playAudio(moveSoundFile(lastMove, side[0], livePosition.chess));
    }
  }, [gameId, ply, liveFen, lastMove, side, view.phase, livePosition, playAudio, browsing]);
  const lastPremove = useRef(null);
  useEffect(() => {
    if (premove && premove !== lastPremove.current) playAudio("premove");
    lastPremove.current = premove;
  }, [premove, playAudio]);
  useEffect(() => () => activeMotion.current?.cancel(), []);
  useEffect(() => { setSelected(null); setPromotion(null); skipMotion.current = null; }, [gameId, interactive]);
  useEffect(() => {
    if (selected && position.chess.get(selected)?.color !== side[0]) setSelected(null);
  }, [selected, position, side]);
  useEffect(() => {
    if (!interactive) return undefined;
    const cancel = event => {
      if (event.key === "Escape") { setSelected(null); setPromotion(null); controller.cancelPremove(); }
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [interactive, controller]);

  const choices = (from, to) => ownTurn ? legalMoveChoices(position.chess, from, to) : premoveChoices(position.chess, side[0], from, to);
  const submit = (uci, dragged) => {
    if (controller.canMove()) {
      if (dragged) skipMotion.current = uci;
      void controller.move(uci);
    } else if (!ownTurn) controller.queuePremove(uci);
  };
  const move = (from, to, dragged = false) => {
    if (!interactive || promotion || position.chess.get(from)?.color !== side[0]) return;
    const options = choices(from, to);
    setSelected(null);
    if (options.length === 1) submit(options[0], dragged);
    else if (options.length > 1) setPromotion({ choices: options, dragged });
  };
  const click = square => {
    annotations.clear();
    if (!interactive || promotion) return;
    if (selected === square) setSelected(null);
    else if (selected && !ownTurn && choices(selected, square).length) move(selected, square);
    else if (position.chess.get(square)?.color === side[0]) {
      if (premove) controller.cancelPremove();
      setSelected(square);
    }
    else if (selected) move(selected, square);
    else if (controller) controller.cancelPremove();
  };
  const styles = {};
  if (position.lastMove) for (const sq of [position.lastMove.from, position.lastMove.to]) styles[sq] = { backgroundColor: "rgba(245,196,66,.42)" };
  if (premove && !browsing) for (const sq of [premove.slice(0, 2), premove.slice(2, 4)]) styles[sq] = { ...styles[sq], boxShadow: "inset 0 0 0 4px #ae94ed", backgroundColor: "rgba(129,92,199,.45)" };
  if (selected && interactive) {
    styles[selected] = { ...styles[selected], boxShadow: "inset 0 0 0 3px #f4c542" };
    const targets = ownTurn ? position.chess.moves({ square: selected, verbose: true }).map(move => move.to) :
      Array.from("abcdefgh", file => Array.from("12345678", rank => file + rank)).flat()
        .filter(square => premoveChoices(position.chess, side[0], selected, square).length);
    for (const square of targets) styles[square] = {
      ...styles[square], backgroundImage: "radial-gradient(circle, rgba(20,20,20,.42) 18%, transparent 20%)"
    };
  }
  for (const sq of annotations.squares) styles[sq] = { ...styles[sq], backgroundColor: "rgba(218,45,55,.72)" };
  const top = side === "white" ? "black" : "white";
  const players = game || { [side]: account, [top]: { name: "Opponent" } };
  const rowProps = { game, position: view.position || START_POSITION, view, initial, avatar, playAudio };
  return <div className="gr-board-stack lp-board-stack" style={{ width }}>
    <PlayerRow {...rowProps} player={players[top]} side={top} placement="top" />
    <PlayerRow {...rowProps} player={players[side]} side={side} own placement="bottom" />
    <div className={"lp-board piece-motion-board" + (interactive ? " lp-interactive lp-color-" + side[0] : "")} ref={board} {...annotations.handlers}>
      <Chessboard width={width} position={fen} orientation={side} showNotation
        transitionDuration={0} draggable={interactive && !promotion}
        allowDrag={({ piece }) => interactive && !promotion && piece?.[0] === side[0]}
        onDrop={({ sourceSquare, targetSquare }) => move(sourceSquare, targetSquare, true)}
        onSquareClick={click} squareStyles={withCheckHighlight(styles, position.chess)}
        pieceTheme={PIECE_THEMES[appearance.pieceTheme] || undefined} {...BOARD_THEMES[appearance.boardTheme || DEFAULT_THEME]} />
      <BoardAnnotations arrows={annotations.arrows} side={side} />
      {promotion && interactive && <div className="lp-promotion" role="group" aria-label="Promote pawn">
        {promotion.choices.map(uci => <button key={uci} type="button" onClick={() => { setPromotion(null); submit(uci, promotion.dragged); }}>
          {{ q: "Queen", r: "Rook", b: "Bishop", n: "Knight" }[uci[4]]}
        </button>)}
        <button type="button" onClick={() => setPromotion(null)}>Cancel</button>
      </div>}
    </div>
  </div>;
}

function resultLabel(game, color) {
  if (game.state.winner) return game.state.winner === color ? "You won" : "You lost";
  return terminalGameResult(game.state) === "1/2-1/2" ? "Draw" : "Game ended";
}
function resultReason(game, color) {
  if (game.state.status === "resign" && game.state.winner) return game.state.winner === color ? "Opponent resigned" : "You resigned";
  if (["timeout", "outoftime"].includes(game.state.status) && game.state.winner) return game.state.winner === color ? "Opponent ran out of time" : "You ran out of time";
  return ({ mate: "Checkmate", resign: "Resignation", timeout: "Time expired", outoftime: "Time expired",
    stalemate: "Stalemate", draw: "Draw", aborted: "Game aborted" })[game.state.status] || "Game complete";
}

function MoveHistory({ position, viewedPly, onNavigate, onLive }) {
  const moves = position.chess.history();
  const list = useRef(null);
  const active = viewedPly === null ? moves.length : viewedPly;
  useEffect(() => {
    if (list.current && viewedPly === null) list.current.scrollTop = list.current.scrollHeight;
    else {
      const selectedMove = list.current?.querySelector('[aria-current="step"]');
      if (selectedMove?.scrollIntoView) selectedMove.scrollIntoView({ block: "nearest" });
    }
  }, [moves.length, viewedPly]);
  const moveButton = index => moves[index] ? <button type="button" aria-current={active === index + 1 ? "step" : undefined}
    aria-label={Math.floor(index / 2) + 1 + (index % 2 ? "... " : ". ") + moves[index]}
    onClick={() => onNavigate(index + 1)}>{moves[index]}</button> : <span />;
  return <>
    <div className="lp-move-list" ref={list} aria-label="Game moves">
      {moves.length ? Array.from({ length: Math.ceil(moves.length / 2) }, (_, i) =>
        <div className="lp-move-row" key={i}><span>{i + 1}.</span>{moveButton(i * 2)}{moveButton(i * 2 + 1)}</div>) :
        <p>Moves will appear here.</p>}
    </div>
    <div className="lp-history-controls" role="group" aria-label="Move navigation">
      <button type="button" aria-label="First position" disabled={active === 0} onClick={() => onNavigate(0)}>⏮</button>
      <button type="button" aria-label="Previous move" disabled={active === 0} onClick={() => onNavigate(active - 1)}>‹</button>
      <button type="button" aria-label="Next move" disabled={active >= moves.length} onClick={() => onNavigate(active + 1)}>›</button>
      <button type="button" aria-label="Return to live position" disabled={viewedPly === null} onClick={onLive}>Live</button>
    </div>
    {viewedPly !== null && <small className="lp-history-status" role="status">Viewing previous moves. Return to Live to play.</small>}
  </>;
}

function GamePanel({ controller, view, onReview, onNewGame, canReview, resultOpen, viewedPly, onNavigate, onLive, ownName, playAudio }) {
  const { game, phase, color, position, connected, pending, gameId, premove } = view;
  if (!game) return null;
  const opponentDraw = color === "white" ? game.state.bdraw : game.state.wdraw;
  return <div className="lp-game-panel">
    <div className="lp-game-heading"><strong>{game.rated ? "Rated" : "Casual"} · {game.clock ? Math.round(game.clock.initial / 60000) + "+" + Math.round(game.clock.increment / 1000) : game.perf?.name}</strong>
      <small role="status">{phase === "finished" ? resultReason(game, color) : !connected ? phase === "recover" && !view.reconnecting ? "Reconnect required" : "Reconnecting…" : pending ? "Confirming move…" : position.chess.turn() === color[0] ? "Your turn" : "Opponent's turn"}</small></div>
    {phase === "finished" && !resultOpen && <div className="lp-result-card" role="status">
      <strong>{resultLabel(game, color)}</strong>
      <span>{game.state.winner === "white" ? "1–0" : game.state.winner === "black" ? "0–1" : terminalGameResult(game.state) === "1/2-1/2" ? "½–½" : ""}</span>
    </div>}
    <MoveHistory position={position} viewedPly={viewedPly} onNavigate={onNavigate} onLive={onLive} />
    <OnlineGameChat key={gameId} view={view} controller={controller} ownName={ownName} playAudio={playAudio} />
    {premove && <button className="lp-premove" onClick={() => controller.cancelPremove()}>Premove {premove.slice(0, 2)} to {premove.slice(2, 4)} · Cancel</button>}
    {phase === "finished" ? !resultOpen && <div className="lp-actions">
      {canReview && <button className="lp-primary" onClick={onReview}>Game Review</button>}
      <button onClick={onNewGame}>New Game</button>
      <a className="lp-link" href={"https://lichess.org/" + gameId} target="_blank" rel="noopener noreferrer">View on Lichess</a>
    </div> : <div className="lp-actions" data-command-pending={connected && pending ? "true" : undefined}>
      {!opponentDraw ? <button disabled={!connected || pending} onClick={() => { if (window.confirm("Offer a draw?")) void controller.gameAction("draw/yes"); }}>Offer draw</button> :
        <><button disabled={!connected || pending} onClick={() => controller.gameAction("draw/yes")}>Accept draw</button>
          <button disabled={!connected || pending} onClick={() => controller.gameAction("draw/no")}>Decline draw</button></>}
      {position.ply < 2 && <button disabled={!connected || pending} onClick={() => { if (window.confirm("Abort this game?")) void controller.gameAction("abort"); }}>Abort</button>}
      <button disabled={!connected || pending} onClick={() => { if (window.confirm("Resign this game?")) void controller.gameAction("resign"); }}>Resign</button>
    </div>}
  </div>;
}

function useCooldown() {
  const [remaining, setRemaining] = useState(getPilotCooldownMs);
  useEffect(() => {
    const timer = setInterval(() => setRemaining(getPilotCooldownMs()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.ceil(remaining / 1000);
}

function PlayWorkspace({ session, user, userDoc, onReauthorize, busy, error, initialOnline, active = true, onBackgroundSettled }) {
  const history = useHistory();
  const [view, setView] = useState({ phase: session ? "checking" : "idle", error: "" });
  const controllerRef = useRef(null);
  const [preference, setPreference] = useState(readPreference);
  const { preset, rated } = preference;
  const [online, setOnline] = useState(initialOnline);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const [width, setBoardWidth] = useState(500);
  const frame = useRef(null);
  const workspace = useRef(null);
  const settings = useMemo(() => loadSettings(DEFAULT_THEME), []);
  const cooldown = useCooldown();
  const audio = useRef(null);
  if (!audio.current) audio.current = createGameAudio();
  const playAudio = React.useCallback(file => audio.current.play(file, loadSettings(DEFAULT_THEME).playSounds), []);
  useEffect(() => {
    const prepare = () => audio.current.prepare(loadSettings(DEFAULT_THEME).playSounds);
    window.addEventListener("pointerdown", prepare, { passive: true });
    window.addEventListener("keydown", prepare);
    return () => {
      window.removeEventListener("pointerdown", prepare);
      window.removeEventListener("keydown", prepare);
      audio.current.stop();
    };
  }, []);
  const seenGame = useRef(session ? readPilotActivity(session.uid)?.gameId || null : null);
  const seenResult = useRef(null);
  const lastAuthoritative = useRef(null);
  const originalTitle = useRef(null);
  useEffect(() => {
    const clear = () => {
      if (originalTitle.current !== null) document.title = originalTitle.current;
      originalTitle.current = null;
    };
    const visible = () => { if (!document.hidden) clear(); };
    document.addEventListener("visibilitychange", visible);
    return () => { document.removeEventListener("visibilitychange", visible); clear(); };
  }, []);
  useEffect(() => {
    const notify = label => {
      if (!document.hidden) return;
      if (originalTitle.current === null) originalTitle.current = document.title;
      document.title = label + " | ChessDrills";
    };
    if (view.phase === "playing" && view.gameId) {
      const before = lastAuthoritative.current;
      const ply = view.position?.ply || 0;
      if (seenGame.current !== view.gameId) {
        seenGame.current = view.gameId;
        playAudio("game-start");
        notify("Opponent found");
      } else if (before?.id === view.gameId && ply > before.ply &&
          view.position?.lastMove?.color !== view.color?.[0] && view.position?.chess.turn() === view.color?.[0]) {
        notify("Your turn");
      }
      lastAuthoritative.current = { id: view.gameId, ply };
    }
    if (view.phase === "finished" && view.gameId && seenResult.current !== view.gameId) {
      seenResult.current = view.gameId;
      const result = resultLabel(view.game, view.color);
      if (result !== "Game ended") playAudio(result === "Draw" ? "game-draw" : "game-end");
      notify(result);
    }
  }, [view, playAudio]);
  useReviewBoardWidth({ boardFrameRef: frame, workspaceRef: workspace, setBoardWidth, active });
  const time = PRESETS.find(p => p.label === preset);
  useEffect(() => { try { localStorage.setItem(PREFERENCE, JSON.stringify(preference)); } catch (_) {} }, [preference]);
  useEffect(() => {
    if (!session) return undefined;
    const controller = new PilotController(session, next => {
      // An accepted late match takes priority over navigation, including engine pages.
      if (onBackgroundSettled && history.location.pathname !== ONLINE_PATH && readPilotActivity(session.uid) &&
          (next.gameId || next.phase === "recover")) history.replace(ONLINE_PATH);
      setView(next);
    }, () => auth.currentUser?.uid === session.uid);
    const unregister = registerPilotCancellationMonitor(session.uid, () => controller.canLeaveCanceledSeek());
    controllerRef.current = controller;
    void controller.start();
    return () => { unregister(); controller.stop(); controllerRef.current = null; };
  }, [session, history, onBackgroundSettled]);
  useEffect(() => {
    if (!active && view.phase === "idle" && !view.cancelingSeek && !readPilotActivity(session?.uid) && onBackgroundSettled) onBackgroundSettled();
  }, [active, view.phase, view.cancelingSeek, session, onBackgroundSettled]);
  useEffect(() => {
    if (view.phase === "idle" || (view.cancelingSeek && !view.queuedSearch)) setMessage("");
  }, [view.phase, view.cancelingSeek, view.queuedSearch]);
  useEffect(() => {
    if (!session) return undefined;
    return history.block(next => {
      if (next.pathname === ONLINE_PATH || canNavigateDuringPilotCancellation(session.uid)) return undefined;
      const phase = controllerRef.current?.state.phase;
      if (readPilotActivity(session.uid) || controllerRef.current?.state.cancelingSeek || ["seeking", "canceling", "opening", "playing"].includes(phase)) {
        setMessage("Finish or cancel the online game before leaving this page.");
        return false;
      }
      return undefined;
    });
  }, [history, session]);
  const controller = controllerRef.current;
  const completed = useMemo(() => session && view.phase === "finished" ? completedPilotReview(session.uid, session.account, view) : null, [session, view]);
  const [dismissedResult, setDismissedResult] = useState(null);
  const resultOpen = active && view.phase === "finished" && !!view.game && dismissedResult !== view.gameId;
  const [exportedRating, setExportedRating] = useState(null);
  const gameId = view.gameId;
  const [historyCursor, setHistoryCursor] = useState(null);
  const livePly = view.position?.ply || 0;
  const viewedPly = historyCursor?.phase === view.phase && historyCursor?.gameId === gameId && historyCursor.ply < livePly ? historyCursor.ply : null;
  const historicalPosition = useMemo(() => viewedPly === null ? null :
    replayPosition(view.game.initialFen, view.game.state.moves.trim().split(/\s+/).slice(0, viewedPly).join(" ")), [viewedPly, view.game]);
  const navigate = React.useCallback(ply => {
    setHistoryCursor(ply >= livePly ? null : { gameId, phase: view.phase, ply: Math.max(0, ply) });
  }, [gameId, livePly, view.phase]);
  const goLive = React.useCallback(() => setHistoryCursor(null), []);
  useEffect(() => { setHistoryCursor(null); }, [gameId, view.phase]); // reset between matches and at the result
  useEffect(() => {
    if (!active || !view.game || resultOpen) return undefined;
    const onKey = event => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.target?.closest?.("input, textarea, select, [contenteditable=true]")) return;
      const active = viewedPly === null ? livePly : viewedPly;
      if (event.key === "ArrowLeft") navigate(active - 1);
      else if (event.key === "ArrowRight") navigate(active + 1);
      else if (event.key === "Home") navigate(0);
      else if (event.key === "End") goLive();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, view.game, resultOpen, viewedPly, livePly, navigate, goLive]);
  useMultiplayerProgression(session, view);
  const directRating = view.game?.[view.color]?.ratingDiff;
  const ratedGame = view.game?.rated;
  useEffect(() => {
    if (!resultOpen || !ratedGame || Number.isFinite(directRating) || !gameId || !completed) return undefined;
    const ctrl = new AbortController();
    // One terminal-game export: rating differences are not guaranteed in Board streams.
    lichessRequest("/game/export/" + gameId + "?clocks=false&evals=false&opening=false", {
      signal: ctrl.signal, accept: "application/json"
    }).then(response => response.json()).then(game => {
      if (!ctrl.signal.aborted && game.id === gameId && Number.isFinite(game.players?.[completed.color]?.ratingDiff)) {
        setExportedRating({ id: gameId, value: game.players[completed.color].ratingDiff });
      }
    }).catch(() => {});
    return () => ctrl.abort();
  }, [resultOpen, ratedGame, directRating, gameId, completed]);
  const openReview = React.useCallback(() => {
    if (!completed || auth.currentUser?.uid !== completed.uid || !saveCompletedPilotReview(completed)) {
      setMessage("Could not open this game automatically. Try again.");
      return;
    }
    history.push("/my-games?onlineGame=" + completed.id);
  }, [completed, history]);
  const newGame = () => { setDismissedResult(null); setExportedRating(null); setMessage(""); setOnline(true); if (controller) controller.newGame(); };
  const accountName = session?.account.username || userDoc?.trainingAccounts?.lichess || userDoc?.username || userDoc?.displayName || user?.displayName || "You";
  const rating = (view.ratings || session?.account?.ratings)?.[time.time === 30 ? "classical" : "rapid"];
  const account = { name: accountName, rating };
  const showGame = Boolean(view.game && view.position && controller);
  const settling = Boolean(view.cancelingSeek);
  const finding = view.phase === "seeking" || Boolean(settling && view.queuedSearch);
  const idle = !session || (!finding && (view.phase === "idle" || settling));
  const canReview = Boolean(completed);
  // Keep the controller alive, not the interactive board or its drag/drop backend.
  if (!active) return null;
  return <section className="gr-page gr-page-refresh lichess-pilot">
    <div className="gr-shell gr-shell-review gr-shell-with-players gr-shell-overview" ref={workspace}>
      <div className="gr-stage-shell"><section className="gr-stage-card gr-stage-card-board"><div className="gr-stage-board-only">
        <div className="gr-board-frame gr-board-with-players" ref={frame}>
          <div className="position-eval lp-rail-spacer" aria-hidden="true" />
          <OnlineBoard controller={controller} view={view} settings={settings} width={width} initial={time.time * 60000}
            account={account} avatar={userDoc?.avatar?.dataUrl || user?.photoURL} playAudio={playAudio} historicalPosition={historicalPosition} />
        </div>
      </div></section></div>
      <aside className="gr-sidebar"><section className={"gr-panel gr-sidebar-shell lp-panel" + (idle && !online ? " lp-mode-panel" : "")} style={{ "--gr-sidebar-target-height": width + "px" }}>
        <div className="gr-sidebar-topbar"><div className="gr-sidebar-title-wrap"><h2>{idle && !online && <FontAwesomeIcon icon={faChessKnight} className="lp-heading-icon" />} {showGame ? "Online Game" : online ? "Play Online" : "Play Chess"}</h2></div>
          {idle && online && <button className="lp-back" onClick={() => { setOnline(false); setExpanded(false); }}><FontAwesomeIcon icon={faChevronLeft} /> Back</button>}
        </div>
        <div className="lp-panel-content">
          {(error || message || view.error) && <p className="lp-notice" role="alert">{message || error || (cooldown ? (view.gameId ? "Lichess temporarily unavailable. Reconnect in " : "Matchmaking temporarily unavailable. Try again in ") + cooldown + "s." : view.error)}</p>}
          {showGame && <GamePanel controller={controller} view={view} onReview={openReview} onNewGame={newGame} canReview={canReview} resultOpen={resultOpen} viewedPly={viewedPly} onNavigate={navigate} onLive={goLive} ownName={accountName} playAudio={playAudio} />}
          {idle && !online && <div className="lp-play-options">
            <button onClick={() => setOnline(true)}><span className="lp-mode-icon lp-online-icon" aria-hidden="true"><FontAwesomeIcon icon={faBolt} /></span><span><strong>Play Online</strong><small>Find a real opponent</small></span><FontAwesomeIcon className="lp-mode-chevron" icon={faChevronRight} /></button>
            {(!readPilotActivity(user.uid) || canNavigateDuringPilotCancellation(user.uid)) && <Link to={PLAY_COMPUTER}><span className="lp-mode-icon lp-computer-icon" aria-hidden="true"><FontAwesomeIcon icon={faRobot} /></span><span><strong>Play Computer</strong><small>Practice against the computer</small></span><FontAwesomeIcon className="lp-mode-chevron" icon={faChevronRight} /></Link>}
          </div>}
          {idle && online && <div className="lp-setup">
            <button className="lp-time-select" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}><strong>{preset} <small>{presetName(time)}</small></strong><FontAwesomeIcon icon={expanded ? faChevronUp : faChevronDown} /></button>
            {expanded && <div className="lp-presets" role="group" aria-label="Time control">
              {PRESETS.map(item => <button key={item.label} aria-pressed={item.label === preset} onClick={() => { setPreference(p => ({ ...p, preset: item.label })); setExpanded(false); }}><strong>{item.label}</strong><small>{presetName(item)}</small></button>)}
            </div>}
            <div className="lp-mode" role="group" aria-label="Game type">
              <button aria-pressed={!rated} onClick={() => setPreference(p => ({ ...p, rated: false }))}>Casual</button>
              <button aria-pressed={rated} onClick={() => setPreference(p => ({ ...p, rated: true }))}>Rated</button>
            </div>
            {session ? <button className="lp-primary" disabled={Boolean(cooldown)} onClick={() => { setMessage(""); setExpanded(false); if (!getPilotCooldownMs() && controller) void controller.seek(preset, rated); }}>{cooldown ? "Try again in " + cooldown + "s" : "Start Game"}</button> :
              <button className="lp-primary" disabled={busy || Boolean(cooldown)} onClick={onReauthorize}>{busy ? "Connecting…" : "Connect Lichess"}</button>}
          </div>}
          {!showGame && finding && <div className="lp-setup"><div className="lp-searching"><span className="lp-spinner" /><strong>Finding opponent…</strong><small>{preset} · {rated ? "Rated" : "Casual"}</small>{view.queuedSearch && <small>{view.coolingDown ? (cooldown ? "Retrying in " + cooldown + "s" : "Waiting for Lichess…") : "Preparing search…"}</small>}</div><button onClick={() => controller?.cancelSeek()}>Cancel matchmaking</button></div>}
          {!showGame && !settling && view.phase === "canceling" && <div className="lp-searching" role="status"><span className="lp-spinner" /><strong>Canceling matchmaking…</strong><small>Waiting for the previous search to close.</small></div>}
          {!showGame && !settling && session && ["checking", "opening"].includes(view.phase) && <div className="lp-searching" role="status"><span className="lp-spinner" />{view.phase === "checking" ? "Checking for ongoing games…" : "Connecting to game…"}</div>}
          {view.phase === "recover" && <div className="lp-setup"><button className="lp-primary" disabled={Boolean(cooldown)} onClick={() => { if (!getPilotCooldownMs() && controller) controller.reconnect(); }}>{cooldown ? "Reconnect in " + cooldown + "s" : "Reconnect"}</button>
            {view.needsAuthorization && <button disabled={Boolean(cooldown)} onClick={onReauthorize}>Authorize Lichess again</button>}
            <a className="lp-link" href={view.gameId ? "https://lichess.org/" + view.gameId : "https://lichess.org/"} target="_blank" rel="noopener noreferrer">Continue on Lichess</a></div>}
        </div>
        {(!idle || session) && <footer className="lp-footer">{!idle && <small>Powered by Lichess</small>}{idle && session && <Link className="lp-link lp-manage-connection" to="/profile#chess-accounts">Manage connection</Link>}</footer>}
      </section></aside>
    </div>
    {resultOpen && <GameResultPopup key={gameId}
      title={resultLabel(view.game, view.color)}
      outcome={view.game.state.winner ? (view.game.state.winner === view.color ? "win" : "loss") : resultLabel(view.game, view.color) === "Draw" ? "draw" : "neutral"}
      reason={resultReason(view.game, view.color)}
      detail={(view.game.rated ? "Rated" : "Casual") + (view.game.clock ? " · " + Math.round(view.game.clock.initial / 60000) + "+" + Math.round(view.game.clock.increment / 1000) : "")}
      players={["white", "black"].map(side => ({ side, name: getName(view.game[side]), won: view.game.state.winner === side,
        rating: view.game[side]?.rating, provisional: view.game[side]?.provisional,
        avatar: side === view.color ? userDoc?.avatar?.dataUrl || user?.photoURL : null }))}
      ratingChange={view.game.rated ? (Number.isFinite(directRating) ? directRating : exportedRating?.id === gameId ? exportedRating.value : null) : null}
      multiplayer boardAnchor={frame.current?.querySelector(".lp-board")} coachTheme={settings.coachTheme} playerColor={view.color} review={completed} analyze={analyzeResult} onReview={canReview ? openReview : null} onNewGame={newGame} onClose={() => setDismissedResult(gameId)} />}
  </section>;
}

function PilotForAccount({ uid, hint, user, userDoc, active, onBackgroundSettled }) {
  const location = useLocation();
  const history = useHistory();
  const initialQuery = useRef(location.search || readPilotCallback(uid));
  const initialOnline = useRef(/[?&](code|error)=/.test(initialQuery.current) || Boolean(readPilotActivity(uid)));
  const [session, setSession] = useState(() => readPilotSession(uid));
  const [busy, setBusy] = useState(() => /[?&](code|error)=/.test(initialQuery.current) || !readPilotSession(uid));
  const [error, setError] = useState("");
  useEffect(() => {
    if (!/[?&](code|error)=/.test(initialQuery.current)) {
      if (readPilotSession(uid)) { setBusy(false); return undefined; }
      const ctrl = new AbortController();
      restorePilotSession(uid, () => !ctrl.signal.aborted && auth.currentUser?.uid === uid)
        .then(saved => { if (!ctrl.signal.aborted) setSession(saved); })
        .catch(err => { if (!ctrl.signal.aborted) setError(err.message); })
        .finally(() => { if (!ctrl.signal.aborted) setBusy(false); });
      return () => ctrl.abort();
    }
    const search = initialQuery.current;
    initialQuery.current = "";
    history.replace(ONLINE_PATH);
    const ctrl = new AbortController();
    completePilotAuthorization(uid, search, ctrl.signal, () => auth.currentUser?.uid === uid)
      .then(result => {
        if (ctrl.signal.aborted || auth.currentUser?.uid !== uid) return;
        setSession(result.session);
        if (result.returnToProfile && !readPilotActivity(uid)) history.replace("/profile#chess-accounts");
      }).catch(err => { if (!ctrl.signal.aborted) setError(err.message); })
      .finally(() => { if (!ctrl.signal.aborted) setBusy(false); });
    return () => ctrl.abort();
  }, [uid, history]);
  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      if (!readPilotSession(uid)) {
        const saved = await restorePilotSession(uid, () => auth.currentUser?.uid === uid);
        if (saved) { setSession(saved); setBusy(false); return; }
      }
      const url = await createPilotAuthorization(uid, hint);
      if (auth.currentUser?.uid === uid) window.location.assign(url);
    } catch (err) { setError(err.message); setBusy(false); }
  };
  return <PlayWorkspace session={session} user={user} userDoc={userDoc} onReauthorize={connect} busy={busy} error={error} initialOnline={initialOnline.current} active={active} onBackgroundSettled={onBackgroundSettled} />;
}

export default function LichessPilot({ active = true, onBackgroundSettled } = {}) {
  const { user, userDoc } = useAuth();
  const location = useLocation();
  const preview = new URLSearchParams(location.search).get("preview");
  if (process.env.NODE_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) && active && ["win", "loss", "draw"].includes(preview)) {
    return <LocalResultPreview key={preview} outcome={preview} />;
  }
  return user?.uid ? <PilotForAccount key={user.uid} uid={user.uid} hint={userDoc?.trainingAccounts?.lichess || ""} user={user} userDoc={userDoc} active={active} onBackgroundSettled={onBackgroundSettled} /> : null;
}

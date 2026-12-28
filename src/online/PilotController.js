import { lichessRequest, readNdjson, drainSeek, seekBody, validGameId,
  readPilotActivity, savePilotActivity, clearPilotActivity, savePilotRatings, getPilotCooldownMs } from "./lichessPilot";
import { gameIsLive, legalMoveChoices, premoveChoices, playerColor, replayPosition } from "./lichessPosition";

const isRealtimeStandard = game => game?.variant?.key === "standard" &&
  game?.compat?.board !== false && ["rapid", "classical"].includes(game.speed) && validGameId(game.gameId || game.id);

// A browser can close its reader before Lichess releases the server-side seek.
// This conservative pilot interval is not a server acknowledgement.
export const SEEK_RELEASE_GRACE_MS = 10000;
export const LIVE_RECONNECT_DELAYS_MS = [1000, 3000, 7000];
const LIVE_STABLE_MS = 30000;
export const LIVE_CONNECT_TIMEOUT_MS = 12000;

export class PilotController {
  constructor(session, onChange, isOwner = () => true) {
    this.session = session;
    this.onChange = onChange;
    this.isOwner = isOwner;
    this.state = { phase: "checking", game: null, position: null, color: null, receivedAt: 0,
      connected: false, pending: false, error: "", gameId: null, optimistic: null, premove: null, cancelingSeek: false, queuedSearch: null, coolingDown: false, chat: [], chatSending: false, chatError: "" };
    this.alive = true;
    this.chatSequence = 0;
    this.controllers = new Set();
    this.liveReconnectAttempts = 0;
    this.liveConnectedAt = null;
  }

  current() { return this.alive && this.isOwner(); }

  update(patch) {
    if (!this.current()) return;
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  controller() {
    const controller = new AbortController();
    this.controllers.add(controller);
    return controller;
  }

  release(controller) { this.controllers.delete(controller); }

  request(path, options = {}) {
    if (!this.current()) return Promise.reject(new Error("ChessDrills session changed."));
    return lichessRequest(path, { ...options, token: this.session.token });
  }

  fail(error, reconnecting = false) {
    if (!this.current()) return;
    this.update({ phase: "recover", connected: false, pending: false, optimistic: null, premove: null,
      cancelingSeek: false, queuedSearch: null, coolingDown: false, reconnecting, chatSending: false, needsAuthorization: error?.status === 401,
      error: error?.message || "Online connection was interrupted. Reconnect before continuing." });
  }

  clearLiveReconnect() {
    clearTimeout(this.liveReconnectTimer);
    this.liveReconnectTimer = null;
  }

  failLiveGame(error) {
    const id = this.state.gameId;
    if (!this.current() || !validGameId(id) || this.state.phase === "finished") return;
    // Discard unconfirmed local moves and commands. Recovery only opens a new
    // stream and never resubmits a move, resignation or draw action.
    this.clearLiveReconnect();
    this.clearCommandTimer();
    if (this.gameStream) this.gameStream.abort();
    if (this.command) this.command.ctrl.abort();
    this.command = null;
    if (this.chatRequest) this.chatRequest.abort();
    this.chatRequest = null;
    if (this.liveConnectedAt !== null && Date.now() - this.liveConnectedAt >= LIVE_STABLE_MS) {
      this.liveReconnectAttempts = 0;
    }
    this.liveConnectedAt = null;
    const status = error?.status;
    const retryable = error?.retryable !== false && (status == null || status === 429 || status >= 500);
    const retryDelay = retryable ? LIVE_RECONNECT_DELAYS_MS[this.liveReconnectAttempts] : undefined;
    if (retryDelay !== undefined) {
      this.liveReconnectAttempts += 1;
      const delay = Math.max(retryDelay, getPilotCooldownMs(), status === 429 ? 60000 : 0);
      this.liveReconnectTimer = setTimeout(() => {
        this.liveReconnectTimer = null;
        if (this.current() && this.state.phase === "recover" && this.state.gameId === id) void this.openGame(id, true);
      }, delay);
      this.fail({ status, message: status === 429 ? "Lichess rate limit reached. Reconnecting after the cooldown." : "Connection interrupted. Reconnecting automatically…" }, true);
    } else {
      this.fail(error);
    }
  }

  async start() {
    if (!this.current()) return;
    const remembered = readPilotActivity(this.session.uid);
    if (remembered?.gameId) { void this.openGame(remembered.gameId); return; }
    return this.checkOngoing(undefined, undefined, true);
  }

  async checkOngoing(stillValid = () => true, beforeOpen = () => {}, refreshRatings = false, deferRateLimit = false) {
    if (!this.current()) return;
    this.update({ phase: "checking", connected: false, pending: false });
    if (this.ongoingCheck) this.ongoingCheck.abort();
    const ctrl = this.controller();
    this.ongoingCheck = ctrl;
    const active = () => this.current() && this.ongoingCheck === ctrl && !ctrl.signal.aborted && stillValid();
    try {
      const data = await (await this.request("/api/account/playing?nb=50", { signal: ctrl.signal })).json();
      if (!active()) return;
      if (!Array.isArray(data.nowPlaying)) throw new Error("Lichess did not return ongoing games.");
      const live = data.nowPlaying.filter(game => game?.speed !== "correspondence");
      if (live.length === 1 && isRealtimeStandard(live[0])) { beforeOpen(); void this.openGame(live[0].gameId || live[0].id); return; }
      if (live.length) {
        savePilotActivity(this.session.uid, null);
        this.fail(new Error("Finish your other live Lichess games before starting a pilot game."));
        return;
      }
      clearPilotActivity(this.session.uid);
      if (refreshRatings && !this.session.account.ratings) {
        try {
          const account = await (await this.request("/api/account", { signal: ctrl.signal })).json();
          if (!active()) return;
          const ratings = savePilotRatings(this.session.uid, account);
          if (ratings) {
            this.session = { ...this.session, account: { ...this.session.account, ratings } };
            this.update({ ratings });
          }
        } catch (_) { /* An unavailable rating must not prevent play. */ }
      }
      if (!active()) return;
      this.update({ phase: "idle", game: null, position: null, gameId: null, color: null, connected: false, needsAuthorization: false });
    } catch (error) {
      if (active()) {
        if (deferRateLimit && error?.status === 429) return error;
        this.fail(error);
      }
    } finally {
      if (this.ongoingCheck === ctrl) this.ongoingCheck = null;
      this.release(ctrl);
    }
  }

  closeEventStream() {
    const stream = this.eventStream;
    this.eventStream = null;
    if (stream) stream.ctrl.abort();
  }

  cancelSeekTransport(queue) {
    // If headers have arrived, let drainSeek cancel the reader gracefully.
    // Otherwise abort the pending fetch as well.
    queue.read.abort();
    if (!queue.reading) queue.seek.abort();
  }

  async ensureEventStream() {
    if (this.eventStream?.opened && !this.eventStream.ctrl.signal.aborted) return true;
    const stream = { ctrl: this.controller(), opened: false };
    this.eventStream = stream;
    const active = () => this.current() && this.eventStream === stream && !stream.ctrl.signal.aborted;
    const ended = error => {
      if (active()) {
        this.eventStream = null;
        const queue = this.queue;
        if (queue && !queue.matched) {
          if (!queue.canceled) queue.error = error || new Error("The matchmaking event stream closed. Checking for a game.");
          this.cancelSeekTransport(queue);
        }
      }
      this.release(stream.ctrl);
    };
    try {
      const response = await this.request("/api/stream/event", { signal: stream.ctrl.signal, accept: "application/x-ndjson" });
      if (!active()) { this.release(stream.ctrl); return false; }
      stream.opened = true;
      const listen = readNdjson(response, event => {
        if (!active() || event.type !== "gameStart" || !isRealtimeStandard(event.game)) return;
        // This includes a match arriving while cancellation or reconciliation is pending.
        const queue = this.queue;
        if (queue) {
          queue.matched = true;
          this.cancelSeekTransport(queue);
          if (queue.finishWait) queue.finishWait();
        }
        void this.openGame(event.game.gameId || event.game.id);
      }, stream.ctrl.signal);
      void listen.then(() => ended()).catch(ended);
      return active();
    } catch (error) {
      const report = active();
      ended(error);
      if (report) throw error;
      return false;
    }
  }

  // Open the event stream first for instant matches, then keep it across searches.
  async seek(label, rated, retried = false) {
    if (!this.current() || getPilotCooldownMs() > 0) return;
    if (this.queue) {
      // Accept one replacement intent without opening another server-side seek.
      if (!this.state.cancelingSeek || this.queue.matched || this.queue.nextSeek) return;
      try { seekBody(label, rated); } catch (_) { return; }
      this.queue.nextSeek = { label, rated };
      this.update({ queuedSearch: this.queue.nextSeek });
      return;
    }
    if (this.state.phase !== "idle") return;
    let body;
    try {
      body = seekBody(label, rated);
      savePilotActivity(this.session.uid, null);
    } catch (error) { this.fail(error); return; }
    const queue = { seek: this.controller(), read: this.controller(), matched: false, canceled: false, posted: false, reading: false };
    this.queue = queue;
    this.update({ phase: "seeking", error: "", game: null, cancelingSeek: false, queuedSearch: null, coolingDown: false });
    const active = () => this.current() && this.queue === queue && !queue.matched;
    try {
      const ready = await this.ensureEventStream();
      if (!active() || queue.canceled || !ready || queue.read.signal.aborted) return;
      queue.posted = true;
      const response = await this.request("/api/board/seek", { method: "POST", body, signal: queue.seek.signal });
      queue.reading = true;
      await drainSeek(response, queue.read.signal);
    } catch (error) {
      if (active() && (!queue.canceled || error?.status === 429 || error?.status === 401) && !queue.error) queue.error = error;
    } finally {
      // No new seek may start while the previous transport is closing.
      queue.seek.abort();
      queue.read.abort();
      this.release(queue.seek);
      this.release(queue.read);
      if (active()) {
        if (queue.error?.status === 401) {
          this.fail(queue.error);
        } else {
          let limited = queue.error?.status === 429 || getPilotCooldownMs() > 0;
          if (!limited) {
            const settle = queue.posted && (queue.canceled || queue.error) ? SEEK_RELEASE_GRACE_MS : 350;
            this.update({ phase: queue.posted && (queue.canceled || queue.error) ? "canceling" : "checking",
              error: queue.error?.message || "" });
            // Keep listening for a late gameStart while the old seek closes.
            await this.waitForSeek(queue, settle);
            if (active()) {
              limited = getPilotCooldownMs() > 0;
              if (!limited) limited = Boolean(await this.checkOngoing(active, () => { queue.matched = true; }, false, true));
            }
          }
          if (active() && limited) {
            // Preserve one requested search, not an endless automatic retry loop.
            if (!queue.canceled && !retried) queue.nextSeek = { label, rated };
            queue.canceled = true;
            queue.autoRetry = true;
            this.update({ phase: "canceling", cancelingSeek: true, queuedSearch: queue.nextSeek || null,
              coolingDown: true, error: "" });
            // A 429 always requires at least the provider's stored cooldown.
            await this.waitForSeek(queue, getPilotCooldownMs() || 60000);
            while (active() && getPilotCooldownMs() > 0) await this.waitForSeek(queue, getPilotCooldownMs());
            if (active()) {
              this.update({ coolingDown: false });
              const error = await this.checkOngoing(active, () => { queue.matched = true; }, false, true);
              if (error && active()) this.fail(error);
            }
          }
        }
      }
      if (this.queue === queue) {
        this.queue = null;
        const next = queue.nextSeek;
        if (this.current() && !queue.matched && next && this.state.phase === "idle" && getPilotCooldownMs() === 0) {
          void this.seek(next.label, next.rated, queue.autoRetry === true);
        } else if (this.state.cancelingSeek || this.state.queuedSearch) {
          this.update({ cancelingSeek: false, queuedSearch: null, coolingDown: false });
        }
      }
    }
  }

  waitForSeek(queue, ms) {
    return new Promise(resolve => {
      const finish = () => { clearTimeout(timer); queue.finishWait = null; resolve(); };
      const timer = setTimeout(finish, ms);
      queue.finishWait = finish;
    });
  }

  canLeaveCanceledSeek() {
    return Boolean(this.current() && this.queue?.canceled && !this.queue.matched &&
      !this.queue.nextSeek && this.state.cancelingSeek && !this.state.gameId);
  }

  cancelSeek() {
    const queue = this.queue;
    if (!queue || queue.matched) return;
    if (queue.canceled && this.state.cancelingSeek) {
      queue.nextSeek = null;
      queue.autoRetry = false;
      this.update({ queuedSearch: null });
      return;
    }
    if (this.state.phase !== "seeking") return;
    queue.canceled = true;
    this.update({ phase: "canceling", error: "", cancelingSeek: true });
    this.cancelSeekTransport(queue);
    // If cancellation happened before the event stream even opened, no seek was sent.
    if (!queue.posted && !this.eventStream?.opened) this.closeEventStream();
  }

  async openGame(id, automatic = false) {
    if (!this.current() || !validGameId(id)) return;
    this.clearLiveReconnect();
    if (!automatic || this.state.gameId !== id) this.liveReconnectAttempts = 0;
    this.liveConnectedAt = null;
    this.closeEventStream();
    if (this.ongoingCheck) this.ongoingCheck.abort();
    if (this.gameStream) this.gameStream.abort();
    const ctrl = this.controller();
    this.gameStream = ctrl;
    const active = () => this.current() && this.gameStream === ctrl && !ctrl.signal.aborted;
    let handshakeTimer;
    const clearHandshake = () => clearTimeout(handshakeTimer);
    ctrl.signal.addEventListener("abort", clearHandshake, { once: true });
    this.clearCommandTimer();
    if (this.command) this.command.ctrl.abort();
    this.command = null;
    try {
      savePilotActivity(this.session.uid, id);
      const sameGame = this.state.gameId === id;
      if (this.chatRequest) this.chatRequest.abort();
      this.chatRequest = null;
      const replay = new Map();
      if (sameGame) for (const line of this.state.chat || []) {
        const key = JSON.stringify([line.username, line.text]);
        replay.set(key, (replay.get(key) || 0) + 1);
      }
      this.update({ phase: "opening", gameId: id, reconnecting: false, needsAuthorization: false, ...(sameGame ? {} : { game: null, position: null, color: null, chat: [] }), chatSending: false, chatError: "",
        connected: false, pending: false, optimistic: null, premove: null, error: "", cancelingSeek: false, queuedSearch: null, coolingDown: false });
      while (active() && getPilotCooldownMs() > 0) {
        await new Promise(resolve => {
          const finish = () => {
            clearTimeout(timer);
            ctrl.signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, getPilotCooldownMs());
          ctrl.signal.addEventListener("abort", finish, { once: true });
        });
      }
      if (!active()) return;
      handshakeTimer = setTimeout(() => {
        if (active()) this.failLiveGame(new Error("Lichess did not return the initial game state. Reconnect to try again."));
      }, LIVE_CONNECT_TIMEOUT_MS);
      const response = await this.request("/api/board/game/stream/" + id, {
        signal: ctrl.signal, accept: "application/x-ndjson"
      });
      if (!active()) return;
      let receivedFull = false;
      await readNdjson(response, event => {
        if (!active()) return;
        if (event.type === "gameFull") {
          const color = playerColor(event, this.session.account.id);
          if (!color || event.id !== id || !isRealtimeStandard(event)) {
            throw Object.assign(new Error("This game is outside the supported pilot format. Finish it on Lichess."), { retryable: false });
          }
          receivedFull = true;
          clearHandshake();
          this.applyGame(event, color);
          if (this.state.phase === "playing" && this.liveConnectedAt === null) this.liveConnectedAt = Date.now();
          if (this.state.phase === "finished") ctrl.abort();
        } else if (event.type === "chatLine" && event.room === "player") {
          if (typeof event.username !== "string" || typeof event.text !== "string" || !event.text.trim()) return;
          const key = JSON.stringify([event.username, event.text]);
          if (replay.get(key)) { replay.set(key, replay.get(key) - 1); return; }
          this.update({ chat: [...(this.state.chat || []), { id: ++this.chatSequence, username: event.username.slice(0, 80), text: event.text.slice(0, 1000) }].slice(-200) });
        } else if (event.type === "gameState") {
          replay.clear();
          if (!receivedFull || !this.state.game) throw new Error("Missing initial game state. Reconnect.");
          this.applyGame({ ...this.state.game, state: event }, this.state.color);
          if (this.state.phase === "finished") ctrl.abort();
        }
      }, ctrl.signal);
      if (active() && this.state.phase !== "finished") this.failLiveGame(new Error("Game stream closed. Reconnect to recover the authoritative position."));
    } catch (error) {
      if (active()) this.failLiveGame(error);
    } finally {
      clearHandshake();
      ctrl.signal.removeEventListener("abort", clearHandshake);
      if (this.gameStream === ctrl) this.gameStream = null;
      this.release(ctrl);
    }
  }

  applyGame(game, color) {
    if (typeof game?.state?.moves !== "string" || typeof game.state.status !== "string") throw new Error("Invalid live game state.");
    const position = this.state.game?.state?.moves === game.state.moves && this.state.gameId === game.id && this.state.position
      ? this.state.position : replayPosition(game.initialFen, game.state.moves);
    const live = gameIsLive(game.state);
    const changed = this.state.game?.state?.moves !== game.state.moves;
    const optimistic = this.state.optimistic;
    const observed = this.state.gameId === game.id ? (this.state.clockHistory || {}) : {};
    const clock = game.state[position.lastMove?.color === "w" ? "wtime" : "btime"];
    const clockHistory = changed && position.ply > 0 && Number.isFinite(clock)
      ? { ...observed, [position.ply]: clock } : observed;
    if (!live || (this.command?.kind === "move" && changed)) {
      this.clearCommandTimer();
      if (this.command) this.command.confirmed = true;
      if (this.command?.settled) this.command = null;
    } else if (this.command?.kind === "draw" && this.state.game?.state !== game.state) {
      this.clearCommandTimer();
      this.command.confirmed = true;
      if (this.command.settled) this.command = null;
    }
    if (!live) {
      clearPilotActivity(this.session.uid);
      if (this.chatRequest) { this.chatRequest.abort(); this.chatRequest = null; }
    }
    this.update({ game, position, color, receivedAt: Date.now(), connected: live,
      phase: live ? "playing" : "finished", ...(!live ? { chatSending: false } : {}), pending: live && Boolean(this.command), error: "", clockHistory,
      optimistic: live && !changed ? optimistic : null, premove: live ? this.state.premove : null });
    this.tryPremove();
  }

  canMove() {
    const { phase, connected, pending, color, position, game } = this.state;
    return this.current() && phase === "playing" && connected && !pending && !this.command &&
      game?.state?.status === "started" && position?.chess.turn() === color?.[0];
  }

  async move(uci) {
    if (!this.canMove() || !legalMoveChoices(this.state.position.chess, uci?.slice(0, 2), uci?.slice(2, 4)).includes(uci)) return;
    const { game } = this.state;
    const optimistic = replayPosition(game.initialFen, [game.state.moves, uci].filter(Boolean).join(" "));
    return this.sendCommand("move", "move/" + uci, optimistic);
  }

  queuePremove(uci) {
    const { phase, connected, color, position, optimistic } = this.state;
    const displayed = optimistic || position;
    if (phase !== "playing" || !connected || !displayed || displayed.chess.turn() === color?.[0] ||
        !premoveChoices(displayed.chess, color[0], uci?.slice(0, 2), uci?.slice(2, 4)).includes(uci)) return false;
    this.update({ premove: uci });
    return true;
  }

  cancelPremove() {
    if (this.state.premove) this.update({ premove: null });
  }

  tryPremove() {
    const uci = this.state.premove;
    if (!uci || !this.canMove()) return;
    // Consume before submission to prevent duplicate sends from repeated stream events.
    this.cancelPremove();
    if (legalMoveChoices(this.state.position.chess, uci.slice(0, 2), uci.slice(2, 4)).includes(uci)) void this.move(uci);
  }

  async sendChat(text) {
    const gameId = this.state.gameId;
    const message = typeof text === "string" ? text.trim() : "";
    if (!this.current() || this.state.phase !== "playing" || !this.state.connected ||
        !validGameId(gameId) || this.chatRequest || !message || [...message].length > 140) return false;
    if (this.command || getPilotCooldownMs() || Date.now() - (this.lastChatAt || 0) < 2000) {
      this.update({ chatError: "Please wait a moment before sending a message." });
      return false;
    }
    const ctrl = this.controller();
    this.chatRequest = ctrl;
    this.lastChatAt = Date.now();
    this.update({ chatSending: true, chatError: "" });
    try {
      await this.request("/api/board/game/" + gameId + "/chat", {
        method: "POST", body: new URLSearchParams({ room: "player", text: message }), signal: ctrl.signal
      });
      return this.current() && this.chatRequest === ctrl && this.state.gameId === gameId;
    } catch (_) {
      if (this.current() && this.chatRequest === ctrl) this.update({ chatError: "Message could not be sent. Try again later." });
      return false;
    } finally {
      if (this.chatRequest === ctrl) { this.chatRequest = null; this.update({ chatSending: false }); }
      this.release(ctrl);
    }
  }

  async gameAction(action) {
    if (this.state.phase !== "playing" || !this.state.connected || this.command) return;
    if (!["resign", "abort", "draw/yes", "draw/no"].includes(action)) return;
    if (action === "abort" && this.state.position?.ply >= 2) return;
    return this.sendCommand(action.startsWith("draw/") ? "draw" : action, action);
  }

  async sendCommand(kind, path, optimistic = null) {
    const gameId = this.state.gameId;
    if (!this.current() || !validGameId(gameId) || this.command) return;
    if (this.chatRequest) {
      this.chatRequest.abort();
      this.chatRequest = null;
      this.update({ chatSending: false, chatError: "Chat interrupted by game action. Check the chat before resending." });
    }
    const ctrl = this.controller();
    const command = { kind, ctrl, settled: false, confirmed: false };
    this.command = command;
    this.update({ pending: true, error: "", optimistic });
    try {
      await this.request("/api/board/game/" + gameId + "/" + path, { method: "POST", signal: ctrl.signal });
      if (!this.current() || this.command !== command) return;
      command.settled = true;
      if (command.confirmed || kind === "draw") {
        this.command = null;
        this.update({ pending: false });
        this.tryPremove();
      } else {
        this.commandTimer = setTimeout(() => {
          if (!this.current() || this.command !== command) return;
          this.failLiveGame(new Error("Awaiting Lichess confirmation. Reconnect to check the game; no move will be resent."));
        }, 10000);
      }
    } catch (error) {
      if (this.current() && this.command === command) {
        if (command.confirmed) { this.command = null; this.update({ pending: false }); this.tryPremove(); }
        else this.failLiveGame(error);
      }
    } finally { this.release(ctrl); }
  }

  clearCommandTimer() { clearTimeout(this.commandTimer); }

  reconnect() {
    if (!this.current() || this.state.phase !== "recover") return;
    this.update({ error: "" });
    if (this.command) this.command.ctrl.abort();
    this.command = null;
    if (this.state.gameId) return this.openGame(this.state.gameId);
    return this.checkOngoing();
  }

  newGame() {
    if (this.state.phase !== "finished") return;
    this.command = null;
    this.update({ game: null, gameId: null, color: null, position: null, pending: false, error: "", optimistic: null, premove: null, clockHistory: {}, chat: [], chatSending: false, chatError: "" });
    void this.checkOngoing();
  }

  stop() {
    this.alive = false;
    this.clearLiveReconnect();
    if (this.queue?.finishWait) this.queue.finishWait();
    this.closeEventStream();
    this.clearCommandTimer();
    for (const ctrl of this.controllers) ctrl.abort();
    this.controllers.clear();
  }
}

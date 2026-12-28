const { readLichessCredential, LICHESS_USER_AGENT } = require("./lichessConnection");

const GAME_ID = /^[A-Za-z0-9]{8}$/;
const RELEASE_AT = Date.UTC(2026, 11, 27);
const MAX_AGE = 7 * 86400000;
const TERMINAL = new Set(["mate", "resign", "stalemate", "draw", "timeout", "outoftime"]);
const SUPPORTED_CLOCKS = new Set(["300+5", "600+0", "900+0", "1800+0"]);

function eligibleGame(game, id, accountId, now, releaseAt = RELEASE_AT) {
  if (game?.id !== id || game.variant !== "standard" || !TERMINAL.has(game.status) ||
      !SUPPORTED_CLOCKS.has(game.clock?.initial + "+" + game.clock?.increment) ||
      !Number.isSafeInteger(game.createdAt) || !Number.isSafeInteger(game.lastMoveAt) ||
      game.createdAt < releaseAt || game.lastMoveAt < game.createdAt ||
      game.lastMoveAt > now || now - game.lastMoveAt > MAX_AGE ||
      typeof game.moves !== "string" || game.moves.trim().split(/\s+/).filter(Boolean).length < 2) return false;
  const players = [game.players?.white, game.players?.black];
  return players.every(p => typeof p?.user?.id === "string" && p.user.id && !p.aiLevel && p.user.title !== "BOT") &&
    players[0].user.id.toLowerCase() !== players[1].user.id.toLowerCase() &&
    players.some(p => p.user.id.toLowerCase() === accountId);
}

function createMultiplayerProgressionHandler({ db, service, HttpsError, getSecret, now = Date.now,
  fetchImpl = fetch, readCredential = readLichessCredential, releaseAt = RELEASE_AT }) {
  return async (data, context) => {
    const uid = context.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "sign_in_required");
    if (!data || Object.keys(data).length !== 1 || typeof data.gameId !== "string" || !GAME_ID.test(data.gameId)) {
      throw new HttpsError("invalid-argument", "invalid_game_id");
    }
    let credential;
    try { credential = await readCredential(db, uid, getSecret(), now()); }
    catch (_) { throw new HttpsError("unavailable", "Saved connection unavailable."); }
    if (!credential) return { enabled: true, ineligible: true, awarded: false };
    const throttle = db.collection("users").doc(uid).collection("progressionReceipts").doc("multiplayer-verification");
    await db.runTransaction(async tx => {
      const nextAt = (await tx.get(throttle)).data()?.nextAt || 0;
      if (now() < nextAt) throw new HttpsError("resource-exhausted", "Wait before checking another game.");
      tx.set(throttle, { nextAt: now() + 3000 });
    });
    let response;
    try {
      response = await fetchImpl("https://lichess.org/game/export/" + data.gameId + "?clocks=false&evals=false&opening=false", {
        headers: { Accept: "application/json", Authorization: "Bearer " + credential.token, "User-Agent": LICHESS_USER_AGENT },
        redirect: "error", signal: AbortSignal.timeout(12000)
      });
    } catch (_) { throw new HttpsError("unavailable", "Game verification unavailable."); }
    if (response.status === 429) {
      await db.runTransaction(async tx => {
        const snap = await tx.get(throttle);
        tx.set(throttle, { nextAt: Math.max(snap.data()?.nextAt || 0, now() + 60000) });
      });
      throw new HttpsError("resource-exhausted", "Lichess rate limit. Try again in a minute.");
    }
    if (!response.ok) throw new HttpsError("unavailable", "Game verification unavailable.");
    let game;
    try { game = await response.json(); }
    catch (_) { throw new HttpsError("unavailable", "Game export unavailable."); }
    if (["created", "started"].includes(game?.status)) throw new HttpsError("unavailable", "Game not yet finalized.");
    if (!eligibleGame(game, data.gameId, credential.account.id.toLowerCase(), now(), releaseAt)) {
      return { enabled: true, awarded: false, ineligible: true };
    }
    return service.recordMultiplayerGame(uid, { gameId: game.id, accountId: credential.account.id.toLowerCase(),
      credentialId: credential.credentialId, occurredAtMs: game.lastMoveAt });
  };
}

module.exports = { eligibleGame, createMultiplayerProgressionHandler };

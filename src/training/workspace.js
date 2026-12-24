import * as ChessModule from "chess.js";
import { httpsCallable } from "firebase/functions";
import { collection, getDocsFromServer, limit, orderBy, query, where } from "firebase/firestore";
import { db, functions } from "../firebase";
import { detectTrainingThreat, getTrainingWeaknessLabel } from "../review/threatTraining";

import { readWeaknessAccounts, summarizeWeaknesses, getConversionPosition } from "../review/weaknessInsights";
import { isTrainingAccount } from "./trainingAccounts";

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;

const themeKeys = {
  "Hanging pieces": "hanging", "Allowing mate in one": "opponent", "Allowing knight forks": "opponent",
  "Missing knight forks": "fork", "Missing mate in one": "mate", "Missing back rank mates": "mate",
  "Missing mate in two": "mateTwo", "Missing forks": "otherFork", "Missing skewers": "skewer",
  "Missing discovered checks": "discovered", "Lost winning advantages": "conversion"
};

export function dailyWeaknessPriorities(storage, uid, trainingAccounts) {
  try {
    storage = storage || window.localStorage;
    const groups = readWeaknessAccounts(storage, uid).filter(account => isTrainingAccount(trainingAccounts, account.source, account.username)).flatMap(account => {
      const keys = [...new Set(account.games.map(game => `${game.speed}:${game.rated}`))];
      return keys.map(key => account.games.filter(game => `${game.speed}:${game.rated}` === key));
    }).filter(games => games.length >= 5).sort((a, b) => b[0].playedAt - a[0].playedAt);
    return summarizeWeaknesses((groups[0] || []).slice(0, 30))
      .filter(item => item.count >= 2 && item.analyzed >= 5)
      .sort((a, b) => b.priority - a.priority || b.count - a.count);
  } catch (_) { return []; }
}

// Keep two scheduled slots and use up to three for recurring weaknesses.
export function personalizeDueQueue(base, candidates, priorities) {
  const rank = new Map(priorities.map((item, index) => [item.key, index]));
  const key = item => themeKeys[item.theme] || item.theme || "Other mistakes";
  const selected = new Map(base.slice(0, 2).map(item => [item.id, item]));
  const difficulty = item => item.lastCorrect === false || item.lastAssisted === true ? 2 : 0;
  const score = item => (rank.has(key(item)) ? Math.max(1, 4 - rank.get(key(item)) * 0.5) : 0)
    + difficulty(item) - Math.min(2, (Number(item.cleanStreak) || 0) * 0.5);
  const matches = candidates.filter(item => rank.has(key(item)) || difficulty(item))
    .sort((a,b) => score(b) - score(a) || (Number(a.dueAtMs) || 0) - (Number(b.dueAtMs) || 0));
  // Keep the original scheduled order when there is no personalization signal.
  for (const diversify of matches.length ? [true, false] : [false]) {
    for (const item of [...matches, ...base, ...candidates]) {
      if (selected.size >= 5) break;
      if (selected.has(item.id)) continue;
      if (diversify && [...selected.values()].filter(other => key(other) === key(item)).length >= 3) continue;
      selected.set(item.id, item);
    }
  }
  return [...selected.values()];
}

export const TRAINING_POSITIONS_ADDED = "chessdrills:training-positions-added";

export async function trainingRequest(data) {
  const result = await httpsCallable(functions, "trainingWorkspace")(data);
  return result.data;
}

export async function hasDueTraining(uid, now = Date.now()) {
  const items = collection(db, "users", uid, "trainingItems");
  const snapshot = await getDocsFromServer(query(items, where("dueAtMs", "<=", now), limit(1)));
  return !snapshot.empty;
}

export async function loadDueTraining(uid, now = Date.now(), priorities = []) {
  const items = collection(db, "users", uid, "trainingItems");
  const due = where("dueAtMs", "<=", now);
  const [oldestSnapshot, newestSnapshot] = await Promise.all([
    getDocsFromServer(query(items, due, orderBy("dueAtMs"), limit(5))),
    getDocsFromServer(query(items, due, orderBy("dueAtMs", "desc"), limit(5)))
  ]);
  const oldest = oldestSnapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
  const newest = newestSnapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }))
    .filter((item) => !Number(item.attempts)).slice(0, 2);
  const mixed = [oldest[0], newest[0], oldest[1], newest[1], ...oldest.slice(2)].filter(Boolean);
  const base = Array.from(new Map(mixed.map((item) => [item.id, item])).values()).slice(0, 5);

  try {
    const snapshot = await getDocsFromServer(query(items, due, orderBy("dueAtMs"), limit(50)));
    const candidates = [...new Map([...base, ...snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }))]
      .map(item => [item.id, item])).values()];
    return personalizeDueQueue(base, candidates, priorities);
  } catch (_) { return base; }
}

// Account-wide training statistics, independent of the selected game filter.
export function summarizeMastery(items, now = Date.now()) {
  const known = items.filter(item => typeof item.lastCorrect === "boolean" && typeof item.lastAssisted === "boolean");
  const independent = known.filter(item => item.lastCorrect && !item.lastAssisted).length;
  return {
    total: items.length,
    practiced: items.filter(item => Number(item.attempts) > 0).length,
    mastered: items.filter(item => Number(item.cleanStreak) >= 5).length,
    due: items.filter(item => Number.isFinite(item.dueAtMs) && item.dueAtMs <= now).length,
    independent, sample: known.length
  };
}

export async function loadMasteryProgress(uid) {
  const snapshot = await getDocsFromServer(query(collection(db, "users", uid, "trainingItems"), limit(500)));
  return summarizeMastery(snapshot.docs.map(doc => doc.data()));
}

export async function loadTrainingHistory(uid) {
  const reviews = collection(db, "users", uid, "reviewSummaries");
  const snapshot = await getDocsFromServer(query(reviews, orderBy("analyzedAtMs", "desc"), limit(200)));
  return snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
}

export function buildSavedReview(game, puzzles, depth, multiPv, itemLimit = 12) {
  const headers = game.headers || {};
  const movesByPly = new Map(game.moves.map(move => [move.ply, move]));
  return {
    gameKey: game.moves.map((move) => move.uci).join(" "),
    startFen: game.positions && game.positions[0] ? game.positions[0].fen : "",
    orientation: game.orientation || "white", depth, multiPv,
    label: (headers.White || "White") + " vs " + (headers.Black || "Black"),
    opening: game.match ? game.match.title || game.match.name || "" : "",
    puzzleCount: puzzles.length,
    items: puzzles.slice(0, itemLimit).map((puzzle) => ({
      fen: puzzle.beforeFen, bestMove: puzzle.bestMove,
      severity: puzzle.classification, opening: puzzle.openingTitle || "",
      theme: (movesByPly.get(puzzle.ply) && getConversionPosition(movesByPly.get(puzzle.ply), null) ? "Lost winning advantages" : null) || getTrainingWeaknessLabel(detectTrainingThreat(movesByPly.get(puzzle.ply)).threat) || "Other mistakes"
    }))
  };
}

// Save the player's corrective move, not the opponent's punishment position.
export function buildWeaknessScanReview(game, session, depth, multiPv, itemLimit = 3) {
  const moves = new Map(game.moves.map(move => [move.ply, move]));
  const puzzles = [];
  const seen = new Set();
  for (const puzzle of session.puzzles || []) {
    const move = moves.get(puzzle.ply || Number(puzzle.id.split("-").pop()));
    if (!move || move.color !== (game.orientation === "black" ? "b" : "w")) continue;
    const theme = puzzle.conversionPosition ? "Lost winning advantages" : getTrainingWeaknessLabel(puzzle.threat);
    const bestMove = move.evaluationBefore?.lines?.[0]?.firstMove || move.evaluationBefore?.bestMove;
    if (!theme || !bestMove || bestMove === move.uci || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(bestMove)) continue;
    try {
      const board = new Chess(move.beforeFen);
      if (!board.move({ from: bestMove.slice(0, 2), to: bestMove.slice(2, 4), promotion: bestMove[4] })) continue;
    } catch (_) { continue; }
    const key = move.beforeFen + ":" + bestMove;
    if (seen.has(key)) continue;
    seen.add(key);
    puzzles.push({ fen: move.beforeFen, bestMove, severity: move.classification, theme, opening: game.match?.title || game.match?.name || "" });
  }
  // Prefer variety within each game, without exceeding the existing automatic-save budget.
  const uniqueThemes = [...new Map(puzzles.slice().reverse().map(item => [item.theme, item])).values()].reverse();
  const items = [...uniqueThemes, ...puzzles.filter(item => !uniqueThemes.includes(item))].slice(0, itemLimit);
  return { ...buildSavedReview(game, [], depth, multiPv), puzzleCount: puzzles.length, items };
}

export function dueTrainingItems(items, now = Date.now()) {
  return items.filter((item) => (Number(item.dueAtMs) || 0) <= now)
    .sort((a, b) => (a.lastCorrect === false ? 0 : 1) - (b.lastCorrect === false ? 0 : 1)
      || (Number(a.dueAtMs) || 0) - (Number(b.dueAtMs) || 0) || a.id.localeCompare(b.id))
    .slice(0, 5);
}

export function summarizeTraining(reviews, items) {
  const counts = {};
  const unclassified = new Set(["Missed stronger move", "Other mistakes", "Forcing move"]);
  reviews.forEach((review) => new Set(review.themes || []).forEach((theme) => {
    if (!unclassified.has(theme)) counts[theme] = (counts[theme] || 0) + 1;
  }));
  return { themes: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 4),
    attempts: items.reduce((sum, item) => sum + (Number(item.attempts) || 0), 0),
    successes: items.reduce((sum, item) => sum + (Number(item.successes) || 0), 0) };
}

export function weakOpeningLines(catalog, progress) {
  const choices = [];
  catalog.forEach((opening) => {
    const stats = (progress.lines && progress.lines[opening.key]) || {};
    opening.lines.forEach((line) => {
      const value = stats[line.id];
      if (!value || !value.timesSeen) return;
      choices.push({ opening: opening.key, title: opening.title, lineId: line.id,
        failures: Number(value.timesFailed) || 0, clean: Number(value.timesClean) || 0 });
    });
  });
  return choices.sort((a, b) => b.failures - a.failures || a.clean - b.clean || a.lineId.localeCompare(b.lineId)).slice(0, 2);
}

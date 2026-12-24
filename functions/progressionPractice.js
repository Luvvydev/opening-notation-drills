const evidence = require("./trainingEvidence.json");
const { SESSION_RE } = require("./progressionTraining");

function validId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}
function validMoves(moves) {
  return Array.isArray(moves) && moves.length >= 1 && moves.length <= 128 &&
    moves.every(move => typeof move === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move));
}
const match = (a, b) => a.length === b.length && a.every((move, i) => move === b[i]);
const exactKeys = (data, keys) => Object.keys(data).length === keys.length && keys.every(k => Object.hasOwn(data, k));
function createProgressionPracticeHandler({ service, HttpsError, now = Date.now, catalog = evidence }) {
  return async (data, context) => {
    const uid = context?.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "sign_in_required");
    const invalid = () => { throw new HttpsError("invalid-argument", "invalid_practice_evidence"); };
    if (!data || typeof data !== "object" || Array.isArray(data) || !validId(data.id) || !validMoves(data.moves)) invalid();
    let canonicalId, training;
    if (data.category === "opening") {
      if (!exactKeys(data, ["category", "id", "opening", "moves"]) || !validId(data.opening)) invalid();
      const lines = Object.hasOwn(catalog.openings, data.opening) ? catalog.openings[data.opening] : null;
      const entry = lines && Object.hasOwn(lines, data.id) ? lines[data.id] : null;
      if (!entry || !match(entry[1], data.moves)) invalid();
      canonicalId = entry[0];
      training = { category: "opening" };
    } else if (data.category === "pattern") {
      if (!exactKeys(data, ["category", "id", "moves", "sessionId", "recommendation"]) ||
          typeof data.sessionId !== "string" || !SESSION_RE.test(data.sessionId) ||
          ![null, "patterns"].includes(data.recommendation)) invalid();
      const entry = Object.hasOwn(catalog.patterns, data.id) ? catalog.patterns[data.id] : null;
      if (!entry || !entry[1].some(solution => match(solution, data.moves))) invalid();
      canonicalId = entry[0];
      training = { category: "pattern", sessionId: data.sessionId, recommendation: data.recommendation };
    } else if (data.category === "saved_mistake") {
      if (!exactKeys(data, ["category", "id", "moves", "attemptId", "recommendation"]) ||
          !/^[a-f0-9]{64}$/.test(data.id) || data.moves.length !== 1 ||
          typeof data.attemptId !== "string" || !/^[a-zA-Z0-9_]{8,100}$/.test(data.attemptId) ||
          ![null, "mistakes"].includes(data.recommendation)) invalid();
      canonicalId = "saved:" + data.id;
      training = { category: "mistake", itemId: data.id, attemptId: data.attemptId, move: data.moves[0], recommendation: data.recommendation };
    } else invalid();
    return service.awardVerifiedActivity(uid, { kind: "position", canonicalId, occurredAtMs: now(), training });
  };
}
module.exports = { createProgressionPracticeHandler };

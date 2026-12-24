const evidence = require("./visionEvidence.json");

function createProgressionVisionHandler({ service, HttpsError, now = Date.now, positions = evidence }) {
  return async (data, context) => {
    const uid = context?.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "sign_in_required");
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        ![3, 4].includes(Object.keys(data).length) ||
        (Object.keys(data).length === 4 && !Object.hasOwn(data, "recommendation") && !Object.hasOwn(data, "rushId")) ||
        (Object.hasOwn(data, "rushId") && (typeof data.rushId !== "string" || !/^[a-f0-9]{32}$/.test(data.rushId))) ||
        (Object.hasOwn(data, "recommendation") && ![null, "threats"].includes(data.recommendation)) ||
        !["id", "mode", "squares"].every(key => Object.hasOwn(data, key)) ||
        typeof data.id !== "string" || !/^[A-Za-z0-9]{1,32}$/.test(data.id) ||
        !["hanging", "undefended", "threats"].includes(data.mode) ||
        !Array.isArray(data.squares) || data.squares.length < 1 || data.squares.length > 32 ||
        !data.squares.every(square => typeof square === "string" && /^[a-h][1-8]$/.test(square)) ||
        new Set(data.squares).size !== data.squares.length) {
      throw new HttpsError("invalid-argument", "invalid_vision_evidence");
    }
    // Validate the exact solution, not whether a human performed the drill.
    const position = Object.hasOwn(positions, data.id) ? positions[data.id] : null;
    const targets = position?.targets[data.mode];
    if (!targets || targets.length !== data.squares.length ||
        !targets.every(square => data.squares.includes(square))) {
      throw new HttpsError("invalid-argument", "incorrect_vision_evidence");
    }
    return service.awardVerifiedActivity(uid, {
      kind: "position", canonicalId: position.canonical, occurredAtMs: now(),
      training: { category: "vision", mode: data.mode, recommendation: data.recommendation || null, ...(data.rushId ? { rushId: data.rushId } : {}) }
    });
  };
}
module.exports = { createProgressionVisionHandler };

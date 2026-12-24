const { hasTrainingAccess } = require("./trainingWorkspace");

const BURST = 8;
const MS_PER_CREDIT = 1500;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;
const safeCount = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;

// This state is written only inside the progression transaction. Rate limiting
// bounds reward throughput; it does not prove a person solved publicly known answers.
function nextBudget(previous, now) {
  if (previous !== undefined && (!previous || !Number.isSafeInteger(previous.at) || previous.at < 0 ||
      !Number.isFinite(previous.tokens) || previous.tokens < 0 || previous.tokens > BURST)) throw new Error("invalid_progression_budget");
  const at = Math.max(now, previous?.at || now);
  const tokens = previous ? Math.min(BURST, previous.tokens + (at - previous.at) / MS_PER_CREDIT) : BURST;
  if (tokens < 1) return null;
  return { at, tokens: tokens - 1 };
}

function readDay(previous, day) {
  if (previous !== undefined) {
    if (!previous || !DAY_RE.test(previous.day) || previous.day > day ||
        !safeCount(previous.vision, 5) || !safeCount(previous.patternCount, 5) ||
        !safeCount(previous.threatBonus, 5) || !safeCount(previous.patternBonus, 3) ||
        ![previous.opening, previous.tactics, previous.dailyAwarded, previous.recommendationAwarded].every(v => typeof v === "boolean") ||
        ![previous.patternSession, previous.bonusSession].every(v => v === null || (typeof v === "string" && SESSION_RE.test(v)))) {
      throw new Error("invalid_progression_training_day");
    }
    if (previous.day === day) return { ...previous };
  }
  return { day, vision: 0, opening: false, tactics: false, patternSession: null, patternCount: 0,
    dailyAwarded: false, recommendationAwarded: false, threatBonus: 0, patternBonus: 0, bonusSession: null };
}

function advanceTrainingDay(previous, day, training, user, now) {
  const state = readDay(previous, day);
  const hadDaily = state.dailyAwarded;
  const membership = hasTrainingAccess(user, now);
  if (["pattern", "mistake"].includes(training.category) && !membership) return null;
  const savedRecommendation = training.category === "mistake" && hadDaily &&
    !state.recommendationAwarded && training.recommendation === "mistakes";
  // Client-created review positions cannot be an unlimited source of XP.
  // Credit one clean due mistake for tactics and one extra for optional practice.
  if (training.category === "mistake" && state.tactics && !savedRecommendation) return null;
  if (training.category === "vision") state.vision = Math.min(5, state.vision + 1);
  else if (training.category === "opening") state.opening = true;
  else if (training.category === "mistake") state.tactics = true;
  else if (training.category === "pattern" && typeof training.sessionId === "string" && SESSION_RE.test(training.sessionId)) {
    // Unique verified solves count across sessions; the receipt still deduplicates each board.
    state.patternSession = training.sessionId;
    state.patternCount = Math.min(5, state.patternCount + 1);
    state.tactics = state.tactics || state.patternCount >= 5;
  } else throw new Error("invalid_verified_training_kind");
  const daily = !hadDaily && state.vision >= 5 && state.opening && (!membership || state.tactics);
  if (daily) state.dailyAwarded = true;

  // Only extra verified work after the daily reward can qualify. Discovery,
  // arbitrary local status flags, and timed rush claims never reach this path.
  if (hadDaily && !state.recommendationAwarded) {
    if (training.category === "vision" && training.mode === "threats" && training.recommendation === "threats") {
      state.threatBonus = Math.min(5, state.threatBonus + 1);
    }
    if (training.category === "pattern" && training.recommendation === "patterns") {
      if (state.bonusSession !== training.sessionId) {
        state.bonusSession = training.sessionId;
        state.patternBonus = 0;
      }
      state.patternBonus = Math.min(3, state.patternBonus + 1);
    }
  }
  const recommendation = hadDaily && !state.recommendationAwarded && (state.threatBonus >= 5 || state.patternBonus >= 3 || savedRecommendation);
  if (recommendation) state.recommendationAwarded = true;
  return { state, daily, recommendation };
}
module.exports = { nextBudget, advanceTrainingDay, SESSION_RE };

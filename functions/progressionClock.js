// The account timezone is chosen once before earning. All timestamps remain
// server-owned; changing the browser clock or timezone cannot change reward days.
function normalizeTimeZone(value) {
  if (typeof value !== "string" || value.length > 100 || !/^[A-Za-z0-9_+/-]+$/.test(value)) throw new Error("invalid_progression_timezone");
  return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
}

function trainingDay(ms, timeZone = "UTC") {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(ms));
  const part = type => parts.find(p => p.type === type).value;
  return part("year") + "-" + part("month") + "-" + part("day");
}

function createProgressionClockHandler({ service, HttpsError }) {
  return async (data, context) => {
    const uid = context?.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "sign_in_required");
    let zone;
    try {
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 1 || !Object.hasOwn(data, "timeZone")) throw new Error();
      zone = normalizeTimeZone(data.timeZone);
    } catch (_) { throw new HttpsError("invalid-argument", "invalid_progression_timezone"); }
    return service.initializeClock(uid, zone);
  };
}
function createProgressionRushHandler({ service, HttpsError }) {
  return async (data, context) => {
    const uid = context?.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "sign_in_required");
    if (data && typeof data === "object" && !Array.isArray(data)) {
      if (data.action === "start" && Object.keys(data).length === 1) return service.startRush(uid);
      if (data.action === "finish" && Object.keys(data).length === 2 &&
          typeof data.sessionId === "string" && /^[a-f0-9]{32}$/.test(data.sessionId)) return service.finishRush(uid, data.sessionId);
    }
    throw new HttpsError("invalid-argument", "invalid_rush_request");
  };
}
module.exports = { normalizeTimeZone, trainingDay, createProgressionClockHandler, createProgressionRushHandler };

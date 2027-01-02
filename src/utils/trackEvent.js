import { getAnalytics, isSupported, logEvent as firebaseLogEvent } from "firebase/analytics";
import { addDoc, collection, serverTimestamp } from "firebase/firestore";
import { app, db } from "../firebase";

const VISITOR_KEY = "chessdrills_visitor_id_v1";
const SESSION_KEY = "chessdrills_session_id_v1";
const FIRST_SEEN_KEY = "chessdrills_first_seen_v1";
const FIRST_VISIT_LOGGED_KEY = "chessdrills_first_visit_logged_v1";
const DAY_2_LOGGED_KEY = "chessdrills_day_2_return_logged_v1";
const ONCE_KEY_PREFIX = "chessdrills_event_once_v1";
const SESSION_MS = 30 * 60 * 1000;

let analyticsPromise = null;

export function isLocalTest() {
  return (process.env.NODE_ENV !== "production" && process.env.REACT_APP_USE_EMULATORS === "true") ||
    String(app.options.projectId || "").startsWith("demo-") ||
    (typeof window !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname));
}

function nowMs() {
  return Date.now();
}

function getWindowPath() {
  if (typeof window === "undefined") return "";
  const pathname = window.location.pathname || "/";
  // Never send query strings (including account names, campaign URLs or
  // PayPal return tokens) in our custom path parameter.
  return pathname;
}

function safeLocalStorageGet(key) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

function safeLocalStorageSet(key, value) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch (_) {}
}

export function getExperimentVariant(name) {
  const key = "chessdrills.experiment." + name;
  const current = safeLocalStorageGet(key);
  if (current === "A" || current === "B") return current;
  const variant = Math.random() < 0.5 ? "A" : "B";
  safeLocalStorageSet(key, variant);
  return variant;
}

function randomId(prefix) {
  return `${prefix}_${nowMs()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getVisitorId() {
  const existing = safeLocalStorageGet(VISITOR_KEY);
  if (existing) return existing;

  const next = randomId("visitor");
  safeLocalStorageSet(VISITOR_KEY, next);
  return next;
}

function getSessionId() {
  const raw = safeLocalStorageGet(SESSION_KEY);
  const now = nowMs();

  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.id && now - (Number(parsed.lastSeenAt) || 0) < SESSION_MS) {
        safeLocalStorageSet(SESSION_KEY, JSON.stringify({ id: parsed.id, lastSeenAt: now }));
        return parsed.id;
      }
    } catch (_) {}
  }

  const id = randomId("session");
  safeLocalStorageSet(SESSION_KEY, JSON.stringify({ id, lastSeenAt: now }));
  return id;
}

function sanitizeEventName(name) {
  const clean = String(name || "event")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

  return clean || "event";
}

function sanitizeParamValue(value) {
  if (value == null) return undefined;

  if (typeof value === "string") return value.split("?")[0].slice(0, 500);
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;

  try {
    return JSON.stringify(value).slice(0, 500);
  } catch (_) {
    return undefined;
  }
}

function sanitizeParams(params) {
  const out = {};
  const input = params && typeof params === "object" ? params : {};

  Object.keys(input).slice(0, 30).forEach((key) => {
    const safeKey = String(key || "")
      .replace(/[^a-zA-Z0-9_]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40);

    if (!safeKey) return;
    const safeValue = sanitizeParamValue(input[key]);
    if (safeValue !== undefined) out[safeKey] = safeValue;
  });

  return out;
}

function getAnalyticsClient() {
  if (typeof window === "undefined") return Promise.resolve(null);

  if (!analyticsPromise) {
    analyticsPromise = isSupported()
      .then((supported) => (supported ? getAnalytics(app) : null))
      .catch(() => null);
  }

  return analyticsPromise;
}

function shouldPersist(user, persist) {
  // Behavioral analytics belongs in Analytics, not an unbounded user subcollection.
  return false;
}

// Coarse, first-touch attribution captured before any SPA redirect, including
// visitors who arrive on a standalone guide and later use the app.
function discoveryParams() {
  try {
    const first = JSON.parse(safeLocalStorageGet("chessdrills.discovery.v1") || "null");
    if (!first || !first.at || nowMs() - first.at > 90 * 86400000) return {};
    return {
      discovery_channel: first.channel,
      discovery_source: first.source,
      discovery_landing: first.landing
    };
  } catch (_) { return {}; }
}

function entryParams() {
  try {
    const entry = JSON.parse(window.sessionStorage.getItem("chessdrills.discovery.entry.v1") || "null");
    if (!entry || !entry.at) return {};
    return {
      entry_channel: entry.channel,
      entry_source: entry.source,
      entry_landing: entry.landing
    };
  } catch (_) { return {}; }
}

export function trackDiscoveryEntry(user = null) {
  if (isLocalTest()) return;
  try {
    const entry = JSON.parse(window.sessionStorage.getItem("chessdrills.discovery.entry.v1") || "null");
    if (!entry || entry.logged) return;
    trackEvent("discovery_entry", {
      entry_channel: entry.channel,
      entry_source: entry.source,
      entry_landing: entry.landing,
      ...discoveryParams()
    }, user, { persist: false });
    window.sessionStorage.setItem("chessdrills.discovery.entry.v1", JSON.stringify({ ...entry, logged: true }));
  } catch (_) {}
}

// Keep the public fire-and-forget API unchanged for existing React effects and callers.
export function trackEvent(name, params = {}, user = null, options = {}) {
  trackEventWithResult(name, params, user, options);
}

function trackEventWithResult(name, params = {}, user = null, options = {}) {
  if (isLocalTest()) return Promise.resolve(false);
  const sanitizedName = sanitizeEventName(name);
  // GA4 owns first_visit. Retain our first-touch event under a distinct name
  // even if a legacy caller still supplies the reserved event name.
  const eventName = sanitizedName === "first_visit" ? "chessdrills_first_visit" : sanitizedName;
  const signupEvent = eventName === "signup_complete" || eventName === "signup_page_view" || eventName === "signup_discovery_response";
  const monetizationEvent = /^(premium_page_view|trial_start|trial_start_click|trial_activated|trial_activation_failed|checkout_cta_click|checkout_start|checkout_redirect|checkout_failed|checkout_cancelled|purchase|purchase_completed)$/.test(eventName);
  const eventParams = sanitizeParams(signupEvent || monetizationEvent
    ? { ...params, ...discoveryParams(), ...entryParams() }
    : eventName === "chessdrills_first_visit" ? { ...params, ...discoveryParams() } : params);

  // Feature context is not acquisition attribution. Centralize the mapping
  // so all existing callers keep their context without setting GA's source.
  if (Object.prototype.hasOwnProperty.call(eventParams, "source")) {
    if (!Object.prototype.hasOwnProperty.call(eventParams, "feature_source")) {
      eventParams.feature_source = eventParams.source;
    }
    delete eventParams.source;
  }
  // Our browser-local session ID must not collide with GA's own session ID.
  delete eventParams.session_id;

  // GA4 expects ecommerce items as an array, not a JSON string.
  if (eventName === "purchase" && Array.isArray(params.items)) {
    eventParams.items = params.items.slice(0, 10).map(item => sanitizeParams(item));
  }

  if (eventName === "signup_complete") {
    try {
      if (typeof window !== "undefined" && typeof window.rdt === "function") {
        window.rdt("track", "SignUp");
      }
    } catch (_) {}
  }
  const visitorId = getVisitorId();
  const sessionId = getSessionId();
  const path = eventName.startsWith("recommendation_") ? "/training" : getWindowPath();
  const clientCreatedAt = nowMs();

  const analyticsParams = {
    ...eventParams,
    visitor_id: visitorId,
    cd_session_id: sessionId,
    path,
    offer_variant: getExperimentVariant("review_pack_offer_v1"),
    client_created_at: clientCreatedAt
  };

  const queued = getAnalyticsClient().then((analytics) => {
    if (!analytics) return false;
    try {
      firebaseLogEvent(analytics, eventName, analyticsParams);
      return true;
    } catch (_) { return false; }
  }).catch(() => false);

  if (shouldPersist(user, options.persist)) {
    try {
      addDoc(collection(db, "users", user.uid, "analyticsEvents"), {
        name: eventName,
        params: eventParams,
        visitorId,
        sessionId,
        path,
        createdAt: serverTimestamp(),
        clientCreatedAt
      }).catch(() => {});
    } catch (_) {}
  }
  return queued;
}

export function trackFirstVisit(user = null) {
  if (isLocalTest()) return;
  const firstSeen = Number(safeLocalStorageGet(FIRST_SEEN_KEY)) || 0;
  const alreadyLogged = safeLocalStorageGet(FIRST_VISIT_LOGGED_KEY);
  const now = nowMs();

  if (!firstSeen) safeLocalStorageSet(FIRST_SEEN_KEY, String(now));
  if (alreadyLogged) return;

  trackEvent("chessdrills_first_visit", { first_seen_at: firstSeen || now }, user, { persist: false });
  safeLocalStorageSet(FIRST_VISIT_LOGGED_KEY, "1");
}

export function trackDay2Return(user = null) {
  if (isLocalTest()) return;
  const firstSeen = Number(safeLocalStorageGet(FIRST_SEEN_KEY)) || 0;
  const alreadyLogged = safeLocalStorageGet(DAY_2_LOGGED_KEY);
  const now = nowMs();

  if (!firstSeen) {
    safeLocalStorageSet(FIRST_SEEN_KEY, String(now));
    return;
  }

  if (alreadyLogged) return;

  const ageHours = (now - firstSeen) / (1000 * 60 * 60);
  // Day zero is the initial visit; D2 is 48 <= elapsed hours < 72.
  if (ageHours < 48 || ageHours >= 72) return;

  trackEvent(
    "day_2_return",
    {
      first_seen_at: firstSeen,
      return_age_hours: Math.floor(ageHours),
      retention_window: "elapsed_48_to_72h"
    },
    user
  );
  safeLocalStorageSet(DAY_2_LOGGED_KEY, "1");
}

export function trackOncePerUser(user, name, params = {}) {
  if (isLocalTest()) return;
  if (!user || !user.uid) return;

  const eventName = sanitizeEventName(name);
  const key = `${ONCE_KEY_PREFIX}_${user.uid}_${eventName}`;
  if (safeLocalStorageGet(key)) return;

  const eventParams = sanitizeParams(params);
  trackEvent(eventName, eventParams, user, { persist: false });

  safeLocalStorageSet(key, "1");
}

export function trackMembershipMilestones(user, userDoc) {
  if (!user || !user.uid || !userDoc) return;

  if (userDoc.trialStartedAt || userDoc.trialUsed) {
    // Observing state on another browser is not a new trial activation.
    trackOncePerUser(user, "trial_membership_seen", {
      source: "membership_state",
      membership_tier: userDoc.membershipTier || "free"
    });
  }

  const tier = userDoc.membershipTier || "free";
  const paidActive = !!userDoc.membershipActive && (tier === "member" || tier === "lifetime");

  if (paidActive) {
    trackOncePerUser(user, "paid_membership_seen", {
      source: "membership_state",
      membership_tier: tier,
      membership_plan: userDoc.membershipPlan || "unknown"
    });
  }
}

export function getSignupSourceFromReason(reason, fallback = "direct") {
  if (reason === "my_games_requires_account") return "my_games";
  if (reason === "demo") return "demo";
  if (reason === "membership_requires_account") return "membership";
  if (reason === "protected_route") return "protected_route";
  return fallback || "direct";
}

// Called only with a completed transaction verified by the payment function.
const redditPurchasesSent = new Set();
export function trackRedditPurchase(purchase) {
  if (isLocalTest()) return;
  if (typeof window === "undefined" || typeof window.rdt !== "function" || !purchase ||
      typeof purchase.conversionId !== "string" || !purchase.conversionId ||
      !Number.isFinite(purchase.value) || purchase.value <= 0 ||
      !/^[A-Z]{3}$/.test(purchase.currency || "")) return;

  const key = `chessdrills_reddit_purchase_${purchase.conversionId}`;
  if (redditPurchasesSent.has(key) || safeLocalStorageGet(key)) return;
  try {
    window.rdt("track", "Purchase", {
      conversionId: purchase.conversionId,
      value: purchase.value,
      currency: purchase.currency,
      itemCount: 1
    });
    redditPurchasesSent.add(key);
    safeLocalStorageSet(key, "1");
  } catch (_) {}
}

// The existing callable only returns a completed, positive PayPal payment
// belonging to the authenticated user. Never infer a purchase from membership.
const verifiedPurchasesSent = new Set();
const verifiedPurchasesPending = new Map();
export function trackVerifiedPurchase(purchase, user) {
  if (isLocalTest() || !user?.uid || !purchase ||
      typeof purchase.conversionId !== "string" || !purchase.conversionId ||
      !Number.isFinite(purchase.value) || purchase.value <= 0 ||
      !/^[A-Z]{3}$/.test(purchase.currency || "")) return Promise.resolve(false);
  const params = {
    transaction_id: purchase.conversionId,
    value: purchase.value,
    currency: purchase.currency
  };
  const emit = (eventName, key, payload) => {
    if (verifiedPurchasesSent.has(key) || safeLocalStorageGet(key)) return Promise.resolve(true);
    if (verifiedPurchasesPending.has(key)) return verifiedPurchasesPending.get(key);
    const pending = trackEventWithResult(eventName, payload, user, { persist: false }).then(queued => {
      if (queued) {
        verifiedPurchasesSent.add(key);
        safeLocalStorageSet(key, "1");
      }
      verifiedPurchasesPending.delete(key);
      return queued;
    });
    verifiedPurchasesPending.set(key, pending);
    return pending;
  };
  // Preserve the existing custom event and its deduplication marker.
  const legacy = emit("purchase_completed", "chessdrills.purchase_event." + purchase.conversionId, params);
  // Standard GA4 purchase event; transaction_id also enables GA deduplication.
  const standard = emit("purchase", "chessdrills.purchase_ga4." + purchase.conversionId, {
    ...params,
    items: [{ item_id: "chessdrills_premium", item_name: "ChessDrills Premium", price: purchase.value, quantity: 1 }]
  });
  // A successful SDK call is not a guarantee of receipt by Analytics.
  return Promise.all([legacy, standard]).then(results => results.every(Boolean));
}

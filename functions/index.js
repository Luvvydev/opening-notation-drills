const crypto = require("crypto");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const functions = require("firebase-functions");
const { hasTrainingAccess, createTrainingHandler } = require("./trainingWorkspace");

admin.initializeApp();

const db = admin.firestore();
const REGION = "us-central1";
const ACTIVE_PAYPAL_STATUSES = new Set(["ACTIVE"]);
const INACTIVE_PAYPAL_STATUSES = new Set(["CANCELLED", "SUSPENDED", "EXPIRED"]);

let paypalTokenCache = {
  accessToken: "",
  expiresAtMs: 0
};

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name}_MISSING`);
  }
  return value;
}

function getPaypalApiBase() {
  return process.env.PAYPAL_ENV === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

function getAppBaseUrl() {
  return (process.env.APP_BASE_URL || "https://chessdrills.net").replace(/\/+$/, "");
}

function normalizePlan(plan) {
  const value = String(plan || "").toLowerCase();
  if (value === "monthly" || value === "yearly") return value;
  return "";
}

function normalizeMethod(method) {
  const value = String(method || "").toLowerCase();
  if (value === "paypal" || value === "card") return value;
  return "paypal";
}

function getPlanId(plan) {
  if (plan === "monthly") return requireEnv("PAYPAL_MONTHLY_PLAN_ID");
  if (plan === "yearly") return requireEnv("PAYPAL_YEARLY_PLAN_ID");
  throw new Error("PAYPAL_PLAN_INVALID");
}

function getPlanFromPlanId(planId) {
  if (planId && planId === process.env.PAYPAL_MONTHLY_PLAN_ID) return "monthly";
  if (planId && planId === process.env.PAYPAL_YEARLY_PLAN_ID) return "yearly";
  return "unknown";
}

function buildReturnUrl(pathname, params) {
  const url = new URL(pathname, getAppBaseUrl());
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value) !== "") {
      url.searchParams.set(key, String(value));
    }
  });
  return url.toString();
}

async function readJsonResponse(res) {
  const text = await res.text();
  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch (_) {
    return { raw: text };
  }
}

async function getPaypalAccessToken() {
  if (paypalTokenCache.accessToken && paypalTokenCache.expiresAtMs > Date.now() + 60000) {
    return paypalTokenCache.accessToken;
  }

  const clientId = requireEnv("PAYPAL_CLIENT_ID");
  const clientSecret = requireEnv("PAYPAL_CLIENT_SECRET");
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  const res = await fetch(`${getPaypalApiBase()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  const body = await readJsonResponse(res);
  if (!res.ok || !body.access_token) {
    throw new Error("PAYPAL_ACCESS_TOKEN_FAILED");
  }

  paypalTokenCache = {
    accessToken: body.access_token,
    expiresAtMs: Date.now() + Math.max(60, Number(body.expires_in) || 300) * 1000
  };

  return paypalTokenCache.accessToken;
}

async function paypalRequest(path, options) {
  const accessToken = await getPaypalAccessToken();
  const method = (options && options.method) || "GET";
  const body = options && Object.prototype.hasOwnProperty.call(options, "body") ? options.body : undefined;
  const headers = Object.assign(
    {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json"
    },
    (options && options.headers) || {}
  );

  const init = { method, headers };

  if (body !== undefined) {
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }

  const res = await fetch(`${getPaypalApiBase()}${path}`, init);
  const responseBody = await readJsonResponse(res);

  if (!res.ok) {
    const debugId = responseBody && responseBody.debug_id ? `:${responseBody.debug_id}` : "";
    throw new Error(`PAYPAL_REQUEST_FAILED_${res.status}${debugId}`);
  }

  return responseBody;
}

function getApprovalUrl(subscription) {
  const links = Array.isArray(subscription && subscription.links) ? subscription.links : [];
  const approve = links.find((link) => link && link.rel === "approve" && link.href);
  return approve ? approve.href : "";
}

async function getSubscription(subscriptionId) {
  const safeId = String(subscriptionId || "").trim();
  if (!safeId || safeId.length > 128) {
    throw new Error("PAYPAL_SUBSCRIPTION_ID_INVALID");
  }

  return paypalRequest(`/v1/billing/subscriptions/${encodeURIComponent(safeId)}`);
}


async function cancelSubscription(subscriptionId, reason) {
  const safeId = String(subscriptionId || "").trim();
  if (!safeId || safeId.length > 128) {
    throw new Error("PAYPAL_SUBSCRIPTION_ID_INVALID");
  }

  await paypalRequest(`/v1/billing/subscriptions/${encodeURIComponent(safeId)}/cancel`, {
    method: "POST",
    body: {
      reason: String(reason || "Cancelled from ChessDrills account settings").slice(0, 128)
    }
  });
}

async function findUidBySubscriptionId(subscriptionId) {
  const snap = await db.collection("users")
    .where("paypalSubscriptionId", "==", subscriptionId)
    .limit(1)
    .get();

  if (snap.empty) return "";
  return snap.docs[0].id;
}

async function resolveUidForSubscription(subscription) {
  const customId = subscription && subscription.custom_id ? String(subscription.custom_id) : "";
  if (customId) return customId;

  const subscriptionId = subscription && subscription.id ? String(subscription.id) : "";
  if (!subscriptionId) return "";

  return findUidBySubscriptionId(subscriptionId);
}

function getPayerEmail(subscription) {
  const subscriber = subscription && subscription.subscriber ? subscription.subscriber : null;
  return subscriber && subscriber.email_address ? String(subscriber.email_address) : null;
}

function getPayerId(subscription) {
  const subscriber = subscription && subscription.subscriber ? subscription.subscriber : null;
  return subscriber && subscriber.payer_id ? String(subscriber.payer_id) : null;
}

async function writeMembershipFromSubscription(subscription, sourceEventType) {
  const subscriptionId = subscription && subscription.id ? String(subscription.id) : "";
  const status = subscription && subscription.status ? String(subscription.status) : "UNKNOWN";
  const planId = subscription && subscription.plan_id ? String(subscription.plan_id) : "";
  const uid = await resolveUidForSubscription(subscription);

  if (!subscriptionId || !uid) {
    return { updated: false, reason: "missing_uid_or_subscription" };
  }

  const userRef = db.collection("users").doc(uid);
  const userSnap = await userRef.get();
  const current = userSnap.exists ? (userSnap.data() || {}) : {};
  const plan = getPlanFromPlanId(planId);
  const now = FieldValue.serverTimestamp();

  const baseUpdate = {
    paypalSubscriptionId: subscriptionId,
    paypalPlanId: planId || null,
    paypalStatus: status,
    paypalPayerId: getPayerId(subscription),
    paypalSubscriberEmail: getPayerEmail(subscription),
    paypalUpdatedAt: now,
    membershipSource: "paypal",
    updatedAt: now
  };

  if (sourceEventType) {
    baseUpdate.paypalLastEventType = String(sourceEventType).slice(0, 120);
  }

  if (current.membershipTier === "lifetime") {
    await userRef.set(baseUpdate, { merge: true });
    return { updated: true, membershipActive: true, lifetime: true, status };
  }

  if (ACTIVE_PAYPAL_STATUSES.has(status)) {
    await userRef.set(Object.assign({}, baseUpdate, {
      membershipActive: true,
      membershipTier: "member",
      membershipPlan: plan,
      membershipUpdatedAt: now
    }), { merge: true });

    return { updated: true, membershipActive: true, status, plan };
  }

  if (INACTIVE_PAYPAL_STATUSES.has(status)) {
    await userRef.set(Object.assign({}, baseUpdate, {
      membershipActive: false,
      membershipTier: "free",
      membershipPlan: plan,
      membershipUpdatedAt: now
    }), { merge: true });

    return { updated: true, membershipActive: false, status, plan };
  }

  await userRef.set(baseUpdate, { merge: true });
  return { updated: true, membershipActive: !!current.membershipActive, status, plan };
}

function mapFunctionError(err) {
  if (err && err.message && err.message.indexOf("PAYPAL_") === 0) {
    return new functions.https.HttpsError("failed-precondition", err.message);
  }

  return new functions.https.HttpsError("internal", "payment_operation_failed");
}

exports.createPaypalCheckout = functions.region(REGION).https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError("unauthenticated", "sign_in_required");
  }

  const uid = context.auth.uid;
  const plan = normalizePlan(data && data.plan);
  const method = normalizeMethod(data && data.method);

  if (!plan) {
    throw new functions.https.HttpsError("invalid-argument", "invalid_plan");
  }

  try {
    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    const userData = userSnap.exists ? (userSnap.data() || {}) : {};
    const tier = userData.membershipTier || "free";

    if (userData.membershipActive === true && (tier === "member" || tier === "lifetime")) {
      return { alreadyActive: true };
    }

    const planId = getPlanId(plan);
    const requestId = crypto.randomUUID ? crypto.randomUUID() : `${uid}-${Date.now()}`;
    const subscription = await paypalRequest("/v1/billing/subscriptions", {
      method: "POST",
      headers: {
        "PayPal-Request-Id": requestId
      },
      body: {
        plan_id: planId,
        custom_id: uid,
        application_context: {
          brand_name: "ChessDrills",
          locale: "en-US",
          shipping_preference: "NO_SHIPPING",
          user_action: "SUBSCRIBE_NOW",
          return_url: buildReturnUrl("/payment/success", { provider: "paypal", plan, method }),
          cancel_url: buildReturnUrl("/payment/cancel", { provider: "paypal", plan, method })
        }
      }
    });

    const approvalUrl = getApprovalUrl(subscription);
    if (!approvalUrl) {
      throw new Error("PAYPAL_APPROVAL_URL_MISSING");
    }

    await userRef.set({
      pendingPaypalSubscriptionId: subscription.id || null,
      pendingPaypalPlan: plan,
      pendingPaypalMethod: method,
      pendingPaypalCreatedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    return {
      approvalUrl,
      subscriptionId: subscription.id || "",
      plan,
      method
    };
  } catch (err) {
    throw mapFunctionError(err);
  }
});

exports.syncPaypalMembership = functions.region(REGION).https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError("unauthenticated", "sign_in_required");
  }

  const uid = context.auth.uid;
  const subscriptionId = data && data.subscriptionId ? String(data.subscriptionId) : "";

  try {
    const subscription = await getSubscription(subscriptionId);
    const ownerUid = await resolveUidForSubscription(subscription);

    if (ownerUid !== uid) {
      throw new functions.https.HttpsError("permission-denied", "subscription_owner_mismatch");
    }

    return writeMembershipFromSubscription(subscription, "CLIENT_SYNC");
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    throw mapFunctionError(err);
  }
});



// Verify a recent checkout payment separately from membership activation.
exports.getPaypalPurchase = functions.region(REGION).https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError("unauthenticated", "sign_in_required");
  }

  const uid = context.auth.uid;
  const subscriptionId = String((data && data.subscriptionId) || "").trim();
  if (!subscriptionId || subscriptionId.length > 128) {
    throw new functions.https.HttpsError("invalid-argument", "invalid_subscription_id");
  }

  try {
    const snap = await db.collection("users").doc(uid).get();
    const account = snap.exists ? (snap.data() || {}) : {};
    const createdAt = account.pendingPaypalCreatedAt;
    const startedAt = createdAt && typeof createdAt.toMillis === "function" ? createdAt.toMillis() : 0;
    const now = Date.now();
    if (account.pendingPaypalSubscriptionId !== subscriptionId || !startedAt ||
        startedAt >= now || now - startedAt > 7 * 24 * 60 * 60 * 1000) {
      return { purchase: null };
    }

    const subscription = await getSubscription(subscriptionId);
    if (await resolveUidForSubscription(subscription) !== uid) {
      throw new functions.https.HttpsError("permission-denied", "subscription_owner_mismatch");
    }

    const query = new URLSearchParams({
      start_time: new Date(startedAt).toISOString(),
      end_time: new Date(now).toISOString()
    });
    const result = await paypalRequest(`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/transactions?${query}`);
    const transactions = Array.isArray(result.transactions) ? result.transactions : [];
    const paid = transactions.filter((transaction) => {
      const amount = transaction.amount_with_breakdown && transaction.amount_with_breakdown.gross_amount;
      const time = Date.parse(transaction.time);
      return transaction.status === "COMPLETED" && transaction.id && amount &&
        /^[A-Z]{3}$/.test(amount.currency_code || "") &&
        Number.isFinite(Number(amount.value)) && Number(amount.value) > 0 &&
        time >= startedAt && time <= now;
    }).sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    if (!paid.length) return { purchase: null };

    const transaction = paid[0];
    return { purchase: {
      conversionId: String(transaction.id),
      value: Number(transaction.amount_with_breakdown.gross_amount.value),
      currency: transaction.amount_with_breakdown.gross_amount.currency_code,
      itemCount: 1
    } };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    throw mapFunctionError(err);
  }
});

exports.cancelPaypalSubscription = functions.region(REGION).https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError("unauthenticated", "sign_in_required");
  }

  const uid = context.auth.uid;

  try {
    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    const userData = userSnap.exists ? (userSnap.data() || {}) : {};
    const subscriptionId = userData.paypalSubscriptionId ? String(userData.paypalSubscriptionId).trim() : "";

    if (!subscriptionId) {
      throw new functions.https.HttpsError("failed-precondition", "paypal_subscription_missing");
    }

    const subscription = await getSubscription(subscriptionId);
    const subscriptionUid = subscription && subscription.custom_id ? String(subscription.custom_id) : "";

    if (subscriptionUid && subscriptionUid !== uid) {
      throw new functions.https.HttpsError("permission-denied", "subscription_owner_mismatch");
    }

    const status = subscription && subscription.status ? String(subscription.status) : "UNKNOWN";
    const plan = getPlanFromPlanId(subscription && subscription.plan_id ? String(subscription.plan_id) : userData.paypalPlanId);
    const now = FieldValue.serverTimestamp();

    if (!INACTIVE_PAYPAL_STATUSES.has(status)) {
      await cancelSubscription(subscriptionId, data && data.reason);
    }

    await userRef.set({
      paypalSubscriptionId: subscriptionId,
      paypalPlanId: subscription && subscription.plan_id ? String(subscription.plan_id) : userData.paypalPlanId || null,
      paypalStatus: "CANCELLED",
      paypalCancelRequestedAt: now,
      paypalUpdatedAt: now,
      paypalLastEventType: "CLIENT_CANCEL",
      membershipActive: false,
      membershipTier: "free",
      membershipPlan: plan,
      membershipSource: "paypal",
      membershipUpdatedAt: now,
      updatedAt: now
    }, { merge: true });

    return {
      ok: true,
      cancelled: true,
      membershipActive: false,
      status: "CANCELLED",
      plan
    };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    throw mapFunctionError(err);
  }
});

function readWebhookEvent(req) {
  if (req.body && typeof req.body === "object") return req.body;

  const raw = req.rawBody ? req.rawBody.toString("utf8") : "";
  if (!raw) return null;

  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function verifyPaypalWebhook(req, event) {
  const payload = {
    auth_algo: req.get("paypal-auth-algo") || "",
    cert_url: req.get("paypal-cert-url") || "",
    transmission_id: req.get("paypal-transmission-id") || "",
    transmission_sig: req.get("paypal-transmission-sig") || "",
    transmission_time: req.get("paypal-transmission-time") || "",
    webhook_id: requireEnv("PAYPAL_WEBHOOK_ID"),
    webhook_event: event
  };

  if (!payload.auth_algo || !payload.cert_url || !payload.transmission_id || !payload.transmission_sig || !payload.transmission_time) {
    return false;
  }

  const result = await paypalRequest("/v1/notifications/verify-webhook-signature", {
    method: "POST",
    body: payload
  });

  return result && result.verification_status === "SUCCESS";
}

function getSubscriptionIdFromEvent(event) {
  const resource = event && event.resource ? event.resource : {};
  return String(
    resource.id ||
    resource.subscription_id ||
    resource.billing_agreement_id ||
    resource.billing_subscription_id ||
    ""
  );
}

async function processPaypalEvent(event) {
  const eventType = event && event.event_type ? String(event.event_type) : "";
  const subscriptionId = getSubscriptionIdFromEvent(event);

  if (!subscriptionId) {
    return { ignored: true, reason: "missing_subscription_id", eventType };
  }

  const subscription = await getSubscription(subscriptionId);
  return writeMembershipFromSubscription(subscription, eventType);
}

exports.paypalWebhook = functions.region(REGION).https.onRequest(async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  const event = readWebhookEvent(req);
  if (!event) {
    res.status(400).send("Invalid JSON");
    return;
  }

  try {
    const verified = await verifyPaypalWebhook(req, event);
    if (!verified) {
      res.status(401).send("Invalid PayPal webhook signature");
      return;
    }

    await processPaypalEvent(event);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error("paypalWebhook failed", err);
    res.status(500).send("Webhook processing failed");
  }
});


// Retain the callable for older clients. New free reviews run entirely locally.
exports.authorizeGameReview = functions.region(REGION).https.onCall(async (data, context) => {
  const action = data && data.action;
  const gameKey = data && data.gameKey;
  if (action !== "review" && action !== "pack") {
    throw new functions.https.HttpsError("invalid-argument", "invalid_review_action");
  }
  if (action === "review") {
    if (typeof gameKey !== "string" || gameKey.length > 20000 ||
        !/^[a-h][1-8][a-h][1-8][qrbn]?( [a-h][1-8][a-h][1-8][qrbn]?)*$/.test(gameKey)) {
      throw new functions.https.HttpsError("invalid-argument", "invalid_review_game");
    }
    return { allowed: true, paid: false, policyVersion: 2 };
  }
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError("unauthenticated", "sign_in_required");
  }
  const snap = await db.collection("users").doc(context.auth.uid).get();
  if (!snap.exists || !hasTrainingAccess(snap.data())) {
    throw new functions.https.HttpsError("permission-denied", "membership_required");
  }
  return { allowed: true, paid: true, policyVersion: 2 };
});

exports.trainingWorkspace = functions.region(REGION).https.onCall(createTrainingHandler({
  db, timestamp: () => FieldValue.serverTimestamp(),
  HttpsError: functions.https.HttpsError
}));

exports.weaknessHistory = functions.region(REGION).https.onCall(require('./weaknessHistory').createWeaknessHandler({
  db, HttpsError: functions.https.HttpsError
}));


const { createProgressionService, createProgressionStatusHandler } = require("./progression");

// Progression remains disabled until the final earning policy is approved.
// Only verified server adapters may call the internal award API.
const progression = createProgressionService({
  db, timestamp: () => FieldValue.serverTimestamp()
});
exports.progressionStatus = functions.region(REGION).https.onCall(createProgressionStatusHandler({
  service: progression, HttpsError: functions.https.HttpsError
}));

const { createProgressionVisionHandler } = require("./progressionVision");
// Server-checked solution pilot; progression remains disabled.
exports.progressionVision = functions.region(REGION).https.onCall(createProgressionVisionHandler({
  service: progression, HttpsError: functions.https.HttpsError
}));

const { createProgressionPracticeHandler } = require("./progressionPractice");
exports.progressionPractice = functions.region(REGION).https.onCall(createProgressionPracticeHandler({
  service: progression, HttpsError: functions.https.HttpsError
}));

const { createProgressionClockHandler, createProgressionRushHandler } = require("./progressionClock");
exports.progressionClock = functions.region(REGION).https.onCall(createProgressionClockHandler({
  service: progression, HttpsError: functions.https.HttpsError
}));
exports.progressionRush = functions.region(REGION).https.onCall(createProgressionRushHandler({
  service: progression, HttpsError: functions.https.HttpsError
}));

exports.progressionProfileRecommendation = functions.region(REGION).https.onCall(async (data, context) => {
  if (!context.auth?.uid) throw new functions.https.HttpsError("unauthenticated", "sign_in_required");
  if (!data || Object.keys(data).length !== 1 || !["avatar", "accounts", "public_profile", "customize_profile"].includes(data.id)) {
    throw new functions.https.HttpsError("invalid-argument", "invalid_profile_recommendation");
  }
  return progression.claimProfileRecommendation(context.auth.uid, data.id);
});

// Account-private Lichess credentials; live Board API traffic remains in the browser.
exports.lichessConnection = functions.region(REGION).runWith({ secrets: ["LICHESS_CONNECTION_KEY"] }).https.onCall(
  require("./lichessConnection").createLichessConnectionHandler({
    db, HttpsError: functions.https.HttpsError, getSecret: () => process.env.LICHESS_CONNECTION_KEY
  })
);

// Online play earns a separate, server-verified lifetime game counter.
exports.progressionMultiplayer = functions.region(REGION).runWith({ secrets: ["LICHESS_CONNECTION_KEY"] }).https.onCall(
  require("./progressionMultiplayer").createMultiplayerProgressionHandler({
    db, service: progression, HttpsError: functions.https.HttpsError, getSecret: () => process.env.LICHESS_CONNECTION_KEY
  })
);

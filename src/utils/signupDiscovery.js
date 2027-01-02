import { doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase";
import { trackEvent } from "./trackEvent";

import { SIGNUP_DISCOVERY_SOURCES, SIGNUP_DISCOVERY_OTHER_LIMIT } from "./signupDiscoveryOptions";

// Keep the response independent of the existing automatic discovery attribution.
// A single private document per account also makes counts straightforward.
export async function saveSignupDiscovery(user, { source, other = "" }) {
  if (!user?.uid || !SIGNUP_DISCOVERY_SOURCES.some(option => option.value === source)) {
    throw new Error("Invalid signup discovery response");
  }

  const ref = doc(db, "signupDiscovery", user.uid);
  const created = await runTransaction(db, async transaction => {
    const existing = await transaction.get(ref);
    if (existing.exists()) return false;
    transaction.set(ref, {
      reportedSource: source,
      other: source === "other" ? String(other).trim().slice(0, SIGNUP_DISCOVERY_OTHER_LIMIT) : "",
      createdAt: serverTimestamp()
    });
    return true;
  });

  // Never forward free text to Analytics. The allowlisted category is sufficient.
  if (created) trackEvent("signup_discovery_response", { reported_source: source }, user, { persist: false });
}

export function trackSignupDiscoverySkip(user) {
  trackEvent("signup_discovery_response", { reported_source: "skipped" }, user, { persist: false });
}

// Firebase authentication is authoritative. expectedUid only guards a client
// account change while the callable is acquiring its Firebase ID token.
export async function requestPilotConnection(uid, data) {
  const [{ httpsCallable }, { auth, functions }] = await Promise.all([import("firebase/functions"), import("../firebase")]);
  if (!uid || auth.currentUser?.uid !== uid) throw new Error("ChessDrills account changed. Try again.");
  const result = await httpsCallable(functions, "lichessConnection")({ ...data, expectedUid: uid });
  if (auth.currentUser?.uid !== uid) throw new Error("ChessDrills account changed. Try again.");
  return result.data;
}

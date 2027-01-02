import React, { createContext, lazy, Suspense, useContext, useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { saveSignupDiscovery, trackSignupDiscoverySkip } from "../utils/signupDiscovery";

const SignupDiscoverySurvey = lazy(() => import("./SignupDiscoverySurvey"));
const SignupDiscoveryContext = createContext(() => {});

export function useSignupDiscovery() {
  return useContext(SignupDiscoveryContext);
}

// The signup page unmounts when registration redirects. Keep the optional
// survey in memory above the destination, never in the URL or account state.
export default function SignupDiscoveryProvider({ children }) {
  const { user } = useAuth();
  const [pending, setPending] = useState(null);
  const matchedUid = useRef(null);
  const uid = user?.uid;
  const pendingUid = pending?.uid;
  const visible = !!pendingUid && uid === pendingUid;

  useEffect(() => {
    if (!pendingUid) {
      matchedUid.current = null;
    } else if (uid === pendingUid) {
      matchedUid.current = pendingUid;
    } else if (uid || matchedUid.current === pendingUid) {
      // Never display an outstanding survey for a different account.
      setPending(null);
    }
  }, [uid, pendingUid]);

  const close = () => setPending(null);
  return (
    <SignupDiscoveryContext.Provider value={setPending}>
      {children}
      {visible && (
        <Suspense fallback={null}>
          <SignupDiscoverySurvey
            key={pendingUid}
            onAnswer={response => saveSignupDiscovery(pending, response)}
            onComplete={close}
            onSkip={saving => {
              if (!saving) trackSignupDiscoverySkip(pending);
              close();
            }}
          />
        </Suspense>
      )}
    </SignupDiscoveryContext.Provider>
  );
}

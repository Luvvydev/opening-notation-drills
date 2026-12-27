import React, { useCallback, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import ProtectedRoute from "../auth/ProtectedRoute";
import { ONLINE_PATH, canNavigateDuringPilotCancellation } from "../online/lichessPilot";

// Retain the original controller only while a canceled seek is being reconciled.
// The instant it is safe to dispose, release the hidden workspace.
export default function PilotWorkspaceRoute({ component: Component }) {
  const { user, authLoading } = useAuth();
  const location = useLocation();
  const active = location.pathname === ONLINE_PATH;
  const [, refresh] = useState(0);
  const onBackgroundSettled = useCallback(() => refresh(value => value + 1), []);
  if (authLoading) return null;
  if (!user?.uid) return active ? <ProtectedRoute exact path={ONLINE_PATH} component={Component} /> : null;
  if (!active && !canNavigateDuringPilotCancellation(user.uid)) return null;
  return <div hidden={!active}><Component key={user.uid} active={active} onBackgroundSettled={onBackgroundSettled} /></div>;
}

import { ProfileProgression, useProgression, progressionBorder } from "./ProgressionDisplay";
import { readRewardSoundEnabled, setRewardSoundEnabled } from "../training/progressionSound";
// Profile.js
import React, { useEffect, useRef, useState, useCallback } from "react";
import { Link, useLocation } from "react-router-dom";
import TopNav from "./TopNav";
import WorkspaceIcon from "./WorkspaceIcon";
import ProfileAchievements from "./ProfileAchievements";
import TrainingAccountsSettings from "./TrainingAccountsSettings";
import { hasTrainingAccounts, isTrainingAccount, normalizeTrainingAccounts, trainingReviewUrl } from "../training/trainingAccounts";
import { privateAchievementStats } from "../training/achievements";
import { useAuth } from "../auth/AuthProvider";
import { db, functions, serverTimestamp } from "../firebase";
import { doc, onSnapshot, runTransaction, setDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import Chessboard from "chessboardjsx";
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES, getPublicBoardAppearance } from "../theme/boardThemes";
import "./ActivityHeatmap.css";
import "./Profile.css";
import { getActivityDays } from "../utils/activityDays";
import { publicProfileUrl } from "../utils/publicProfileUrl";
import { OPENING_CATALOG } from "../openings/openingCatalog";
import { loadProgress, loadLearnProgress, getOpeningCompletionSummary } from "./openingTrainer/otStorage";
import { getStreakState } from "../utils/streak";
import { trainingDate, TRAINING_CLOCK_UPDATED } from "../training/trainingClock";
import { recordRecommendationActivity } from "../training/recommendations";
import { DAILY_OBJECTIVES_UPDATED, mergeDailyObjectives, readDailyObjectives, readDailyMistakes, readDailyPatterns, PATTERN_DAILY_TARGET, personalizedTrainingStatus } from "../training/dailyObjectives";
import { readWeaknessAccounts, readWeaknessTrend } from "../review/weaknessInsights";

import { loadMasteryProgress } from "../training/workspace";

const LS_SETTINGS_KEY = "notation_trainer_opening_settings_v1";
const SECRET_UNLOCK_KEY = "chessdrills.secret_easteregg_v1";
const AVATAR_KEY = "chessdrills.avatar_v1";

const PREMIUM_TRAINING = [
  { to: "/training?mode=patterns", icon: "puzzles", title: "Pattern Recognition", description: "Spot common tactics faster." },
  { to: "/training?mode=mistakes", icon: "review", title: "Personalized Training", description: "Practice mistakes from your own games." },
  { to: "/openings", icon: "openings", title: "Opening Training", description: "Learn and drill your repertoire." }
];

const PROGRESS_EVENTS = {
  hanging: "left a piece hanging",
  opponent: "missed an opponent threat",
  fork: "missed a knight fork",
  mate: "missed mate in one",
  mateTwo: "missed mate in two",
  otherFork: "missed a fork",
  skewer: "missed a skewer",
  discovered: "missed a discovered check",
  conversion: "gave up a winning advantage"
};

const KONAMI_KEYS = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];

function loadSecretUnlocked() {
  try {
    return window.localStorage.getItem(SECRET_UNLOCK_KEY) === "1";
  } catch (_) {
    return false;
  }
}

function saveSecretUnlocked(v) {
  try {
    window.localStorage.setItem(SECRET_UNLOCK_KEY, v ? "1" : "0");
  } catch (_) {}

}

function loadAvatar() {
  try {
    const raw = window.localStorage.getItem(AVATAR_KEY);
    return raw ? String(raw) : "";
  } catch (_) {
    return "";
  }
}

function saveAvatar(dataUrl) {
  try {
    if (!dataUrl) window.localStorage.removeItem(AVATAR_KEY);
    else window.localStorage.setItem(AVATAR_KEY, String(dataUrl));
  } catch (_) {}
}

function safeJsonParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return fallback;
  }
}

function loadLocalSettings() {
  const defaults = {
    showConfetti: true,
    playSounds: true,
    boardTheme: DEFAULT_THEME,
    pieceTheme: "default",
    coachTheme: "default"
  };

  try {
    const raw = window.localStorage.getItem(LS_SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = safeJsonParse(raw, defaults);
    return {
      showConfetti: parsed.showConfetti !== false,
      playSounds: parsed.playSounds !== false,
      boardTheme: parsed.boardTheme || DEFAULT_THEME,
      pieceTheme: parsed.pieceTheme || "default",
      coachTheme: parsed.coachTheme || "default"
    };
  } catch (_) {
    return defaults;
  }
}

function readSavedAppearance() {
  try {
    return safeJsonParse(window.localStorage.getItem(LS_SETTINGS_KEY), null);
  } catch (_) {
    return null;
  }
}

function saveLocalSettings(patch) {
  const cur = loadLocalSettings();
  const next = { ...cur, ...(patch || {}) };
  try {
    window.localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(next));
  } catch (_) {}
  return next;
}

function normalizeUsername(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "");
}

function ymdFromDate(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function startOfWeekSunday(dt) {
  const d = new Date(dt);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0 Sun
  d.setDate(d.getDate() - day);
  return d;
}

function addDays(dt, days) {
  const d = new Date(dt);
  d.setDate(d.getDate() + days);
  return d;
}

function activityLevel(count) {
  const n = Number(count) || 0;
  if (n <= 0) return 0;
  if (n === 1) return 1;
  if (n <= 3) return 2;
  if (n <= 6) return 3;
  return 4;
}

function buildLocalTrainingSnapshot(progress, learnProgress, streakState) {
  const safeProgress = progress && typeof progress === "object" ? progress : { lines: {}, openings: {} };
  const safeLearn = learnProgress && typeof learnProgress === "object" ? learnProgress : { openings: {} };

  let linesLearned = 0;
  let openingsCompleted = 0;
  let totalPrestige = 0;

  const openingMap = (safeProgress && safeProgress.openings) || {};
  Object.keys(openingMap).forEach((key) => {
    totalPrestige += Math.max(0, Number(openingMap[key] && openingMap[key].prestigeCount) || 0);
  });

  for (let i = 0; i < OPENING_CATALOG.length; i += 1) {
    const opening = OPENING_CATALOG[i];
    const summary = getOpeningCompletionSummary(safeProgress, safeLearn, opening.key, opening.lines || []);
    linesLearned += Number(summary.completed) || 0;
    if (summary.isComplete) openingsCompleted += 1;
  }

  return {
    streakCurrent: Number(streakState && streakState.current) || 0,
    linesLearned,
    openingsCompleted,
    totalPrestige
  };
}

function formatTrialRemaining(targetMs) {
  const remainingMs = Math.max(0, (Number(targetMs) || 0) - Date.now());
  const totalMinutes = Math.floor(remainingMs / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${minutes}m left`;
  return `${minutes}m left`;
}

function buildHeatmap(daysMap, weeks) {
  const CELL = 16;
  const GAP = 4;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const endWeekStart = startOfWeekSunday(today);
  const start = addDays(endWeekStart, -(weeks - 1) * 7);

  const columns = [];
  for (let w = 0; w < weeks; w += 1) {
    const weekStart = addDays(start, w * 7);
    const cells = [];
    for (let r = 0; r < 7; r += 1) {
      const dt = addDays(weekStart, r);
      dt.setHours(0, 0, 0, 0);

      const isFuture = dt.getTime() > today.getTime();
      const ymd = ymdFromDate(dt);

      const raw = !isFuture && daysMap && Object.prototype.hasOwnProperty.call(daysMap, ymd) ? daysMap[ymd] : 0;
      const count = Number(raw) || 0;

      cells.push({
        ymd,
        count,
        level: isFuture ? 0 : activityLevel(count),
        isFuture
      });
    }
    columns.push({ weekStart, cells });
  }

  const monthLabels = [];
  let lastMonthKey = "";
  for (let w = 0; w < columns.length; w += 1) {
    const ws = columns[w].weekStart;
    const y = ws.getFullYear();
    const m = ws.getMonth(); // 0-11
    const monthKey = `${y}-${m}`;

    if (monthKey !== lastMonthKey) {
      const mon = ws.toLocaleString(undefined, { month: "short" });

      // If "Jan" appears twice in a 53 week window, disambiguate by adding the year suffix.
      const needsYear = mon === "Jan" || (lastMonthKey && lastMonthKey.slice(0, 4) !== String(y));
      const label = needsYear ? `${mon} '${String(y).slice(2)}` : mon;

      monthLabels.push({
        weekIndex: w,
        label,
        leftPx: w * (CELL + GAP)
      });

      lastMonthKey = monthKey;
    }
  }

  const widthPx = weeks * CELL + (weeks - 1) * GAP;

  return { columns, monthLabels, widthPx };
}

function syncBoardAppearance(userRef, uid, username, fallback) {
  const publicRef = doc(db, "publicProfiles", username);
  return runTransaction(db, async (tx) => {
    const privateSnapshot = await tx.get(userRef);
    if (!privateSnapshot.exists()) return;
    const account = privateSnapshot.data();
    if (normalizeUsername(account.username) !== username) return;

    const publicSnapshot = await tx.get(publicRef);
    const previous = publicSnapshot.data()?.settings;
    const saved = account.settings;
    const settings = getPublicBoardAppearance(saved, getPublicBoardAppearance(fallback, previous));

    if (saved?.boardTheme !== settings.boardTheme || saved?.pieceTheme !== settings.pieceTheme) {
      tx.set(userRef, { settings, updatedAt: serverTimestamp() }, { merge: true });
    }
    if (!publicSnapshot.exists()) {
      const displayName = String(account.displayName || "").trim().slice(0, 40) || username;
      tx.set(publicRef, { uid, username, displayName, settings, updatedAt: serverTimestamp() });
    } else if (previous?.boardTheme !== settings.boardTheme || previous?.pieceTheme !== settings.pieceTheme
      || Object.keys(previous || {}).length !== 2) {
      // Replace the map so legacy private fields cannot fail the public allowlist.
      tx.update(publicRef, { settings, updatedAt: serverTimestamp() });
    }
  });
}

export default function Profile() {
  const { user, membershipTier, userDoc, userDocLoading, hasPaidMembership, trialActive, trialEligible, trialExpired, trialEndsAtMs } = useAuth();

 

  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [userData, setUserData] = useState(null);
  const [activityTick, setActivityTick] = useState(0);
  const trainingUid = user?.uid;
  const avatarProgression = useProgression(trainingUid);
  const [dailyDate, setDailyDate] = useState(() => trainingDate(trainingUid));
  const [weaknessAccount, setWeaknessAccount] = useState("auto");
  const [weaknessGroup, setWeaknessGroup] = useState("auto");
  const [showBoardPreview, setShowBoardPreview] = useState(true);
  const [profileError, setProfileError] = useState("");
  const [membershipActionError, setMembershipActionError] = useState("");
  const [membershipActionMessage, setMembershipActionMessage] = useState("");
  const [cancelSubscriptionBusy, setCancelSubscriptionBusy] = useState(false);

  const [editingUsername, setEditingUsername] = useState(false);
  const [editingDisplayName, setEditingDisplayName] = useState(false);
  const [boardTheme, setBoardTheme] = useState(DEFAULT_THEME);
  const [rewardSounds, setRewardSounds] = useState(readRewardSoundEnabled);
  const [pieceTheme, setPieceTheme] = useState("default");
  const [coachTheme, setCoachTheme] = useState("default");
  const [secretUnlocked, setSecretUnlocked] = useState(false);
  const [avatarDataUrl, setAvatarDataUrl] = useState("");
  const [previewWidth, setPreviewWidth] = useState(320);
  const boardPreviewRef = useRef(null);
  const konamiRef = useRef({ idx: 0 });
  const longPressTimerRef = useRef(null);
  const longPressFiredRef = useRef(false);
  const avatarInputRef = useRef(null);
  const unlockSecretRef = useRef(null);
  const membershipPlan = (userData && userData.membershipPlan) || (userDoc && userDoc.membershipPlan) || null;
  const paypalSubscriptionId = (userData && userData.paypalSubscriptionId) || (userDoc && userDoc.paypalSubscriptionId) || "";
  const membershipSource = (userData && userData.membershipSource) || (userDoc && userDoc.membershipSource) || "";
  const trialRemainingLabel = trialActive ? formatTrialRemaining(trialEndsAtMs) : "";

  const [masteryProgress, setMasteryProgress] = useState(null);
  const masteryUid = user?.uid;
  const { hash, key: locationKey } = useLocation();
  useEffect(() => {
    if (hash !== "#membership" || !masteryUid || userDocLoading) return undefined;
    const frame = window.requestAnimationFrame(() => {
      const section = document.getElementById("membership");
      if (!section) return;
      section.focus({ preventScroll: true });
      section.scrollIntoView({ block: "start", behavior: "auto" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hash, locationKey, masteryUid, userDocLoading]);
  const masteryAccess = hasPaidMembership || trialActive;
  useEffect(() => {
    setMasteryProgress(null);
    if (!masteryUid || !masteryAccess) return;
    let active = true;
    loadMasteryProgress(masteryUid).then(stats => {
      if (active) setMasteryProgress({ uid: masteryUid, stats });
    }).catch(() => {
      if (active) setMasteryProgress({ uid: masteryUid, error: true });
    });
    return () => { active = false; };
  }, [masteryUid, masteryAccess]);
  const mastery = masteryAccess && masteryProgress?.uid === masteryUid ? masteryProgress : null;

  const localProgress = loadProgress();
  const localLearnProgress = loadLearnProgress();
  const localStreakState = getStreakState();
  const trainingSnapshot = buildLocalTrainingSnapshot(localProgress, localLearnProgress, localStreakState);
  const publicProfileHref = username ? publicProfileUrl(normalizeUsername(username)) : "";

  useEffect(() => {
    const el = boardPreviewRef.current;
    if (!el) return;

    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (!w || Number.isNaN(w)) return;
      const next = Math.max(1, Math.min(360, Math.floor(w)));
      setPreviewWidth(next);
    };

    update();

    let ro;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => update());
      ro.observe(el);
    } else {
      window.addEventListener("resize", update);
    }

    return () => {
      if (ro) ro.disconnect();
      else window.removeEventListener("resize", update);
    };
  }, [showBoardPreview]);


  const usernameInputRef = useRef(null);
  const displayNameInputRef = useRef(null);
  const heatmapScrollRef = useRef(null);

  useEffect(() => {
    const refresh = () => setActivityTick((x) => x + 1);
    const refreshDay = () => setDailyDate(trainingDate(trainingUid));
    refreshDay();
    window.addEventListener(TRAINING_CLOCK_UPDATED, refreshDay);
    const interval = window.setInterval(refreshDay, 60000);
    window.addEventListener("focus", refreshDay);
    window.addEventListener(DAILY_OBJECTIVES_UPDATED, refresh);
    window.addEventListener("weakness:updated", refresh);
    window.addEventListener("weakness:cloud-updated", refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("activity:updated", refresh);
    window.addEventListener("progress:updated", refresh);
    window.addEventListener("learnprogress:updated", refresh);
    window.addEventListener("streak:updated", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener(TRAINING_CLOCK_UPDATED, refreshDay);
      window.removeEventListener("focus", refreshDay);
      window.removeEventListener(DAILY_OBJECTIVES_UPDATED, refresh);
      window.removeEventListener("weakness:updated", refresh);
      window.removeEventListener("weakness:cloud-updated", refresh);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("activity:updated", refresh);
      window.removeEventListener("progress:updated", refresh);
      window.removeEventListener("learnprogress:updated", refresh);
      window.removeEventListener("streak:updated", refresh);
    };
  }, [trainingUid]);

  useEffect(() => {
    // Load theme from localStorage on first mount
    const s = loadLocalSettings();
    setBoardTheme(s.boardTheme || DEFAULT_THEME);
    setPieceTheme(s.pieceTheme || "default");
    setCoachTheme(s.coachTheme || "default");
    setSecretUnlocked(loadSecretUnlocked());
    setAvatarDataUrl(loadAvatar());
  }, []);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (!e) return;
      const t = e.target;
      const tag = t && t.tagName;
      const editable = t && t.isContentEditable;
      if (editable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      const key = e.key === "B" ? "b" : e.key === "A" ? "a" : e.key;
      const st = konamiRef.current || { idx: 0 };

      if (key === KONAMI_KEYS[st.idx]) {
        st.idx += 1;
      } else {
        st.idx = key === KONAMI_KEYS[0] ? 1 : 0;
      }

      if (st.idx >= KONAMI_KEYS.length) {
        st.idx = 0;
        if (unlockSecretRef.current) unlockSecretRef.current();
      }

      konamiRef.current = st;
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      try { cancelLongPress(); } catch (_) {}
    };
  }, []);

  useEffect(() => {
    const el = boardPreviewRef.current;
    if (!el) return;

    const recalc = () => {
      const w = Math.min(360, Math.max(240, el.clientWidth || 320));
      setPreviewWidth(w);
    };

    recalc();
    window.addEventListener("resize", recalc);
    return () => window.removeEventListener("resize", recalc);
  }, []);
;

  useEffect(() => {
    const el = heatmapScrollRef.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
  }, [activityTick]);

  useEffect(() => {
    if (!user) return;

    const ref = doc(db, "users", user.uid);
    let syncKey = "";

    // Live updates so activityDays written by cloudSync shows up immediately
    const unsub = onSnapshot(
      ref,
      (snap) => {
        const data = snap.exists() ? snap.data() : {};
        setUserData(data);
        setDisplayName(data.displayName || "");
        setUsername(data.username || "");

        const remoteTheme = data && data.settings && data.settings.boardTheme;
        if (remoteTheme) {
          setBoardTheme((cur) => (cur === remoteTheme ? cur : remoteTheme));
          saveLocalSettings({ boardTheme: remoteTheme });
        }

        const remoteAvatar = data && data.avatar && data.avatar.dataUrl ? String(data.avatar.dataUrl) : "";
        if (remoteAvatar) {
          setAvatarDataUrl((cur) => {
            if (cur) return cur;
            saveAvatar(remoteAvatar);
            return remoteAvatar;
          });
        }

        const remotePieceTheme = data && data.settings && data.settings.pieceTheme;
        if (remotePieceTheme) {
          setPieceTheme((cur) => (cur === remotePieceTheme ? cur : remotePieceTheme));
          saveLocalSettings({ pieceTheme: remotePieceTheme });
        }

        const remoteCoachTheme = data && data.settings && data.settings.coachTheme;
        if (remoteCoachTheme) {
          setCoachTheme((cur) => (cur === remoteCoachTheme ? cur : remoteCoachTheme));
          saveLocalSettings({ coachTheme: remoteCoachTheme });
        }
        const publicUsername = normalizeUsername(data.username);
        const localAppearance = readSavedAppearance();
        const appearance = getPublicBoardAppearance(data.settings, localAppearance);
        const nextSyncKey = JSON.stringify([publicUsername, appearance]);
        if (publicUsername && syncKey !== nextSyncKey) {
          syncKey = nextSyncKey;
          syncBoardAppearance(ref, user.uid, publicUsername, localAppearance).catch(() => {
            if (syncKey === nextSyncKey) syncKey = "";
          });
        }
      },
      () => {
        // ignore
      }
    );

    return () => {
      try { unsub(); } catch (_) {}
    };
  }, [user]);

  useEffect(() => {
    if (editingUsername && usernameInputRef.current) {
      usernameInputRef.current.focus();
    }
  }, [editingUsername]);

  useEffect(() => {
    if (editingDisplayName && displayNameInputRef.current) {
      displayNameInputRef.current.focus();
    }
  }, [editingDisplayName]);

  function unlockSecret() {
    if (loadSecretUnlocked()) {
      setSecretUnlocked(true);
      return;
    }

    saveSecretUnlocked(true);
    setSecretUnlocked(true);

    // Immediate payoff.
    const next = saveLocalSettings({ boardTheme: "purpleblack", pieceTheme: "alpha" });
    setBoardTheme(next.boardTheme || DEFAULT_THEME);

    setPieceTheme(next.pieceTheme || "default");


    persistAppearance({ boardTheme: next.boardTheme, pieceTheme: next.pieceTheme });
  }

  function normalizeSecretInput(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/\s+/g, "")
      .replace(/[^a-z0-9]/g, "");
  }

  useEffect(() => {
    unlockSecretRef.current = unlockSecret;
  });

  function matchesSecret(s) {
    const x = normalizeSecretInput(s);
    if (!x) return false;

    // "Konami" string formats.
    if (x === "uuddlrlrba") return true;
    if (x === "upupdowndownleftrightleftrightba") return true;
    if (x === "upupdowndownleftrightleftrightbastart") return true;

    // Allow letters only typed with no arrows.
    if (x === "konami") return true;

    return false;
  }

  function promptForSecret() {
    const v = window.prompt("Enter secret code");
    if (!v) return;
    if (matchesSecret(v)) unlockSecret();
  }

  function beginLongPress() {
    if (longPressTimerRef.current) return;
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressFiredRef.current = true;
      promptForSecret();
    }, 650);
  }

  function cancelLongPress() {
    if (!longPressTimerRef.current) return;
    clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  }


const resizeImageToDataUrl = useCallback((file, maxSize) => {
  return new Promise((resolve, reject) => {
    try {
      if (!file) return resolve("");

      const reader = new FileReader();
      reader.onerror = () => reject(new Error("read_failed"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("image_failed"));
        img.onload = () => {
          try {
            const w0 = img.width || 0;
            const h0 = img.height || 0;
            if (!w0 || !h0) return resolve("");

            const s = Math.max(w0, h0);
            const scale = s > maxSize ? (maxSize / s) : 1;
            const w = Math.max(1, Math.round(w0 * scale));
            const h = Math.max(1, Math.round(h0 * scale));

            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;

            const ctx = canvas.getContext("2d");
            if (!ctx) return resolve("");
            ctx.drawImage(img, 0, 0, w, h);

            // JPEG keeps size down. 0.86 usually looks fine for avatars.
            const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
            resolve(dataUrl);
          } catch (e) {
            reject(e);
          }
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    } catch (e) {
      reject(e);
    }
  });
}, []);

async function onAvatarFileChange(e) {
  const f = e && e.target && e.target.files && e.target.files[0] ? e.target.files[0] : null;
  if (!f) return;
  try {
    const dataUrl = await resizeImageToDataUrl(f, 256);
    if (!dataUrl) return;

    saveAvatar(dataUrl);
    setAvatarDataUrl(dataUrl);

    await syncPublicProfile({ avatar: { dataUrl } });

    // Best effort cloud sync. If it fails (rules/size), local still works.
    if (user) {
      try {
        const ref = doc(db, "users", user.uid);
        await runTransaction(db, async (tx) => {
          tx.set(ref, { avatar: { dataUrl, updatedAt: serverTimestamp() }, updatedAt: serverTimestamp() }, { merge: true });
        });
        recordRecommendationActivity(user.uid, "avatar");
      } catch (_) {}
    }
  } catch (_) {
    // ignore
  } finally {
    try {
      if (avatarInputRef.current) avatarInputRef.current.value = "";
    } catch (_) {}
  }
}

function openAvatarPicker() {
  try {
    if (avatarInputRef.current) avatarInputRef.current.click();
  } catch (_) {}
}

function onAvatarClick() {
  // Prevent click firing after long press prompt.
  if (longPressFiredRef.current) {
    longPressFiredRef.current = false;
    return;
  }
  openAvatarPicker();
}


async function syncPublicProfile(patch) {
  if (!user) return;
  const un = normalizeUsername(username);
  if (!un) return;

  const publicRef = doc(db, "publicProfiles", un);

  const base = {
    uid: user.uid,
    username: un,
    displayName: (displayName || "").trim() || "Player",
    updatedAt: serverTimestamp()
  };

  const merged = { ...base, ...(patch || {}) };

  try {
    await setDoc(publicRef, merged, { merge: true });
  } catch (_) {
    // ignore
  }
}

  const saveProfile = async () => {
    setProfileError("");
    const un = normalizeUsername(username);
    const dn = displayName.trim() || un;

    if (!user) return;

    if (!un || un.length < 3) {
      setProfileError("Username must be at least 3 characters.");
      return;
    }

    const userRef = doc(db, "users", user.uid);
    const usernameRef = doc(db, "usernames", un);
    const publicRef = doc(db, "publicProfiles", un);

    try {
      // 1) Claim username mapping (create if missing, never update)
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(usernameRef);
        if (snap.exists()) {
          const existingUid = snap.data() && snap.data().uid ? snap.data().uid : "";
          if (existingUid && existingUid !== user.uid) {
            throw new Error("Username already taken");
          }
          // If it already belongs to this uid, leave it untouched (avoid update permissions).
          return;
        }
        tx.set(usernameRef, { uid: user.uid });
      });

      // 2) Save private profile fields (this must succeed even if public sync fails)
      await setDoc(
        userRef,
        {
          displayName: dn,
          username: un,
          email: user.email,
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );

      // 3) Best-effort public profile sync (do not block saving)
      try {
        await syncBoardAppearance(userRef, user.uid, un, readSavedAppearance());
        const publicProfile = {
          uid: user.uid,
          username: un,
          displayName: dn,
          avatar: { dataUrl: avatarDataUrl || "" },
          activityDays:
            userData && userData.activityDays && typeof userData.activityDays === "object"
              ? userData.activityDays
              : {},
          publicBadge:
            membershipTier === "lifetime"
              ? "Lifetime Member"
              : hasPaidMembership
              ? "Member"
              : trialActive
              ? "Trial"
              : "",
          updatedAt: serverTimestamp()
        };
        await setDoc(publicRef, publicProfile, { merge: true });
      } catch (_) {
        // ignore (public profile rules might be stricter than private profile rules)
      }

      setEditingUsername(false);
      setEditingDisplayName(false);
    } catch (err) {
      const msg = err && err.message ? String(err.message) : "Could not save profile. Try again.";
      setProfileError(msg);
    }
  };

  async function persistAppearance(settings) {
    if (!user) return;
    try {
      await setDoc(doc(db, "users", user.uid), { settings, updatedAt: serverTimestamp() }, { merge: true });
    } catch (_) {
      // The device preference remains available if the private write fails.
    }
  }

  const onChangeBoardTheme = (nextTheme) => {
    const next = saveLocalSettings({ boardTheme: nextTheme });
    setBoardTheme(next.boardTheme || DEFAULT_THEME);
    persistAppearance({ boardTheme: next.boardTheme });
  };

  const onChangePieceTheme = (nextPieceTheme) => {
    const next = saveLocalSettings({ pieceTheme: nextPieceTheme });
    setPieceTheme(next.pieceTheme || "default");
    persistAppearance({ pieceTheme: next.pieceTheme });
  };

  const onChangeCoachTheme = (nextCoachTheme) => {
    const next = saveLocalSettings({ coachTheme: nextCoachTheme });
    setCoachTheme(next.coachTheme || "default");
    persistAppearance({ coachTheme: next.coachTheme });
  };

  const cancelPaypalSubscription = async () => {
    setMembershipActionError("");
    setMembershipActionMessage("");

    if (!paypalSubscriptionId) {
      setMembershipActionError("No PayPal subscription was found for this account.");
      return;
    }

    const confirmed = window.confirm("Cancel your PayPal subscription? Premium access will end immediately.");
    if (!confirmed) return;

    setCancelSubscriptionBusy(true);

    try {
      const cancelSubscription = httpsCallable(functions, "cancelPaypalSubscription");
      await cancelSubscription({ reason: "Cancelled from ChessDrills profile" });
      setMembershipActionMessage("Subscription cancelled. Premium access has been turned off.");
    } catch (err) {
      const code = err && err.code ? String(err.code) : "";
      const message = err && err.message ? String(err.message) : "";

      if (message.indexOf("paypal_subscription_missing") !== -1) {
        setMembershipActionError("No PayPal subscription was found for this account.");
      } else if (code.indexOf("permission-denied") !== -1 || message.indexOf("subscription_owner_mismatch") !== -1) {
        setMembershipActionError("This PayPal subscription does not belong to this signed in account.");
      } else {
        setMembershipActionError("Could not cancel the subscription. Try again or manage it from PayPal.");
      }
    } finally {
      setCancelSubscriptionBusy(false);
    }
  };

  const openPaymentOptions = () => {
    try {
      window.location.href = process.env.REACT_APP_PAYPAL_MANAGE_URL || "https://www.paypal.com/myaccount/autopay/";
    } catch (_) {}
  };

  if (!user) return null;
  return renderProfile();

  // Keep the conditional view separate from the hook execution path.
  function renderProfile() {
  const trainingAccounts = userDoc?.trainingAccounts;
  const hasAccounts = hasTrainingAccounts(trainingAccounts);
  let weaknessTrend = null;
  let weaknessAccounts = [];
  let scannedAccounts = [];
  let weaknessStorageUnavailable = false;
  try {
    scannedAccounts = readWeaknessAccounts(window.localStorage, user.uid);
    weaknessAccounts = scannedAccounts.filter(account => isTrainingAccount(trainingAccounts, account.source, account.username));
    const storage = window.localStorage;
    const candidates = weaknessAccounts.flatMap(account => {
      const groups = [...new Set(account.games.map(game => `${game.speed}:${game.rated}`))];
      return groups.map(group => ({ account, group, games: account.games.filter(game => `${game.speed}:${game.rated}` === group) }));
    }).filter(item => !weaknessAccounts.some(account => account.key === weaknessAccount) || item.account.key === weaknessAccount)
      .sort((a, b) => Number(b.games.length >= 20) - Number(a.games.length >= 20) || b.games[0].playedAt - a.games[0].playedAt);
    const preferred = candidates[0];
    if (preferred) weaknessTrend = readWeaknessTrend(storage, user.uid, preferred.account.key,
      weaknessGroup === "auto" ? preferred.group : weaknessGroup);
  } catch (_) { weaknessStorageUnavailable = true; }

  const trainingFocus = weaknessTrend?.recommendation;
  const designated = normalizeTrainingAccounts(trainingAccounts);
  const practiceSource = weaknessTrend?.source || (designated.chesscom ? "chesscom" : "lichess");
  const practiceUsername = weaknessTrend?.username || designated[practiceSource];
  const trendRows = (weaknessTrend?.comparisons || []).filter(item => item.sampleSize && (item.earlier || item.recent))
    .sort((a, b) => Math.max(b.earlier, b.recent) - Math.max(a.earlier, a.recent));
  const bestImprovement = trendRows.reduce((best, item) => (
    item.earlier - item.recent > (best ? best.earlier - best.recent : 0) ? item : best
  ), null);
  const biggestSetback = trendRows.reduce((worst, item) => (
    item.recent - item.earlier > (worst ? worst.recent - worst.earlier : 0) ? item : worst
  ), null);
  const progressHighlight = bestImprovement || biggestSetback;
  const comparisonSample = weaknessTrend?.comparisons?.find(item => item.sampleSize)?.sampleSize;
  const remoteDaily = userData?.dailyTraining?.[dailyDate] || userDoc?.dailyTraining?.[dailyDate];
  const tacticsDone = mergeDailyObjectives(readDailyObjectives(user.uid, dailyDate), remoteDaily).tactics || readDailyPatterns(user.uid, dailyDate, remoteDaily).count >= PATTERN_DAILY_TARGET;
  const reviewed = readDailyMistakes(user.uid, dailyDate, remoteDaily).count;
  const trainingStatus = personalizedTrainingStatus({ tacticsDone, reviewed, mastery });
  const masteredPositions = mastery?.stats?.mastered || 0;

  return (
    <>
      <TopNav title="Chess Opening Drills" hideHero />

      <div className="profile-wrap">
        <div className="profile-card">
          <h1 className="profile-accessible-heading">Profile</h1>
          <div className="profile-overview">
          <section className="profile-summary-identity" aria-label="Account overview">
          <div className="profile-overview-header">
          <div className="profile-page-heading">



<input
  ref={avatarInputRef}
  type="file"
  accept="image/*"
  onChange={onAvatarFileChange}
  style={{ display: "none" }}
/>

          <div className="profile-avatar-control">
          <div
            className={`profile-avatar-trigger${avatarDataUrl ? " has-custom-avatar" : ""}${progressionBorder(avatarProgression)}`}
            onMouseDown={beginLongPress}
            onMouseUp={cancelLongPress}
            onMouseLeave={cancelLongPress}
            onTouchStart={beginLongPress}
            onTouchEnd={cancelLongPress}
            onTouchCancel={cancelLongPress}
            onClick={onAvatarClick}
            style={{
              width: 70,
              height: 70,
              borderRadius: 999,
              margin: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 35,
              fontWeight: 800,
              background: "radial-gradient(circle at 30% 30%, rgba(183,177,255,0.95), rgba(58,44,110,0.95))",
              border: "1px solid rgba(255,255,255,0.14)",
              boxShadow: progressionBorder(avatarProgression) ? undefined : "0 10px 26px rgba(0,0,0,0.35)",
              userSelect: "none",
              WebkitUserSelect: "none",
              touchAction: "manipulation",
              cursor: "pointer"
            }}
            title={avatarDataUrl ? "Change avatar" : "Upload avatar"}
            aria-label={avatarDataUrl ? "Change avatar" : "Upload avatar"}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onAvatarClick();
              }
            }}
          >
{avatarDataUrl ? (
              <img
                src={avatarDataUrl}
                alt="Avatar"
                style={{ width: "100%", height: "100%", borderRadius: 999, objectFit: "cover" }}
              />
            ) : (
              (displayName || username || "?").trim().slice(0, 1).toUpperCase()
            )}
            <span className="profile-avatar-camera" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 7h4l2-3h4l2 3h4a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" />
                <circle cx="12" cy="13" r="3.5" />
              </svg>
            </span>
          </div>
          {!avatarDataUrl && <button type="button" className="profile-avatar-upload-label" onClick={openAvatarPicker}>Upload avatar</button>}
          </div>
          <div className="profile-hero-name">
            <h2>{displayName || username || "Player"}</h2>
            <div className="profile-hero-handle">{username ? `@${username}` : "Set a username in Account details"}</div>
            <div className="profile-hero-membership">{membershipTier === "lifetime" ? "Lifetime Member" : hasPaidMembership ? "Premium Member" : trialActive ? "Premium Trial" : "Free Member"}</div>
          </div>
          </div>

            <div className="profile-focus-actions">
              {publicProfileHref ? (
                <Link className="profile-focus-btn profile-focus-btn-primary" to={publicProfileHref}>
                  View public profile
                </Link>
              ) : null}

              <Link className="profile-focus-btn" to="/leaderboards">
                Open leaderboards
              </Link>
            </div>
          </div>

          <ProfileProgression uid={user?.uid} />
          <ul className="profile-identity-strip" aria-label="Training totals">
            <li>Current streak <strong>{trainingSnapshot.streakCurrent || 0}</strong></li>
            <li>Lines learned <strong>{trainingSnapshot.linesLearned || 0}</strong></li>
            <li>Openings cleared <strong>{trainingSnapshot.openingsCompleted || 0}</strong></li>
            <li>Prestige <strong>{trainingSnapshot.totalPrestige || 0}</strong></li>
          </ul>

          <ProfileAchievements key={user?.uid} metrics={privateAchievementStats(localProgress, localStreakState, getActivityDays(), userData?.activityDays)} />

          <details className="profile-account-settings" open={editingUsername || editingDisplayName ? true : undefined}>
            <summary>Account details</summary>
          <div className="profile-toprow">
            <div>
              <div className="profile-label">Username</div>
              {!editingUsername ? (
                <div className="profile-row">
                  <div className="profile-value">@{username}</div>
                  <button onClick={() => setEditingUsername(true)}>✎</button>
                </div>
              ) : (
                <div className="profile-row">
                <input
                  ref={usernameInputRef}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      saveProfile();
                    }
                  }}
                  aria-label="Username"
                />
                </div>
              )}

              <div style={{ marginTop: 16 }}>
                <div className="profile-label">Display name</div>
                {!editingDisplayName ? (
                  <div className="profile-row">
                    <div className="profile-value">{displayName}</div>
                    <button onClick={() => setEditingDisplayName(true)}>✎</button>
                  </div>
                ) : (
                  <input
                    ref={displayNameInputRef}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                )}
              </div>
            </div>

            <div>
              <div className="profile-label">Email</div>
              <div className="profile-value">{user.email}</div>
            </div>

            <div>
              <div className="profile-label">Membership Status</div>
              <div className="profile-value">
                {membershipTier === "lifetime" ? "Lifetime Member" : trialActive ? "Free Trial" : hasPaidMembership ? (membershipPlan === "yearly" ? "Member (Yearly)" : "Member (Monthly)") : trialExpired ? "Trial Ended" : "Free"}
              </div>
            </div>
          </div>

          {(editingUsername || editingDisplayName) && (
            <div style={{ marginTop: 16 }}>
              <button onClick={saveProfile}>Save profile</button>
              <button
                onClick={() => {
                  setEditingUsername(false);
                  setEditingDisplayName(false);
                  setDisplayName(userData?.displayName || "");
                  setUsername(userData?.username || "");
                }}
              >
                Cancel
              </button>

              {profileError ? (
                <div style={{ marginTop: 10, fontSize: 13, color: "rgba(255, 180, 180, 0.95)" }}>
                  {profileError}
                </div>
              ) : null}
            </div>
          )}

          <label className="profile-reward-sounds">
            <input type="checkbox" checked={rewardSounds} onChange={e => { setRewardSoundEnabled(e.target.checked); setRewardSounds(e.target.checked); }} />
            Reward sounds <small>(this device)</small>
          </label>

          </details>

          </section>

          <section className="profile-weakness-card" aria-label="Weakness tracking">
            <div className="profile-weakness-header">
              <h2>Training focus</h2>
              {weaknessTrend && <div className="profile-weakness-filters">
                <select aria-label="Chess account" className="profile-select" value={weaknessTrend.accountKey} onChange={e => { setWeaknessAccount(e.target.value); setWeaknessGroup("auto"); }}>
                  {weaknessAccounts.map(account => <option key={account.key} value={account.key}>{account.username} · {account.source === "lichess" ? "Lichess" : "Chess.com"}</option>)}
                </select>
                <select aria-label="Game type" className="profile-select" value={weaknessTrend.groupKey} onChange={e => setWeaknessGroup(e.target.value)}>
                  {weaknessTrend.groups.map(group => <option key={group.key} value={group.key}>{group.rated ? "Rated" : "Unrated"} {group.speed}</option>)}
                </select>
              </div>}
            </div>
            <TrainingAccountsSettings key={user.uid} uid={user.uid} accounts={trainingAccounts} suggestions={scannedAccounts} loading={userDocLoading} openRequested={hash === "#chess-accounts"} />
            <div className="profile-training-focus">
              <div className="profile-training-main">
              <div className="profile-training-copy">
                <h3>{trainingFocus ? trainingFocus.title : weaknessTrend ? "Keep practicing" : "Find your weaknesses"}</h3>
                {!trainingFocus && <p>{weaknessTrend ? "No tracked weaknesses detected in this sample. Analyze more games to learn more." : weaknessStorageUnavailable ? "Browser storage is unavailable." : !hasAccounts ? "Set your chess accounts to personalize training." : "Analyze recent games to find positions to practice."}</p>}
                {trainingFocus && <small>{({
                  hanging: "Check whether your pieces are safe before you move.",
                  opponent: "Look for your opponent’s threats before planning your next move.",
                  fork: "Look for knight moves that attack two pieces at once.",
                  mate: "Look for an immediate checkmate before choosing your move.",
                  mateTwo: "Look for forcing moves that lead to checkmate in two.",
                  otherFork: "Look for chances to attack two pieces with one move.",
                  skewer: "Look for valuable pieces lined up behind each other.",
                  discovered: "Look for moves that uncover a check on the king.",
                  conversion: "You're reaching winning positions. The next step is turning those leads into wins."
                })[trainingFocus.key] || trainingFocus.tip}</small>}
              </div>
              <Link className="profile-focus-btn profile-training-action" to={hasAccounts ? trainingReviewUrl(practiceSource, practiceUsername, trainingFocus?.key) : "/profile#chess-accounts"} onClick={() => { if (!hasAccounts) { const details = document.getElementById("chess-accounts"); if (details) details.open = true; } }}>{trainingFocus ? "Practice" : hasAccounts ? "Analyze games" : "Set accounts"} →</Link>
            </div>
            {masteryAccess && <div className="profile-training-session">
              <div>
                <h4>Personalized training</h4>
                <p role={trainingStatus.loading ? "status" : undefined} className={trainingStatus.complete ? "profile-training-milestone" : undefined}>{trainingStatus.complete && <span aria-hidden="true">✓ </span>}{trainingStatus.message}</p>
                {masteredPositions > 0 && <p className="profile-training-milestone"><span aria-hidden="true">✓ </span>{masteredPositions} {masteredPositions === 1 ? "position" : "positions"} mastered</p>}
              </div>
              <Link className="profile-focus-btn" to={trainingStatus.link}>
                {trainingStatus.action} →
              </Link>
            </div>}
            {weaknessTrend && <div className="profile-trends">
              <h4>Your progress</h4>
              {progressHighlight ? <p className="profile-progress-highlight">
                You {PROGRESS_EVENTS[progressHighlight.key]} in{" "}
                <strong className={bestImprovement ? "trend-better" : "trend-worse"}>{progressHighlight.recent} of your last {progressHighlight.sampleSize}</strong>
                {" "}reviewed games, {bestImprovement ? "down" : "up"} from {progressHighlight.earlier} in the previous {progressHighlight.sampleSize}.
              </p> : <p>{comparisonSample
                ? trendRows.length ? `Your results held steady over your last ${comparisonSample} reviewed games and the ${comparisonSample} before.` : "No tracked mistakes in either group of reviewed games."
                : "Review 20 games of this type to see your progress."}</p>}
              <details className="profile-training-details">
                <summary>See all stats</summary>
                {trendRows.length > 0 && <div className="profile-trends-list">
                  {trendRows.map(item => <div className="profile-trend-row" key={item.key}>
                    <span>{item.label.charAt(0).toUpperCase() + item.label.slice(1)}</span>
                    <strong className={item.recent < item.earlier ? "trend-better" : item.recent > item.earlier ? "trend-worse" : "trend-same"}>
                      {item.earlier} to {item.recent} of {item.sampleSize} games
                    </strong>
                  </div>)}
                </div>}
                {weaknessTrend.weaknesses.some(item => item.count > 0) && <p>All reviewed games in this filter</p>}
                {weaknessTrend.weaknesses.filter(item => item.count > 0).map(item => <div className="profile-weakness-meter" key={item.key}><div><span>{item.label}</span><span>{item.count} of {item.analyzed} games</span></div></div>)}
                <p>Material awareness progress</p>
                {weaknessTrend.sampleSize ? <div className="profile-weakness-comparison">
                  <strong>{weaknessTrend.earlier - weaknessTrend.recent >= 2 ? "You're leaving pieces hanging less frequently." : weaknessTrend.recent - weaknessTrend.earlier >= 2 ? "You're leaving pieces hanging more frequently." : "Your material awareness is about the same."}</strong>
                  {[["Before training", weaknessTrend.earlier], ["Recent games", weaknessTrend.recent]].map(([label, count]) => <div className="profile-weakness-meter" key={label}><div><span>{label}</span><span>{count} of {weaknessTrend.sampleSize}</span></div><meter min={0} max={weaknessTrend.sampleSize} value={count} aria-label={label} /></div>)}
                </div> : weaknessTrend.accountKey === "all" || weaknessTrend.groupKey === "all" ? <p>Select an account and game type to compare like-for-like progress.</p> : weaknessTrend.trainedAt ? <p>{Math.max(0, 10 - weaknessTrend.recentCount)} more games after training and {Math.max(0, 10 - weaknessTrend.earlierCount)} before training needed.</p> : <p>Practice hanging pieces to start tracking improvement.</p>}
              </details>
            </div>}
            </div>
          </section>
          </div>

          <div className="activity-section">
            <div className="profile-activity-heading">
              <div className="profile-label">Your Activity</div>
              <div className="activity-legend-row">
              <div className="activity-legend-label">Less</div>
              <div className="activity-legend-swatches">
                <span className="activity-cell level-0" />
                <span className="activity-cell level-1" />
                <span className="activity-cell level-2" />
                <span className="activity-cell level-3" />
                <span className="activity-cell level-4" />
              </div>
              <div className="activity-legend-label">More</div>
              </div>
            </div>

            {(() => {
              const localDays = getActivityDays();
              const remoteDays =
                userData && userData.activityDays && typeof userData.activityDays === "object"
                  ? userData.activityDays
                  : {};

              const merged = { ...remoteDays };
              Object.keys(localDays).forEach((k) => {
                const a = Number(merged[k]) || 0;
                const b = Number(localDays[k]) || 0;
                merged[k] = Math.max(a, b);
              });

              const { columns, monthLabels } = buildHeatmap(merged, 53);
              const any = columns.some((col) => col.cells.some((c) => c.level > 0));
              const dowLabels = ["", "Mon", "", "Wed", "", "Fri", ""]; // GitHub-style labels

              return (
                <div className="activity-scroll" ref={heatmapScrollRef}>
                  <div className="activity-inner">
                    <div className="activity-heatmap-wrap">
                      <div className="activity-dow" aria-hidden="true">
                        {dowLabels.map((lab, idx) => (
                          <div key={idx} className="activity-dow-label">
                            {lab}
                          </div>
                        ))}
                      </div>

                      <div>
                        <div className="activity-months">
                          {monthLabels.map((m) => (
                            <div
                              key={m.weekIndex + ":" + m.label}
                              className="activity-month"
                              style={{ left: `calc(${m.weekIndex / columns.length * 100}% + ${m.weekIndex / columns.length * 3}px)` }}
                            >
                              {m.label}
                            </div>
                          ))}
                        </div>

                        <div className="activity-grid" role="img" aria-label="Activity heatmap">
                          {columns.map((col, w) => (
                            <div className="activity-week" key={w}>
                              {col.cells.map((c) => (
                                <div
                                  key={c.ymd}
                                  className={`activity-cell level-${c.level}${c.isFuture ? " is-future" : ""}`}
                                  title={c.isFuture ? "" : `${c.ymd}  ${c.count} activity`}
                                />
                              ))}
                            </div>
                          ))}
                        </div>

                  {!any && (
                    <div className="activity-empty">Keep drilling to start building your history.</div>
                  )}

                  <div className="activity-note">
                    Daily training activity
                  </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          <div className="profile-section profile-appearance">
            <div
              className="profile-section-title"
              onMouseDown={beginLongPress}
              onMouseUp={cancelLongPress}
              onMouseLeave={cancelLongPress}
              onTouchStart={beginLongPress}
              onTouchEnd={cancelLongPress}
              onTouchCancel={cancelLongPress}
            >
              Board Appearance
            </div>

            <div className={`profile-appearance-layout${showBoardPreview ? " has-preview" : ""}`}>
            <div className="profile-appearance-controls">
            <div className="profile-setting-row">
              <label className="profile-setting-label" htmlFor="profile-board-theme">Board Color</label>
              <select
                className="profile-select"
                id="profile-board-theme"
                value={boardTheme || DEFAULT_THEME}
                onChange={(e) => onChangeBoardTheme(e.target.value)}
              >
                <option value="chesscom">Chess.com</option>
                <option value="lichess">Lichess</option>
                <option value="darkblue">Dark Blue</option>
                {secretUnlocked ? <option value="purpleblack">Princess</option> : null}
              </select>
            </div>

            {secretUnlocked ? (
              <div className="profile-setting-row">
                <label className="profile-setting-label" htmlFor="profile-piece-theme">Piece Set</label>
                <select
                  className="profile-select"
                  id="profile-piece-theme"
                  value={pieceTheme || "default"}
                  onChange={(e) => onChangePieceTheme(e.target.value)}
                >
                  <option value="default">Default</option>
                  <option value="alpha">High Contrast</option>
                </select>
              </div>
            ) : null}

            {secretUnlocked ? (
              <div className="profile-setting-row">
                <label className="profile-setting-label" htmlFor="profile-coach-theme">Coach</label>
                <select
                  className="profile-select"
                  id="profile-coach-theme"
                  value={coachTheme || "default"}
                  onChange={(e) => onChangeCoachTheme(e.target.value)}
                >
                  <option value="default">Default</option>
                  <option value="princess">Princess</option>
                </select>
              </div>
            ) : null}

            <button type="button" className="profile-preview-toggle" aria-expanded={showBoardPreview} onClick={() => setShowBoardPreview(value => !value)}>{showBoardPreview ? "Hide board preview" : "Show board preview"}</button>
            </div>
            {showBoardPreview && <div className="profile-board-preview" ref={boardPreviewRef}>
              <Chessboard
                width={previewWidth}
                position="start"
                draggable={false}
                pieceTheme={(PIECE_THEMES && PIECE_THEMES[pieceTheme || "default"]) || undefined}
                {...BOARD_THEMES[boardTheme || DEFAULT_THEME]}
              />
            </div>}

            </div>
          </div>
            <section className="profile-membership-tools" id="membership" tabIndex={-1} aria-labelledby="profile-membership-title">
              <h2 className="profile-membership-title" id="profile-membership-title">Membership</h2>

              {
              membershipTier === "lifetime" ? (
                <div className="profile-membership-row">
                  <div className="profile-membership-text">Lifetime Member</div>
                </div>
              ) : hasPaidMembership ? (
                <>
                  <div className="profile-membership-row">
                    <div className="profile-membership-text">
                      {membershipPlan === "yearly" ? "Yearly subscription" : "Monthly subscription"}
                    </div>
                    {membershipSource === "paypal" && paypalSubscriptionId ? (
                      <button
                        type="button"
                        className="profile-membership-btn"
                        onClick={cancelPaypalSubscription}
                        disabled={cancelSubscriptionBusy}
                      >
                        {cancelSubscriptionBusy ? "Cancelling..." : "Cancel Subscription"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="profile-membership-btn"
                        onClick={openPaymentOptions}
                      >
                        Manage in PayPal
                      </button>
                    )}
                  </div>
                  {membershipActionMessage ? (
                    <div className="profile-membership-note">{membershipActionMessage}</div>
                  ) : null}
                  {membershipActionError ? (
                    <div className="profile-membership-error">{membershipActionError}</div>
                  ) : null}
                </>
              ) : trialActive ? (
                <div className="profile-membership-row">
                  <div className="profile-membership-text">3 day Premium trial active. {trialRemainingLabel}</div>
                  <button
                    type="button"
                    className="profile-membership-btn"
                    onClick={() => { try { window.location.href = "/about"; } catch (_) {} }}
                  >
                    Join Now
                  </button>
                </div>
              ) : trialEligible ? (
                <div className="profile-membership-row">
                  <div className="profile-membership-text">Try all Premium training free for 3 days.</div>
                  <button
                    type="button"
                    className="profile-membership-btn"
                    onClick={() => { try { window.location.href = "/about"; } catch (_) {} }}
                  >
                    Start Free Trial
                  </button>
                </div>
              ) : (
                <div className="profile-membership-row">
                  <div className="profile-membership-text">Your Premium trial has ended. Free reviews and opening Learn remain available.</div>
                  <button
                    type="button"
                    className="profile-membership-btn"
                    onClick={() => { try { window.location.href = "/about"; } catch (_) {} }}
                  >
                    Join Now
                  </button>
                </div>
              )
            }
              {hasPaidMembership && (
                <div className="profile-premium-training">
                  <h3>Your Premium training</h3>
                  <ul>
                    {PREMIUM_TRAINING.map(({ to, icon, title, description }) => (
                      <li key={to}>
                        <Link to={to}>
                          <WorkspaceIcon name={icon} />
                          <span><strong>{title}</strong><small>{description}</small></span>
                          <span className="profile-premium-arrow" aria-hidden="true">→</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <details className="profile-premium-details">
                    <summary>What’s included with Premium?</summary>
                    <p>Pattern Recognition, personalized training from saved mistakes, saved review history, Mistake Packs from multiple games, and full opening training.</p>
                  </details>
                </div>
              )}
            </section>
        </div>
      </div>
    </>
  );
  }
}
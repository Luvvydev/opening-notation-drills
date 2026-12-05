import React, { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import TopNav from "./TopNav";
import Chessboard from "chessboardjsx";
import { BOARD_THEMES, DEFAULT_THEME, PIECE_THEMES } from "../theme/boardThemes";
import "./ActivityHeatmap.css";
import { db } from "../firebase";
import { collection, doc, getDoc, getDocs, limit, orderBy, query } from "firebase/firestore";
import { leaderboardScopeKey } from "../utils/periodKeys";
import { getSyntheticLeaderboardProfile } from "./syntheticLeaderboardProfiles";

function ymdFromDate(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDays(dt, days) {
  const d = new Date(dt);
  d.setDate(d.getDate() + days);
  return d;
}

function startOfWeekSunday(dt) {
  const d = new Date(dt);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0 = Sun
  d.setDate(d.getDate() - day);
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

function buildHeatmap(daysMap, weeks, endDate = new Date(), cell = 16, gap = 4) {
  const CELL = Number(cell) || 16;
  const GAP = Number(gap) || 4;

  const today = new Date(endDate);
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

      const raw =
        !isFuture && daysMap && Object.prototype.hasOwnProperty.call(daysMap, ymd)
          ? daysMap[ymd]
          : 0;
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
    const m = ws.getMonth();
    const monthKey = `${y}-${m}`;

    if (monthKey !== lastMonthKey) {
      const mon = ws.toLocaleString(undefined, { month: "short" });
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

function normalizeUsername(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "");
}

function getMembershipStatus(profileData) {
  // Inference:
  // - Public profile should not leak paid status unless you explicitly want that.
  // - If you do want it, store a safe public field (e.g. profileData.publicBadge = "Member").
  if (profileData && typeof profileData.publicBadge === "string" && profileData.publicBadge.trim()) {
    return profileData.publicBadge.trim();
  }
  return "";
}
function tierForScore(score) {
  const s = Number(score) || 0;
  if (s >= 40) return { key: "memory_machine", label: "Memory Machine" };
  if (s >= 20) return { key: "repertoire_architect", label: "Repertoire Architect" };
  if (s >= 10) return { key: "theorist", label: "Theorist" };
  if (s >= 5) return { key: "bookworm", label: "Bookworm" };
  if (s >= 1) return { key: "novice", label: "Novice" };
  return { key: "unranked", label: "Unranked" };
}

function latestActiveDay(activityDays) {
  const days = activityDays && typeof activityDays === "object" ? activityDays : {};
  const keys = Object.keys(days).filter((k) => (Number(days[k]) || 0) > 0);
  if (!keys.length) return "";
  keys.sort();
  return keys[keys.length - 1];
}

function formatYmdShort(ymd) {
  if (!ymd || typeof ymd !== "string") return "";
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  return `${m}/${d}/${String(y).slice(2)}`;
}

function getPath(obj, path) {
  if (!obj || typeof obj !== "object") return undefined;
  const parts = String(path || "").split(".");
  let cur = obj;
  for (const p of parts) {
    if (!cur || typeof cur !== "object" || !(p in cur)) return undefined;
    cur = cur[p];
  }
  return cur;
}

function pickNumber(obj, paths) {
  for (const p of paths) {
    const v = getPath(obj, p);
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
    if (Number.isFinite(n) && n === 0 && v === 0) return 0;
  }
  return null;
}

export default function PublicProfile() {
  const { username } = useParams();
  const un = normalizeUsername(username);

  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const heatmapScrollRef = useRef(null);
  const boardWrapRef = useRef(null);
  const [boardWidth, setBoardWidth] = useState(320);
  const [isMobile, setIsMobile] = useState(false);
  const [lbLoading, setLbLoading] = useState(false);
  const [lbWeek, setLbWeek] = useState({ rank: null, score: 0 });
  const [lbAll, setLbAll] = useState({ rank: null, score: 0 });
  const [liveStats, setLiveStats] = useState(null);

  useEffect(() => {
    const mq = window.matchMedia ? window.matchMedia("(max-width: 520px)") : null;

    const apply = () => {
      if (mq) setIsMobile(!!mq.matches);
      else setIsMobile((window.innerWidth || 0) <= 520);
    };

    apply();

    if (!mq) {
      window.addEventListener("resize", apply);
      return () => window.removeEventListener("resize", apply);
    }

    const onChange = () => apply();
    try {
      if (mq.addEventListener) mq.addEventListener("change", onChange);
      else mq.addListener(onChange);
    } catch (_) {}

    return () => {
      try {
        if (mq.removeEventListener) mq.removeEventListener("change", onChange);
        else mq.removeListener(onChange);
      } catch (_) {}
    };
  }, []);

  useEffect(() => {
    const el = heatmapScrollRef.current;
    if (!el) return;

    // Auto scroll visitors to the most recent day.
    requestAnimationFrame(() => {
      try {
        el.scrollLeft = el.scrollWidth;
      } catch (_) {}
    });
  }, [profile, isMobile]);

  useEffect(() => {
    const el = boardWrapRef.current;
    if (!el) return;

    const clamp = (n) => Math.max(1, Math.min(360, Math.floor(n)));

    const apply = () => {
      const w = el.getBoundingClientRect().width || 0;
      if (w > 0) setBoardWidth(clamp(w));
    };

    apply();

    let ro;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => apply());
      try {
        ro.observe(el);
      } catch (_) {}
    } else {
      window.addEventListener("resize", apply);
    }

    return () => {
      if (ro) ro.disconnect();
      else window.removeEventListener("resize", apply);
    };
  }, [profile]);

  useEffect(() => {
    if (!un) return;

    (async () => {
      const snap = await getDoc(doc(db, "publicProfiles", un));
      if (snap.exists()) {
        setProfile(snap.data());
      } else {
        setProfile(getSyntheticLeaderboardProfile(un));
      }
      setLoading(false);
    })();
  }, [un]);

  useEffect(() => {
    if (!profile || !profile.uid) return;

    let alive = true;

    async function loadRanks() {
      if (profile.isSyntheticLeaderboardProfile) {
        const synthetic = profile.syntheticLeaderboard || {};
        setLbWeek({ rank: null, score: 0 });
        setLbAll({ rank: synthetic.allRank || null, score: Number(synthetic.allScore) || 0 });
        setLbLoading(false);
        return;
      }

      setLbLoading(true);
      try {
        const weekScope = leaderboardScopeKey("week");
        const weeklySnap = await getDocs(
          query(collection(db, "leaderboards_drill_weekly"), orderBy("score", "desc"), limit(200))
        );
        if (!alive) return;

        const weeklyRows = [];
        weeklySnap.forEach((d) => {
          const data = d.data() || {};
          weeklyRows.push({
            uid: d.id,
            score: Number(data.score) || 0,
            weekKey: data.weekKey ? String(data.weekKey) : ""
          });
        });

        const weeklyScoped = weeklyRows.filter((r) => r.score > 0 && r.weekKey === weekScope);
        const weekIdx = weeklyScoped.findIndex((r) => r.uid === profile.uid);
        const weekRank = weekIdx >= 0 ? weekIdx + 1 : null;
        const weekScore = weekIdx >= 0 ? weeklyScoped[weekIdx].score : 0;

        const allSnap = await getDocs(
          query(collection(db, "leaderboards_drill_alltime"), orderBy("score", "desc"), limit(200))
        );
        if (!alive) return;

        const allRows = [];
        allSnap.forEach((d) => {
          const data = d.data() || {};
          allRows.push({
            uid: d.id,
            score: Number(data.score) || 0
          });
        });

        const allScoped = allRows.filter((r) => r.score > 0);
        const allIdx = allScoped.findIndex((r) => r.uid === profile.uid);
        const allRank = allIdx >= 0 ? allIdx + 1 : null;
        const allScore = allIdx >= 0 ? allScoped[allIdx].score : 0;

        setLbWeek({ rank: weekRank, score: weekScore });
        setLbAll({ rank: allRank, score: allScore });
      } catch (_) {
        if (!alive) return;
        setLbWeek({ rank: null, score: 0 });
        setLbAll({ rank: null, score: 0 });
      } finally {
        if (alive) setLbLoading(false);
      }
    }

    loadRanks();

    return () => {
      alive = false;
    };
  }, [profile]);

  useEffect(() => {
  if (!profile || !profile.uid || profile.isSyntheticLeaderboardProfile) return;

  let alive = true;

  async function loadLiveStats() {
    try {
      // Member-only stats are stored under users/{uid}/memberStats/summary
      const statsSnap = await getDoc(doc(db, "users", profile.uid, "memberStats", "summary"));
      if (!alive) return;

      if (!statsSnap.exists()) {
        setLiveStats(null);
        return;
      }

      const data = statsSnap.data() || {};

      const next = {
        openingsTrained: pickNumber(data, ["openingsTrained"]) ?? 0,
        linesLearned: pickNumber(data, ["linesLearned"]) ?? 0,
        totalCompletions: pickNumber(data, ["totalCompletions"]) ?? 0,
        cleanRuns: pickNumber(data, ["cleanRuns"]) ?? 0,
        streakBest: pickNumber(data, ["streakBest"]) ?? 0,
        streakCurrent: pickNumber(data, ["streakCurrent"]) ?? 0
      };

      setLiveStats(next);
    } catch (_) {
      if (!alive) return;
      setLiveStats(null);
    }
  }

  loadLiveStats();

  return () => {
    alive = false;
  };
}, [profile]);


  const membershipStatus = useMemo(() => getMembershipStatus(profile), [profile]);
  const publicStats = useMemo(() => {
    const ps = profile && profile.publicStats && typeof profile.publicStats === "object" ? profile.publicStats : {};
    return {
      openingsTrained: Number(ps.openingsTrained) || 0,
      linesLearned: Number(ps.linesLearned) || 0,
      totalCompletions: Number(ps.totalCompletions) || 0,
      cleanRuns: Number(ps.cleanRuns) || 0,
      streakBest: Number(ps.streakBest) || 0,
      streakCurrent: Number(ps.streakCurrent) || 0
    };
  }, [profile]);

  const shownStats = useMemo(() => {
    const ls = liveStats && typeof liveStats === "object" ? liveStats : {};
    return {
      ...publicStats,
      ...ls
    };
  }, [publicStats, liveStats]);

  const tier = useMemo(() => {
    const score = (lbAll && lbAll.score) || (lbWeek && lbWeek.score) || 0;
    return tierForScore(score);
  }, [lbAll, lbWeek]);

  const lastActive = useMemo(() => {
    const ymd = latestActiveDay(profile && profile.activityDays);
    return ymd ? formatYmdShort(ymd) : "";
  }, [profile]);

  return (
    <>
      {/* Hide hero here so the public profile layout doesn't get shoved around by the big banner */}
      <TopNav title="Chess Opening Drills" hideHero />

      <style>{`
        .pp-wrap { max-width: 1160px; box-sizing: border-box; margin: 0 auto; padding: 32px 28px 56px; color: #edf0f3; }
        .pp-card { min-width: 0; }
        .pp-page-title { font-size: 32px; font-weight: 800; letter-spacing: -.035em; margin: 0 0 24px; }
        .pp-head, .pp-panel, .pp-box { background: #14171b; border: 1px solid #2b3036; border-radius: 10px; padding: 24px; min-width: 0; box-sizing: border-box; }
        .pp-identity { display: flex; align-items: center; gap: 18px; }
        .pp-avatar { width: 72px; height: 72px; object-fit: cover; border-radius: 50%; flex-shrink: 0; }
        .pp-identity-copy { min-width: 0; }
        .pp-name { font-size: 25px; letter-spacing: -.025em; margin: 0 0 3px; overflow-wrap: anywhere; }
        .pp-handle { font-size: 14px; color: #a9adb5; overflow-wrap: anywhere; }
        .pp-membership { font-size: 12px; color: #f4ca51; margin-top: 7px; font-weight: 600; }
        .pp-badges { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 7px; }
        .pp-pill { font-size: 12px; color: #a9adb5; }
        .pp-spotlight-grid { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); border-top: 1px solid #2b3036; margin-top: 20px; padding-top: 16px; }
        .pp-spotlight-card { padding: 4px 18px; min-width: 0; }
        .pp-spotlight-card:first-child { padding-left: 0; }
        .pp-spotlight-card + .pp-spotlight-card { border-left: 1px solid #2b3036; }
        .pp-spotlight-label { font-size: 12px; color: #a9adb5; }
        .pp-spotlight-value { font-size: 24px; font-weight: 800; margin-top: 4px; }
        .pp-section-title { font-size: 18px; font-weight: 700; margin: 24px 0 14px; }
        .pp-panels { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 16px; }
        .pp-panel-head { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
        .pp-panel-title { font-size: 15px; font-weight: 700; }
        .pp-panel-sub, .pp-note { font-size: 12px; color: #a9adb5; }
        .pp-note { margin-top: 10px; }
        .pp-row { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; padding: 10px 0; border-top: 1px solid #2b3036; }
        .pp-row-k { font-size: 13px; color: #a9adb5; }
        .pp-row-v { font-size: 14px; font-weight: 700; white-space: nowrap; }
        .pp-box { margin-top: 18px; }
        .pp-box > .pp-section-title { margin: 0 0 14px; }
        .pp-board-wrap { width: 100%; max-width: 360px; margin: 0 auto; }
        .pp-board-wrap > div { margin: 0 auto; }
        .pp-activity .activity-legend-row { justify-content: flex-end; }
        .pp-activity .activity-inner { display: block; width: 100%; min-width: 680px; }
        .pp-activity .activity-heatmap-wrap { display: grid; grid-template-columns: 28px minmax(0,1fr); gap: 8px; --activity-gap: 3px; }
        .pp-activity .activity-heatmap-wrap > div:last-child { min-width: 0; container-type: inline-size; }
        .pp-activity .activity-grid { grid-template-columns: repeat(53,minmax(0,1fr)); grid-auto-columns: auto; min-width: 0; gap: 3px; }
        .pp-activity .activity-week { grid-template-rows: repeat(7,auto); row-gap: 3px; }
        .pp-activity .activity-grid .activity-cell { box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 1; border-radius: 3px; }
        .pp-activity .activity-dow { --activity-cell: 12px; padding-top: 22px; }
        .pp-activity .activity-inner { container-type: inline-size; }
        .pp-activity .activity-dow { --activity-cell: calc((100cqw - 192px) / 53); }
        .pp-activity .activity-dow-label, .pp-activity .activity-month { font-size: 10px; }
        .pp-activity .activity-months { min-width: 0; width: 100%; }
        .pp-activity .activity-month:first-child { display: none; }
        .pp-activity .activity-note { font-size: 12px; }
        @media (max-width: 820px) { .pp-panels { grid-template-columns: 1fr; } .pp-spotlight-grid { grid-template-columns: repeat(2,minmax(0,1fr)); row-gap: 14px; } .pp-spotlight-card:nth-child(3) { padding-left: 0; border-left: 0; } }
        @media (max-width: 520px) { .pp-wrap { padding: 20px 14px 56px; } .pp-head, .pp-panel, .pp-box { padding: 16px; } .pp-name { font-size: 21px; } .pp-avatar { width: 60px; height: 60px; } }
      `}</style>

      <div className="pp-wrap">
        {loading && <div style={{ maxWidth: 900, margin: "0 auto", opacity: 0.8 }}>Loading…</div>}

        {!loading && !profile && (
          <div className="pp-card">
            <div className="pp-title">Profile not found</div>
            <div style={{ opacity: 0.75, textAlign: "center" }}>/u/{un}</div>
          </div>
        )}

        {profile && (
          <div className="pp-card">
            <h1 className="pp-page-title">Profile</h1>
            <div className="pp-head">
              <div className="pp-identity">
              {profile && profile.avatar && profile.avatar.dataUrl ? (
                <img className="pp-avatar" src={profile.avatar.dataUrl} alt="Avatar" />
              ) : null}

              <div className="pp-identity-copy">
              <h2 className="pp-name">{profile.displayName || "Player"}</h2>
              <div className="pp-handle">{profile.username ? `@${profile.username}` : `@${un}`}</div>

              <div className="pp-membership">{membershipStatus || "Player"}</div>
              <div className="pp-badges">
                <span className="pp-pill">{tier.label}</span>
                {lastActive ? <span className="pp-pill subtle">Last active {lastActive}</span> : null}
              </div>

              </div>
              </div>
              <div className="pp-spotlight-grid">
                <div className="pp-spotlight-card">
                  <div className="pp-spotlight-label">Weekly rank</div>
                  <div className="pp-spotlight-value">{lbWeek && lbWeek.rank ? `#${lbWeek.rank}` : "-"}</div>
                </div>
                <div className="pp-spotlight-card">
                  <div className="pp-spotlight-label">All time rank</div>
                  <div className="pp-spotlight-value">{lbAll && lbAll.rank ? `#${lbAll.rank}` : "-"}</div>
                </div>
                <div className="pp-spotlight-card">
                  <div className="pp-spotlight-label">Current streak</div>
                  <div className="pp-spotlight-value">{shownStats.streakCurrent || 0}</div>
                </div>
                <div className="pp-spotlight-card">
                  <div className="pp-spotlight-label">Lines learned</div>
                  <div className="pp-spotlight-value">{shownStats.linesLearned || 0}</div>
                </div>
              </div>

            </div>

            <div className="pp-section-title">Training identity</div>

            {(() => {
              const hasDrill =
                (shownStats.streakBest || 0) > 0 ||
                (shownStats.streakCurrent || 0) > 0 ||
                (shownStats.linesLearned || 0) > 0;

              const hasTraining =
                (shownStats.openingsTrained || 0) > 0 ||
                (shownStats.totalCompletions || 0) > 0 ||
                (shownStats.cleanRuns || 0) > 0;

              const hasLeaderboards =
                (lbWeek && (lbWeek.rank || lbWeek.score)) ||
                (lbAll && (lbAll.rank || lbAll.score));

              if (!hasDrill && !hasTraining && !hasLeaderboards) {
                return <div className="pp-note">No public stats yet. Stats appear after the player trains.</div>;
              }

              return (
                <div className="pp-panels">
                  <div className="pp-panel">
                    <div className="pp-panel-head">
                      <div className="pp-panel-title">Drill strength</div>
                      <div className="pp-panel-sub">{tier.label}</div>
                    </div>

                    <div className="pp-rowlist">
                      <div className="pp-row">
                        <div className="pp-row-k">Best streak</div>
                        <div className="pp-row-v">{shownStats.streakBest || 0}</div>
                      </div>

                      <div className="pp-row">
                        <div className="pp-row-k">Current streak</div>
                        <div className="pp-row-v">{shownStats.streakCurrent || 0}</div>
                      </div>

                      <div className="pp-row">
                        <div className="pp-row-k">Lines learned</div>
                        <div className="pp-row-v">{shownStats.linesLearned || 0}</div>
                      </div>
                    </div>
                  </div>

                  {hasLeaderboards ? (
                    <div className="pp-panel">
                      <div className="pp-panel-head">
                        <div className="pp-panel-title">Leaderboards</div>
                        {lbLoading ? <div className="pp-panel-sub">Loading</div> : <div className="pp-panel-sub">Drill</div>}
                      </div>

                      <div className="pp-rowlist">
                        <div className="pp-row">
                          <div className="pp-row-k">Weekly</div>
                          <div className="pp-row-v">
                            {lbWeek && lbWeek.rank ? `#${lbWeek.rank}` : "Unranked"}
                            {lbWeek && lbWeek.score ? ` (${lbWeek.score})` : ""}
                          </div>
                        </div>

                        <div className="pp-row">
                          <div className="pp-row-k">All time</div>
                          <div className="pp-row-v">
                            {lbAll && lbAll.rank ? `#${lbAll.rank}` : "Unranked"}
                            {lbAll && lbAll.score ? ` (${lbAll.score})` : ""}
                          </div>
                        </div>
                      </div>

                      <div className="pp-note">Ranks show if the player is in the top 200.</div>
                    </div>
                  ) : null}

                  {hasTraining ? (
                    <div className="pp-panel">
                      <div className="pp-panel-head">
                        <div className="pp-panel-title">Training</div>
                        <div className="pp-panel-sub">Totals</div>
                      </div>

                      <div className="pp-rowlist">
                        <div className="pp-row">
                          <div className="pp-row-k">Openings trained</div>
                          <div className="pp-row-v">{shownStats.openingsTrained || 0}</div>
                        </div>

                        <div className="pp-row">
                          <div className="pp-row-k">Completions</div>
                          <div className="pp-row-v">{shownStats.totalCompletions || 0}</div>
                        </div>

                        <div className="pp-row">
                          <div className="pp-row-k">Clean runs</div>
                          <div className="pp-row-v">{shownStats.cleanRuns || 0}</div>
                        </div>
                      </div>

                      <div className="pp-note">Updates when the player trains.</div>
                    </div>
                  ) : null}
                </div>
              );
            })()}

            <div className="pp-box pp-activity">
              <div className="pp-section-title">Activity</div>
              <div className="activity-legend-row" style={{ marginTop: 0 }}>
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

              {(() => {
                const days =
                  profile && profile.activityDays && typeof profile.activityDays === "object"
                    ? profile.activityDays
                    : {};

                const CELL = isMobile ? 12 : 16;
                const GAP = isMobile ? 3 : 4;

                const { columns, monthLabels } = buildHeatmap(days, 53, new Date(), CELL, GAP);
                const any = columns.some((col) => col.cells.some((c) => c.level > 0));
                const dowLabels = ["", "Mon", "", "Wed", "", "Fri", ""]; // GitHub-style labels

                if (!any) {
                  return <div className="activity-empty">No public activity yet.</div>;
                }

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
                          <div className="activity-months" >
                            {monthLabels.map((m) => (
                              <div
                                key={m.weekIndex + ":" + m.label}
                                className="activity-month"
                                style={{ left: `calc(${m.weekIndex} * (100% + 3px) / 53)` }}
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
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
              <div className="activity-note">Daily training activity</div>
            </div>
            <div className="pp-box pp-board-box">
              <div className="pp-section-title">Board appearance</div>
              <div className="pp-board-wrap" ref={boardWrapRef}>
                <Chessboard
                  width={boardWidth}
                  position="start"
                  draggable={false}
                  pieceTheme={
                    profile && profile.settings && profile.settings.pieceTheme
                      ? (PIECE_THEMES && PIECE_THEMES[profile.settings.pieceTheme]) || undefined
                      : undefined
                  }
                  {...BOARD_THEMES[(profile && profile.settings && profile.settings.boardTheme) || DEFAULT_THEME]}
                />
              </div>
            </div>



          </div>
        )}
      </div>
    </>
  );
}
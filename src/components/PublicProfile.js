import React, { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import TopNav from "./TopNav";
import Chessboard from "chessboardjsx";
import { BOARD_THEMES, PIECE_THEMES, getPublicBoardAppearance } from "../theme/boardThemes";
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

  const hasTrainingStats = Object.values(shownStats).some(value => value > 0)
    || Boolean(lbWeek.rank || lbAll.rank || lbWeek.score || lbAll.score);

  const boardAppearance = getPublicBoardAppearance(profile?.settings);

  return (
    <>
      {/* Hide hero here so the public profile layout doesn't get shoved around by the big banner */}
      <TopNav title="Chess Opening Drills" hideHero />

      <style>{`
        .pp-wrap { max-width: 1160px; box-sizing: border-box; margin: 0 auto; padding: 32px 28px 56px; color: #edf0f3; }
        .pp-card { min-width: 0; }
        .pp-page-title { font-size: 32px; font-weight: 800; letter-spacing: -.035em; margin: 0 0 14px; }
        .pp-head, .pp-box { background: #14171b; border: 1px solid #2b3036; border-radius: 10px; min-width: 0; box-sizing: border-box; }
        .pp-head { display: grid; grid-template-columns: minmax(0,.85fr) minmax(0,2fr); gap: 20px; align-items: start; padding: 16px 20px; }
        .pp-identity { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
        .pp-avatar { width: 56px; height: 56px; object-fit: cover; border-radius: 50%; flex-shrink: 0; }
        .pp-avatar-placeholder { display: grid; place-items: center; background: #303b50; color: #e9edf4; font-size: 22px; font-weight: 700; }
        .pp-identity-copy { min-width: 0; }
        .pp-name { font-size: 25px; letter-spacing: -.025em; margin: 0 0 3px; overflow-wrap: anywhere; }
        .pp-handle { font-size: 14px; color: #a9adb5; overflow-wrap: anywhere; }
        .pp-membership { font-size: 12px; color: #d0c299; margin-top: 3px; font-weight: 600; }
        .pp-badges { display: flex; gap: 4px 12px; flex-wrap: wrap; margin-top: 6px; }
        .pp-pill, .pp-note { font-size: 12px; color: #a9adb5; }
        .pp-training { min-width: 0; padding-left: 20px; border-left: 1px solid #2b3036; }
        .pp-section-title { font-size: 18px; font-weight: 700; margin: 0; }
        .pp-spotlight-grid { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 10px 0 0; padding: 0; list-style: none; font-size: 13px; color: #a9adb5; }
        .pp-spotlight-grid strong { margin-left: 4px; color: #edf0f3; font-variant-numeric: tabular-nums; }
        .pp-training-details { margin-top: 9px; font-size: 13px; }
        .pp-training-details summary { cursor: pointer; width: fit-content; padding: 3px 0; color: #b7c9e4; }
        .pp-training-details summary:focus-visible { outline: 2px solid #b7c9e4; outline-offset: 2px; }
        .pp-training-breakdown { margin-top: 6px; }
        .pp-row { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; padding: 6px 0; border-top: 1px solid #303b49; }
        .pp-row dt { color: #a9adb5; }
        .pp-row dd { margin: 0; font-weight: 650; white-space: nowrap; font-variant-numeric: tabular-nums; }
        .pp-note { margin: 6px 0 0; }
        .pp-box { margin-top: 18px; padding: 16px 24px; }
        .pp-box > .pp-section-title { margin-bottom: 14px; }
        .pp-board-wrap { width: 100%; max-width: 360px; margin-inline: auto; }
        .pp-activity-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 14px; margin-bottom: 8px; }
        .pp-activity-heading .activity-legend-row { margin: 0; }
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
        @media (max-width: 1140px) {
          .pp-head { grid-template-columns: minmax(0,1fr); gap: 14px; }
          .pp-training { padding: 14px 0 0; border-left: 0; border-top: 1px solid #2b3036; }
        }
        @media (max-width: 520px) { .pp-wrap { padding: 20px 14px 56px; } .pp-head, .pp-box { padding: 16px; } .pp-name { font-size: 21px; } }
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
                {profile.avatar?.dataUrl ? (
                  <img className="pp-avatar" src={profile.avatar.dataUrl} alt="Avatar" />
                ) : (
                  <span className="pp-avatar pp-avatar-placeholder" aria-hidden="true">
                    {(profile.displayName || profile.username || un || "?").trim().slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className="pp-identity-copy">
                  <h2 className="pp-name">{profile.displayName || "Player"}</h2>
                  <div className="pp-handle">@{profile.username || un}</div>
                  {membershipStatus && <div className="pp-membership">{membershipStatus}</div>}
                  <div className="pp-badges">
                    <span className="pp-pill">{tier.label}</span>
                    {lastActive && <span className="pp-pill">Last active {lastActive}</span>}
                  </div>
                </div>
              </div>

              <section className="pp-training" aria-labelledby="pp-training-title">
                <h2 className="pp-section-title" id="pp-training-title">Training stats</h2>
                <ul className="pp-spotlight-grid" aria-label="Public training totals">
                  <li>Weekly rank <strong>{lbWeek.rank ? `#${lbWeek.rank}` : "Unranked"}</strong></li>
                  <li>All time rank <strong>{lbAll.rank ? `#${lbAll.rank}` : "Unranked"}</strong></li>
                  <li>Current streak <strong>{shownStats.streakCurrent || 0}</strong></li>
                  <li>Lines completed in practice <strong>{shownStats.linesLearned || 0}</strong></li>
                </ul>
                {hasTrainingStats ? <details className="pp-training-details">
                  <summary>See all training stats</summary>
                  <dl className="pp-training-breakdown">
                    <div className="pp-row"><dt>Best streak</dt><dd>{shownStats.streakBest || 0}</dd></div>
                    <div className="pp-row"><dt>Openings trained</dt><dd>{shownStats.openingsTrained || 0}</dd></div>
                    <div className="pp-row"><dt>Completions</dt><dd>{shownStats.totalCompletions || 0}</dd></div>
                    <div className="pp-row"><dt>Clean runs</dt><dd>{shownStats.cleanRuns || 0}</dd></div>
                    <div className="pp-row"><dt>Weekly drill score</dt><dd>{lbWeek.score}</dd></div>
                    <div className="pp-row"><dt>All time drill score</dt><dd>{lbAll.score}</dd></div>
                  </dl>
                  <p className="pp-note">{lbLoading ? "Loading leaderboard ranks…" : "Ranks appear for players in the top 200."}</p>
                </details> : <p className="pp-note">{lbLoading ? "Loading leaderboard ranks…" : "No public stats yet."}</p>}
              </section>
            </div>

            <div className="pp-box pp-activity">
              <div className="pp-activity-heading">
                <h2 className="pp-section-title">Activity</h2>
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
                  pieceTheme={PIECE_THEMES[boardAppearance.pieceTheme] || undefined}
                  {...BOARD_THEMES[boardAppearance.boardTheme]}
                />
              </div>
            </div>



          </div>
        )}
      </div>
    </>
  );
}
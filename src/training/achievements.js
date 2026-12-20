// Display milestones from existing account statistics, independent of rating and campaign.
export const ACHIEVEMENTS = [
  { id: "consistency", title: "Consistency", icon: "streak", metric: "streakBest", target: 7, requirement: "Reach a 7-day training streak.", category: "Activity" },
  { id: "regular", title: "Regular", icon: "calendar", metric: "activeDays", target: 30, requirement: "Record activity on 30 different days.", category: "Activity" },
  { id: "repertoire", title: "Repertoire", icon: "openings", metric: "linesLearned", target: 10, requirement: "Complete 10 different opening lines in practice.", category: "Openings" },
  { id: "precision", title: "Precision", icon: "target", metric: "cleanRuns", target: 25, requirement: "Complete 25 clean opening practice runs.", category: "Openings" }
];

function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function activityDayCount(...sources) {
  const days = new Set();
  sources.forEach(source => {
    Object.entries(source || {}).forEach(([date, value]) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && count(value) > 0) days.add(date);
    });
  });
  return days.size;
}

// Match the existing memberStats practice counters, not the combined Learn + Practice profile total.
export function privateAchievementStats(progress, streak, ...activity) {
  let linesLearned = 0;
  let cleanRuns = 0;
  Object.values(progress?.lines || {}).forEach(bucket => {
    Object.values(bucket || {}).forEach(line => {
      if (count(line?.timesCompleted) > 0) linesLearned++;
      cleanRuns += count(line?.timesClean);
    });
  });
  return { linesLearned, cleanRuns, streakBest: count(streak?.best), activeDays: activityDayCount(...activity) };
}

export function achievementCollection(metrics, earnedOnly = false) {
  return ACHIEVEMENTS.map(item => {
    const progress = Math.min(item.target, count(metrics?.[item.metric]));
    return { ...item, progress, earned: progress >= item.target };
  }).filter(item => !earnedOnly || item.earned);
}

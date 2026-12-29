const mistakeTypes = ['mistake', 'blunder', 'miss'];
const historyPrefix = 'chessdrills.weaknessHistory.v1';
const sampleSize = 10;

// Rates describe detected mistakes per analyzed game, not missed opportunities.
export const weaknessCategories = [
  { key: 'hanging', title: 'Stop leaving pieces hanging', tip: 'Check whether your opponent can win a piece before you move.', label: 'hanging piece mistakes' },
  { key: 'opponent', title: 'Recognize opponent threats', tip: 'Look for your opponent’s checks, captures and threats before moving.', label: 'missed opponent threats' },
  { key: 'fork', title: 'Improve knight fork recognition', tip: 'Look for knight moves that attack two valuable pieces.', label: 'missed knight forks' },
  { key: 'mate', title: 'Spot immediate checkmates', tip: 'Check whether any move ends the game before choosing a move.', label: 'missed mates in one' },
  { key: 'mateTwo', title: 'Find mates in two', tip: 'Look for forcing moves that leave no safe reply.', label: 'missed mates in two' },
  { key: 'otherFork', title: 'Recognize forks', tip: 'Look for moves that attack two valuable pieces at once.', label: 'missed forks' },
  { key: 'skewer', title: 'Recognize skewers', tip: 'Look for valuable pieces lined up on the same file or diagonal.', label: 'missed skewers' },
  { key: 'discovered', title: 'Spot discovered checks', tip: 'Look for moves that uncover an attack on the king.', label: 'missed discovered checks' },
  { key: 'conversion', title: 'Convert winning positions', tip: 'Keep your advantage by checking threats before making exchanges.', label: 'lost winning advantages' },
];

export function summarizeWeaknesses(games) {
  return weaknessCategories.map(category => {
    const known = games.filter(game => typeof game[category.key] === 'boolean');
    const count = known.filter(game => game[category.key]).length;
    return { ...category, count, analyzed: known.length, rate: known.length ? count / known.length : null,
      // Shrink small samples toward zero; require repeated evidence before outranking established history.
      priority: count / (known.length + 10) };
  });
}

export function recommendWeakness(games) {
  const measured = summarizeWeaknesses(games).filter(item => item.count > 0);
  const recurring = measured.filter(item => item.count >= 2 && item.analyzed >= 5);
  return (recurring.length ? recurring : measured).sort((a, b) => b.priority - a.priority || b.count - a.count)[0] || null;
}

export function weaknessKeyForThreat(threat) {
  if (!threat) return null;
  if (!threat.kind) return 'hanging';
  if (threat.kind === 'defense' || threat.kind === 'opponent') return 'opponent';
  if (threat.kind === 'backRank') return 'mate';
  return weaknessCategories.some(category => category.key === threat.kind) ? threat.kind : null;
}

export function prioritizeWeaknessPuzzles(puzzles, category) {
  if (!weaknessCategories.some(item => item.key === category)) return puzzles;
  const matches = puzzle => category === 'conversion' ? Boolean(puzzle.conversionPosition) : weaknessKeyForThreat(puzzle.threat) === category;
  return [...puzzles.filter(matches), ...puzzles.filter(puzzle => !matches(puzzle))];
}

function notifyHistory() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('weakness:updated'));
}

function readHistory(storage, key) {
  try {
    const value = JSON.parse(storage.getItem(key) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch (_) { return {}; }
}

function validGame(game) {
  return game && typeof game.id === 'string' && game.id && Number.isFinite(game.playedAt) &&
    game.playedAt > 0 && game.speed && typeof game.rated === 'boolean' && typeof game.hanging === 'boolean';
}


export function getConversionPosition(move, previous) {
  if (!move.beforeFen || move.inBook || move.ply < 14 || !mistakeTypes.includes(move.classification)) return null;
  const sign = move.color === 'b' ? -1 : 1;
  const advantage = move.evaluationBefore?.lines?.[0]?.cp * sign;
  const remaining = move.evaluationAfter?.lines?.[0]?.cp * sign;
  if (!(advantage >= 300 && remaining <= 150)) return null;

  const lastMove = previous?.afterFen === move.beforeFen && previous.from && previous.to
    ? { from: previous.from, to: previous.to }
    : null;
  return { fen: move.beforeFen, color: move.color, lastMove };
}

export function saveWeaknessHistory(storage, uid, source, username, results) {
  if (!uid || !username) return;
  const played = results.filter(validGame);
  if (!played.length) return;
  const owner = `${historyPrefix}:${uid}`;
  const key = `${owner}:${source}:${username.toLowerCase()}`;
  try {
    const previous = readHistory(storage, key);
    const byId = new Map((Array.isArray(previous.games) ? previous.games : []).filter(validGame).map(game => [game.id, game]));
    played.forEach(game => {
      const old = byId.get(game.id) || {};
      const merged = { ...old, ...game };
      weaknessCategories.forEach(({ key: metric }) => {
        if (typeof game[metric] !== 'boolean' && typeof old[metric] === 'boolean') merged[metric] = old[metric];
      });
      byId.set(game.id, merged);
    });
    const ordered = [...byId.values()].sort((a, b) => b.playedAt - a.playedAt);
    const games = previous.trainedAt
      ? [...ordered.filter(game => game.playedAt >= previous.trainedAt).slice(0, 100),
        ...ordered.filter(game => game.playedAt < previous.trainedAt).slice(0, 100)]
      : ordered.slice(0, 100);
    storage.setItem(key, JSON.stringify({ source, username, games, trainedAt: previous.trainedAt }));
    storage.setItem(owner, key);
    notifyHistory();
    return true;
  } catch (_) { return false; }
}

export function markWeaknessPractice(storage, uid, source, username, now = Date.now()) {
  if (!uid || !username) return;
  const key = `${historyPrefix}:${uid}:${source}:${username.toLowerCase()}`;
  try {
    const previous = readHistory(storage, key);
    if (!previous.trainedAt) {
      storage.setItem(key, JSON.stringify({ ...previous, source, username, games: previous.games || [], trainedAt: now }));
      notifyHistory();
    }
  } catch (_) { /* Training is available when local storage is unavailable. */ }
}

// Recover existing account histories even if the last-used pointer is missing.
export function readWeaknessAccounts(storage, uid) {
  if (!uid) return [];
  const owner = `${historyPrefix}:${uid}`;
  const keys = new Set();
  const preferred = storage.getItem(owner);
  if (preferred && preferred.startsWith(`${owner}:`)) keys.add(preferred);
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && key.startsWith(`${owner}:`)) keys.add(key);
  }
  return [...keys].map(key => {
    const data = readHistory(storage, key);
    const games = (Array.isArray(data.games) ? data.games : []).filter(validGame)
      .sort((a, b) => b.playedAt - a.playedAt);
    return { ...data, key, games };
  }).filter(data => data.username && data.source && data.games.length);
}

// Compare consecutive, non-overlapping samples of known results for each category.
// These are observed game trends, not evidence that practice caused a change.
export function compareWeaknessHistory(games) {
  const ordered = [...games].sort((a, b) => b.playedAt - a.playedAt);
  return weaknessCategories.map(category => {
    const known = ordered.filter(game => typeof game[category.key] === 'boolean');
    if (known.length < sampleSize * 2) return { ...category, analyzed: known.length };
    const recent = known.slice(0, sampleSize).filter(game => game[category.key]).length;
    const earlier = known.slice(sampleSize, sampleSize * 2).filter(game => game[category.key]).length;
    return { ...category, analyzed: known.length, sampleSize, recent, earlier };
  });
}

export function readWeaknessTrend(storage, uid, accountKey, groupKey) {
  if (!uid) return null;
  try {
    const accounts = readWeaknessAccounts(storage, uid);
    const selected = accountKey === 'all' ? accounts : accounts.filter(item => item.key === accountKey);
    const chosen = selected.length ? selected : accounts.slice(0, 1);
    const account = accountKey === 'all' && chosen.length ? {
      key: 'all', username: 'All accounts', source: 'all',
      games: chosen.flatMap(item => item.games),
      trainedAt: chosen.length === 1 ? chosen[0].trainedAt : null,
    } : chosen[0];
    if (!account) return null;
    const { username, source, games, trainedAt } = account;
    const groups = new Map();
    for (const game of games) {
      const key = `${game.speed}:${game.rated}`;
      if (!groups.has(key)) groups.set(key, { key, speed: game.speed, rated: game.rated, games: [], earlier: [], recent: [] });
      const group = groups.get(key);
      group.games.push(game);
      if (trainedAt) (game.playedAt >= trainedAt ? group.recent : group.earlier).push(game);
    }
    const byCoverage = [...groups.values()].sort((a, b) => trainedAt
      ? Math.min(b.earlier.length, sampleSize) + Math.min(b.recent.length, sampleSize) - Math.min(a.earlier.length, sampleSize) - Math.min(a.recent.length, sampleSize)
      : b.games.length - a.games.length);
    const group = groupKey === 'all' ? { key: 'all', games, earlier: games.filter(game => trainedAt && game.playedAt < trainedAt), recent: games.filter(game => trainedAt && game.playedAt >= trainedAt) } : groups.get(groupKey) || byCoverage[0];
    const recentGames = [...group.games].sort((a, b) => b.playedAt - a.playedAt);
    const details = { username, source, accountKey: account.key, trainedAt, speed: group.speed, rated: group.rated,
      groupKey: group.key, groups: byCoverage.map(g => ({ key: g.key, speed: g.speed, rated: g.rated, count: g.games.length })),
      totalGames: games.length, gameCount: group.games.length, latestPlayedAt: recentGames[0]?.playedAt, hangingCount: group.games.filter(game => game.hanging).length,
      earlierCount: group.earlier.length, recentCount: group.recent.length,
      comparisons: account.key !== 'all' && group.key !== 'all' ? compareWeaknessHistory(group.games) : [],
      weaknesses: summarizeWeaknesses(group.games), recommendation: recommendWeakness(recentGames.slice(0, sampleSize * 2)) };
    if (group.key === 'all' || group.earlier.length < sampleSize || group.recent.length < sampleSize) return details;
    const recent = group.recent.slice(0, sampleSize).filter(game => game.hanging).length;
    const earlier = group.earlier.slice(0, sampleSize).filter(game => game.hanging).length;
    return { ...details, sampleSize, recent, earlier };
  } catch (_) { return null; }
}

// Merge cloud history into the existing cache without emitting a new upload event.
export function mergeCloudWeaknessHistory(storage, uid, account, preferLocal = true) {
  const key = `${historyPrefix}:${uid}:${account.source}:${account.username.toLowerCase()}`;
  const previous = readHistory(storage, key);
  const trainedAt = Math.min(previous.trainedAt || Infinity, account.trainedAt || Infinity);
  const byId = new Map();
  const local = (previous.games || []).filter(validGame);
  (preferLocal ? [...account.games, ...local] : [...local, ...account.games]).forEach(game => {
    if (validGame(game)) byId.set(game.id, { ...byId.get(game.id), ...game });
  });
  const ordered = [...byId.values()].sort((a,b) => b.playedAt - a.playedAt || a.id.localeCompare(b.id));
  const games = Number.isFinite(trainedAt) ? [...ordered.filter(g => g.playedAt >= trainedAt).slice(0,100), ...ordered.filter(g => g.playedAt < trainedAt).slice(0,100)] : ordered.slice(0,100);
  const next = JSON.stringify({ source: account.source, username: account.username, games, trainedAt: Number.isFinite(trainedAt) ? trainedAt : null });
  if (storage.getItem(key) === next) return false;
  storage.setItem(key, next);
  return true;
}

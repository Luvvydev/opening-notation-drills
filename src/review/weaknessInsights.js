const mistakeTypes = ['mistake', 'blunder', 'miss'];
const historyPrefix = 'chessdrills.weaknessHistory.v1';
const sampleSize = 10;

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
  const played = results.filter(game => Number.isFinite(game.playedAt) && game.playedAt > 0 && game.speed && typeof game.rated === 'boolean');
  if (!played.length) return;
  const owner = `${historyPrefix}:${uid}`;
  const key = `${owner}:${source}:${username.toLowerCase()}`;
  try {
    const previous = JSON.parse(storage.getItem(key) || '{}');
    const byId = new Map((previous.games || []).map(game => [game.id, game]));
    played.forEach(game => byId.set(game.id, game));
    const ordered = [...byId.values()].sort((a, b) => b.playedAt - a.playedAt);
    const games = previous.trainedAt
      ? [...ordered.filter(game => game.playedAt >= previous.trainedAt).slice(0, 100),
        ...ordered.filter(game => game.playedAt < previous.trainedAt).slice(0, 100)]
      : ordered.slice(0, 100);
    storage.setItem(key, JSON.stringify({ source, username, games, trainedAt: previous.trainedAt }));
    storage.setItem(owner, key);
  } catch (_) { /* Training is available when local storage is unavailable. */ }
}

export function markWeaknessPractice(storage, uid, source, username, now = Date.now()) {
  if (!uid || !username) return;
  const key = `${historyPrefix}:${uid}:${source}:${username.toLowerCase()}`;
  try {
    const previous = JSON.parse(storage.getItem(key) || '{}');
    if (!previous.trainedAt) storage.setItem(key, JSON.stringify({ ...previous, trainedAt: now }));
  } catch (_) { /* Training is available when local storage is unavailable. */ }
}

export function readWeaknessTrend(storage, uid) {
  if (!uid) return null;
  try {
    const owner = `${historyPrefix}:${uid}`;
    const key = storage.getItem(owner);
    if (!key?.startsWith(`${owner}:`)) return null;
    const { username, source, games, trainedAt } = JSON.parse(storage.getItem(key));
    if (!trainedAt) return { username, source };
    const groups = new Map();
    for (const game of games) {
      const key = `${game.speed}:${game.rated}`;
      if (!groups.has(key)) groups.set(key, { earlier: [], recent: [] });
      const group = groups.get(key);
      (game.playedAt >= trainedAt ? group.recent : group.earlier).push(game);
    }
    const byCoverage = [...groups.values()].sort((a, b) =>
      Math.min(b.earlier.length, sampleSize) + Math.min(b.recent.length, sampleSize) -
      Math.min(a.earlier.length, sampleSize) - Math.min(a.recent.length, sampleSize));
    const group = byCoverage[0];
    const comparable = group?.recent[0] || group?.earlier[0];
    const details = { username, source, speed: comparable?.speed, rated: comparable?.rated, trainedAt };
    if (!group || group.earlier.length < sampleSize || group.recent.length < sampleSize) {
      return { ...details, earlierCount: group?.earlier.length || 0, recentCount: group?.recent.length || 0 };
    }
    const recent = group.recent.slice(0, sampleSize).filter(game => game.hanging).length;
    const earlier = group.earlier.slice(0, sampleSize).filter(game => game.hanging).length;
    return { ...details, sampleSize, recent, earlier };
  } catch (_) {
    return null;
  }
}

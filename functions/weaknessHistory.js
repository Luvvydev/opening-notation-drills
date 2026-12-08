const crypto = require('crypto');
const metrics = ['hanging','opponent','fork','mate','mateTwo','otherFork','skewer','discovered','conversion'];
function normalizeAccount(input) {
  if (!input || !['chesscom','lichess'].includes(input.source) || typeof input.username !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(input.username) || !Array.isArray(input.games) || input.games.length > 200) throw new Error('invalid_history');
  const games = input.games.map(game => {
    if (!game || typeof game.id !== 'string' || !game.id || game.id.length > 300 || !Number.isFinite(game.playedAt) || game.playedAt <= 0 || typeof game.speed !== 'string' || !game.speed || game.speed.length > 40 || typeof game.rated !== 'boolean' || typeof game.hanging !== 'boolean') throw new Error('invalid_game');
    const clean = { id: game.id, playedAt: game.playedAt, speed: game.speed, rated: game.rated };
    metrics.forEach(key => { if (typeof game[key] === 'boolean') clean[key] = game[key]; });
    return clean;
  });
  return { source: input.source, username: input.username.toLowerCase(), games, trainedAt: Number.isFinite(input.trainedAt) && input.trainedAt > 0 ? input.trainedAt : null };
}
function mergeHistory(previous, incoming) {
  const trainedAt = Math.min(previous.trainedAt || Infinity, incoming.trainedAt || Infinity);
  const byId = new Map();
  [...(previous.games || []), ...incoming.games].forEach(game => byId.set(game.id, { ...byId.get(game.id), ...game }));
  const ordered = [...byId.values()].sort((a,b) => b.playedAt - a.playedAt || a.id.localeCompare(b.id));
  return { source: incoming.source, username: incoming.username, trainedAt: Number.isFinite(trainedAt) ? trainedAt : null,
    games: Number.isFinite(trainedAt) ? [...ordered.filter(g => g.playedAt >= trainedAt).slice(0,100), ...ordered.filter(g => g.playedAt < trainedAt).slice(0,100)] : ordered.slice(0,100) };
}
function createWeaknessHandler({db,HttpsError}) {
  return async (data, context) => {
    if (!context.auth?.uid) throw new HttpsError('unauthenticated','sign_in_required');
    const collection = db.collection('users').doc(context.auth.uid).collection('weaknessHistory');
    if (data?.action === 'load') return { accounts: (await collection.limit(100).get()).docs.map(doc => doc.data()) };
    if (data?.action !== 'merge') throw new HttpsError('invalid-argument','invalid_action');
    let incoming;
    try { incoming = normalizeAccount(data.account); } catch (_) { throw new HttpsError('invalid-argument','invalid_history'); }
    const id = crypto.createHash('sha256').update(incoming.source + ':' + incoming.username).digest('hex');
    return db.runTransaction(async tx => {
      const ref = collection.doc(id);
      const stateRef = db.collection('users').doc(context.auth.uid).collection('trainingState').doc('weaknessCounts');
      const [snap,state] = await Promise.all([tx.get(ref),tx.get(stateRef)]);
      const count = state.data()?.count || 0;
      if (!snap.exists && count >= 100) throw new HttpsError('resource-exhausted','weakness_account_limit');
      const account = mergeHistory(snap.data() || {}, incoming);
      if (!snap.exists) tx.set(stateRef,{count:count+1});
      if (!snap.exists || JSON.stringify(snap.data()) !== JSON.stringify(account)) tx.set(ref,account);
      return {account};
    });
  };
}
module.exports = { normalizeAccount, mergeHistory, createWeaknessHandler };

// These are private, user-designated training identities, not verified ownership claims.
const platforms = ['chesscom', 'lichess'];

export function normalizeTrainingAccounts(accounts) {
  return Object.fromEntries(platforms.map(source => [
    source, typeof accounts?.[source] === 'string' ? accounts[source].trim() : ''
  ]));
}

export function isTrainingAccount(accounts, source, username) {
  if (!platforms.includes(source) || typeof username !== 'string') return false;
  const own = normalizeTrainingAccounts(accounts)[source];
  return Boolean(own && own.toLowerCase() === username.trim().toLowerCase());
}

export function hasTrainingAccounts(accounts) {
  return Object.values(normalizeTrainingAccounts(accounts)).some(Boolean);
}

// Remote reviews remember the searched side, independently of future lookups.
// PGNs without a recognized platform and matching player require an explicit save.
export function isPersonalTrainingReview(accounts, game) {
  if (!game) return false;
  if (game.trainingAccount) {
    const { source, username, side } = game.trainingAccount;
    return side === game.orientation && isTrainingAccount(accounts, source, username);
  }
  const site = String(game.headers?.Site || '').trim();
  let platform = '';
  if (/^(?:https?:\/\/)?(?:www\.)?chess\.com(?:\/|$)/i.test(site)) platform = 'chesscom';
  if (/^(?:https?:\/\/)?(?:www\.)?lichess\.org(?:\/|$)/i.test(site)) platform = 'lichess';
  const player = game.orientation === 'black' ? game.headers?.Black : game.headers?.White;
  return isTrainingAccount(accounts, platform, player);
}

export function trainingReviewUrl(source, username, category) {
  const params = new URLSearchParams();
  params.set('focus', 'weakness');
  if (category) params.set('category', category);
  if (source && username) {
    params.set('platform', source);
    params.set('username', username);
  }
  return '/my-games?' + params.toString();
}

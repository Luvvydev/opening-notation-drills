// Shared by the React app and the GitHub Pages postbuild script.
const site = 'https://chessdrills.net';
const home = {
  title: 'Free Chess Game Review & Opening Trainer | ChessDrills',
  description: 'Free unlimited Chess.com and Lichess game review, interactive opening lessons, Fair Play scanning, Board Vision and personalized Premium Daily Training.',
  heading: 'Review your games. Practice your openings.',
  canonical: '/home/'
};
const routes = {
  '/': home,
  '/home': home,
  '/my-games': { title: 'Free Chess Game Review | Unlimited Analysis | ChessDrills', description: 'Free unlimited Chess.com, Lichess or PGN game review. Find mistakes, tricky moves and Fair Play signals, then practice your own puzzles. No account needed.', heading: 'Free chess game review', canonical: '/my-games/' },
  '/review': { alias: '/my-games' },
  '/openings': { title: 'Free Chess Opening Trainer | Practice & Learn | ChessDrills', description: 'Learn every ChessDrills opening course free on an interactive board with move explanations. Try five free Practice and Drill lines in London and Sicilian.', heading: 'Chess opening trainer', canonical: '/openings/' },
  '/openings/library': { title: 'Chess Opening Library | ChessDrills', description: 'Browse free interactive opening lessons for White and Black, including the London System, Sicilian Defense and Italian Game.', heading: 'Chess opening library', canonical: '/openings/library/' },
  '/demo': { title: 'London Opening Demo | ChessDrills', description: 'Try an interactive London System opening lesson without an account.', heading: 'Try an opening lesson', canonical: '/demo/' },
  '/practice': { title: 'Chess Notation Practice | ChessDrills', description: 'Practice chess notation and board coordinates to become more comfortable reading moves.', heading: 'Chess notation practice', canonical: '/practice/' },
  '/training': { title: 'Daily Chess Training & Board Vision | ChessDrills', description: 'Practice Board Vision free and track daily objectives with a free account. Premium includes pattern recognition and personalized review of your chess mistakes.', heading: 'Daily chess training', canonical: '/training/' },
  '/about': { title: 'ChessDrills Premium and Free Features | ChessDrills', description: 'Compare free game review and opening lessons with Premium pattern recognition, saved mistakes and full opening training.', heading: 'ChessDrills membership', canonical: '/about/' },
  '/leaderboards': { title: 'ChessDrills Leaderboards', description: 'Explore ChessDrills opening practice leaderboards.', heading: 'Leaderboards', canonical: '/leaderboards/' },
  '/install': { title: 'Install ChessDrills | ChessDrills', description: 'Add ChessDrills to your home screen for faster access on mobile and desktop.', heading: 'Install ChessDrills', canonical: '/install/' },
  '/signup': { title: 'Create a ChessDrills Account', description: 'Create an account to save training progress and access membership options.', heading: 'Create an account', noindex: true },
  '/login': { title: 'Log in | ChessDrills', description: 'Log in to your ChessDrills account.', heading: 'Log in', noindex: true },
  '/profile': { title: 'Your ChessDrills Profile', description: 'View your personal training activity and account settings.', heading: 'Your profile', noindex: true },
  '/u': { title: 'ChessDrills Player Profile', description: 'See a player’s chess training activity and board appearance on ChessDrills.', heading: 'ChessDrills player profile' },
  '/discord': { title: 'Connect Discord | ChessDrills', description: 'Connect Discord to ChessDrills.', heading: 'Connect Discord', noindex: true },
  '/payment/success': { title: 'Payment status | ChessDrills', description: 'View your membership payment status.', heading: 'Payment status', noindex: true },
  '/payment/cancel': { alias: '/payment/success' }
};

function getRouteSeo(pathname) {
  const path = String(pathname || '/').replace(/\/+$/, '') || '/';
  const route = routes[path] || (/^\/(?:u|profile\/u)\//.test(path) ? routes['/u'] : {
    title: 'ChessDrills', description: 'Chess training and game review.', heading: 'ChessDrills', noindex: true
  });
  return route.alias ? routes[route.alias] : route;
}

module.exports = { site, routes, getRouteSeo };

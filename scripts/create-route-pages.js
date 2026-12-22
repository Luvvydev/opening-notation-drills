const fs = require('fs');
const path = require('path');
const { site, routes, getRouteSeo } = require('../src/seoRoutes');

const buildDirectory = path.resolve(__dirname, '..', 'build');
const indexPath = path.join(buildDirectory, 'index.html');
const indexHtml = fs.readFileSync(indexPath, 'utf8');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function setMeta(html, attribute, name, value) {
  const tag = '<meta ' + attribute + '="' + name + '" content="' + escapeHtml(value) + '">';
  const pattern = new RegExp('<meta\\b(?=[^>]*\\b' + attribute + '=["\']?' + name + '["\']?(?:\\s|/?>))[^>]*>', 'i');
  return pattern.test(html) ? html.replace(pattern, () => tag) : html.replace('</head>', tag + '</head>');
}

const links = '<nav aria-label="Training and guides"><a href="/my-games/">Game Review</a> · <a href="/openings/">Opening trainer</a> · <a href="/openings/library/">Opening library</a> · <a href="/training/">Daily Training</a> · <a href="/guides/">Chess improvement guides</a> · <a href="/about/">Membership</a></nav>';
const guideLinks = '<ul><li><a href="/free-chess-game-review/">Free chess game review</a></li><li><a href="/chess-fair-play-scanner/">Chess Fair Play scanner</a></li><li><a href="/chess-board-vision-training/">Free board vision training</a></li><li><a href="/practice-chess-mistakes/">Practice mistakes from your own games</a></li><li><a href="/identify-chess-weaknesses/">Identify chess weaknesses</a></li><li><a href="/improve-chess-under-1000/">Improve below 1000 Elo</a></li><li><a href="/chess-pattern-recognition/">Pattern recognition</a></li><li><a href="/how-to-remember-chess-openings/">Remember openings</a></li><li><a href="/chess-opening-drills/">Chess opening drills</a></li><li><a href="/best-chess-opening-trainer-for-beginners/">Opening trainer for beginners</a></li></ul>';
const openingLinks = '<p>Learn <a href="/openings/?opening=london">London System</a>, <a href="/openings/?opening=sicilian">Sicilian Defense</a>, <a href="/openings/?opening=ruy">Ruy Lopez</a>, <a href="/openings/?opening=carokann">Caro-Kann Defense</a> and more in the <a href="/openings/library/">opening library</a>.</p>';

const homeDetails = '<section><h2>Free chess tools and personalized training</h2><p>Review unlimited Chess.com and Lichess games without an account, identify tricky moves and practice puzzles from each game. Learn openings on an interactive board and train board vision for free. The <a href="/chess-fair-play-scanner/">Fair Play scanner</a> in Game Review highlights patterns for further review, not proof of cheating.</p><p>Create a free account to save opening Learn progress. Premium includes full opening Practice and Drill, saved reviews, pattern recognition and <a href="/training/">personalized Daily Training</a>.</p></section>';

const routeDetails = {
  '/': homeDetails,
  '/home': homeDetails,
  '/training': '<section><h2>Daily chess exercises</h2><p>Practice hanging pieces, undefended pieces and threats with <a href="/training/?mode=vision">free Board Vision</a>. Premium includes pattern recognition and personalized exercises drawn from your recurring mistakes, scheduled for review.</p><p><a href="/chess-board-vision-training/">Learn how to train board vision</a> · <a href="/about/">See Premium and trial access</a></p></section>',
  '/openings': '<section><h2>Practice chess openings online</h2><p>Choose an opening, play the moves on the board and learn why each move is played. Learn mode is free for every course. Try five repeatable lines in Practice and Drill for the <a href="/openings/?opening=london">London System</a> and <a href="/openings/?opening=sicilian">Sicilian Defense</a>. A free account saves your Learn progress.</p><p><a href="/openings/library/">Choose your opening</a> · <a href="/chess-opening-drills/">How to practice opening lines</a></p></section>',
  '/openings/library': '<section><h2>Choose an opening to learn</h2><p>Browse courses for White and Black. Play through the moves with explanations, or add your own lines. Start with the <a href="/london-system-training/">London System guide</a> or the <a href="/sicilian-defense-training/">Sicilian Defense guide</a> if you are new to opening study.</p></section>',
  '/my-games': '<section><h2>Review a game without a subscription</h2><p>Enter your Chess.com or Lichess username or paste a PGN. Analyze every move, see mistakes and tricky moves, then solve puzzles from the game you just played. Individual reviews and their mistake puzzles are free, without an account. The Fair Play scanner can flag unusual patterns in game history for further review; it cannot establish whether a player cheated.</p><p><a href="/free-chess-game-review/">How free game review works</a> · <a href="/practice-chess-mistakes/">Practice mistakes from your games</a> · <a href="/chess-fair-play-scanner/">How Fair Play scanning works</a></p></section>'
};

function renderRoute(route) {
  const info = getRouteSeo(route);
  let html = indexHtml.replace(/<title>[^<]*<\/title>/, () => '<title>' + escapeHtml(info.title) + '</title>');
  for (const name of ['description', 'twitter:description']) html = setMeta(html, 'name', name, info.description);
  html = setMeta(html, 'property', 'og:description', info.description);
  html = setMeta(html, 'property', 'og:title', info.title);
  html = setMeta(html, 'name', 'twitter:title', info.title);
  html = html.replace(/<link\b[^>]*rel=["']?canonical["']?[^>]*>/gi, '')
    .replace(/<meta\b[^>]*property=["']?og:url["']?[^>]*>/gi, '')
    .replace(/<meta\b[^>]*name=["']?robots["']?[^>]*>/gi, '');
  // The openings page serves many query-selected courses. A single static
  // canonical would contradict the individual course canonical set by React.
  if (info.canonical && route !== '/openings') {
    const url = site + info.canonical;
    html = html.replace('</head>', '<link rel="canonical" href="' + url + '"></head>');
    html = setMeta(html, 'property', 'og:url', url);
  }
  if (info.noindex) html = setMeta(html, 'name', 'robots', 'noindex, follow');
  // Only the home entry describes the whole application.
  if (route !== '/' && route !== '/home') html = html.replace(/<script\b[^>]*type=["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script>/gi, '');
  const content = '<main style="max-width:760px;margin:24px auto;padding:16px;font:16px/1.6 system-ui,sans-serif">' +
    '<h1>' + escapeHtml(info.heading) + '</h1><p>' + escapeHtml(info.description) + '</p>' +
    links + (info.noindex ? '' : (routeDetails[route] || '') + guideLinks + (['/', '/home', '/openings', '/openings/library', '/demo'].includes(route) ? openingLinks : '')) +
    '<noscript><p>Enable JavaScript for interactive training. The learning guides work without JavaScript.</p></noscript>' +
    '<p role="status">Loading ChessDrills…</p></main>';
  // Only the loading placeholder is replaced. Existing startup recovery stays intact.
  html = html.replace(/<noscript>[\s\S]*?<\/noscript>/i, '');
  html = html.replace(/<div id=["']?root["']?>[\s\S]*?<\/div>/i, () => '<div id="root">' + content + '</div>');
  return html;
}

for (const route of Object.keys(routes)) {
  const routeDirectory = path.join(buildDirectory, route.replace(/^\//, ''));
  fs.mkdirSync(routeDirectory, { recursive: true });
  fs.writeFileSync(path.join(routeDirectory, 'index.html'), renderRoute(route));
}

console.log('Created route-specific entry pages for ' + Object.keys(routes).length + ' app routes.');

// Reuse the project's existing public GA4 measurement configuration on static
// guides, if present. No Analytics property or backend is created here.
// CRA reads these files in this precedence order for a production build.
function getMeasurementId() {
  if (process.env.REACT_APP_FIREBASE_MEASUREMENT_ID) return process.env.REACT_APP_FIREBASE_MEASUREMENT_ID;
  const dotenv = require('dotenv');
  for (const filename of ['.env.production.local', '.env.local', '.env.production', '.env']) {
    const fullPath = path.resolve(__dirname, '..', filename);
    if (!fs.existsSync(fullPath)) continue;
    const value = dotenv.parse(fs.readFileSync(fullPath)).REACT_APP_FIREBASE_MEASUREMENT_ID;
    if (value) return value;
  }
  return '';
}

const measurementId = getMeasurementId();
if (/^G-[A-Z0-9]+$/i.test(measurementId)) {
  for (const entry of fs.readdirSync(buildDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const page = path.join(buildDirectory, entry.name, 'index.html');
    if (!fs.existsSync(page)) continue;
    const html = fs.readFileSync(page, 'utf8');
    if (!html.includes('href="/seo-guides.css"')) continue;
    const meta = '<meta name="chessdrills-measurement-id" content="' + measurementId + '">';
    fs.writeFileSync(page, html.replace('</head>', meta + '</head>'));
  }
}

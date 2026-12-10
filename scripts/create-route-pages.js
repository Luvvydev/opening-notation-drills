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

const links = '<nav aria-label="Training and guides"><a href="/my-games/">Game Review</a> · <a href="/openings/library/">Opening library</a> · <a href="/training/">Daily Training</a> · <a href="/guides/">Chess improvement guides</a> · <a href="/about/">Membership</a></nav>';
const guideLinks = '<ul><li><a href="/free-chess-game-review/">Free chess game review</a></li><li><a href="/practice-chess-mistakes/">Practice mistakes from your own games</a></li><li><a href="/identify-chess-weaknesses/">Identify chess weaknesses</a></li><li><a href="/improve-chess-under-1000/">Improve below 1000 Elo</a></li><li><a href="/chess-pattern-recognition/">Pattern recognition</a></li><li><a href="/how-to-remember-chess-openings/">Remember openings</a></li></ul>';
const openingLinks = '<p>Learn <a href="/openings?opening=london">London System</a>, <a href="/openings?opening=sicilian">Sicilian Defense</a>, <a href="/openings?opening=ruy">Ruy Lopez</a>, <a href="/openings?opening=carokann">Caro-Kann Defense</a> and more in the <a href="/openings/library/">opening library</a>.</p>';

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
    links + (info.noindex ? '' : guideLinks + (['/', '/home', '/openings', '/openings/library', '/demo'].includes(route) ? openingLinks : '')) +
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

const fs = require('fs');
const path = require('path');

// Use the compiled HTML so each entry page loads the current hashed assets.
const buildDirectory = path.resolve(__dirname, '..', 'build');
const indexHtml = fs.readFileSync(path.join(buildDirectory, 'index.html'), 'utf8');

// GitHub Pages serves these directories directly instead of its 404 fallback.
const routes = [
  'home', 'signup', 'my-games', 'review', 'login', 'profile', 'u',
  'openings', 'openings/library', 'practice', 'demo',
  'training', 'about', 'leaderboards', 'install', 'discord',
  'payment/success', 'payment/cancel'
];

const profileTitle = 'ChessDrills Player Profile';
const profileDescription = 'See this player’s chess training activity and board appearance on ChessDrills.';
const profileHtml = indexHtml
  .replace(/<title>[^<]*<\/title>/, `<title>${profileTitle}</title>`)
  .replace(/(<meta (?:property|name)="(?:og:title|twitter:title)" content=")[^"]*"/g, `$1${profileTitle}"`)
  .replace(/(<meta (?:property|name)="(?:description|og:description|twitter:description)" content=")[^"]*"/g, `$1${profileDescription}"`)
  .replace(/<link rel="canonical"[^>]*>/, '')
  .replace(/<meta property="og:url"[^>]*>/, '');

for (const route of routes) {
  const routeDirectory = path.join(buildDirectory, route);
  fs.mkdirSync(routeDirectory, { recursive: true });
  fs.writeFileSync(path.join(routeDirectory, 'index.html'), route === 'u' ? profileHtml : indexHtml);
}

console.log(`Created direct entry pages for ${routes.length} app routes.`);

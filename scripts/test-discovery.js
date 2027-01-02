const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Chess } = require('chess.js');
const { routes, getRouteSeo, site } = require('../src/seoRoutes');
const project = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(project, 'public/discovery-attribution.js'), 'utf8');

function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
}
function visit(url, referrer, localStorage = storage(), sessionStorage = storage()) {
  vm.runInNewContext(source, {
    URL, URLSearchParams, Date, localStorage, sessionStorage,
    window: { location: new URL(url) },
    document: { referrer, querySelector: () => null }
  });
  return {
    first: JSON.parse(localStorage.getItem('chessdrills.discovery.v1')),
    entry: JSON.parse(sessionStorage.getItem('chessdrills.discovery.entry.v1')),
    localStorage, sessionStorage
  };
}
const ai = visit(site + '/guides/?utm_source=chatgpt.com', '');
assert.equal(ai.first.channel, 'ai');
assert.equal(ai.first.source, 'chatgpt');
assert.equal(ai.first.landing, '/guides');
const internal = visit(site + '/my-games/', site + '/guides/', ai.localStorage, ai.sessionStorage);
assert.equal(internal.first.landing, '/guides');
assert.equal(internal.entry.landing, '/guides');
assert.equal(visit(site + '/home/', 'https://www.google.co.uk/search?q=chess').first.channel, 'organic_search');
assert.equal(visit(site + '/home/', 'https://www.bing.com/search').first.source, 'bing');
assert.equal(visit(site + '/home/', 'https://gemini.google.com/app').first.source, 'gemini');
assert.equal(visit(site + '/home/', 'https://www.perplexity.ai/').first.source, 'perplexity');
assert.equal(visit(site + '/home/?gclid=private', 'https://google.com').first.channel, 'paid');
assert.equal(visit(site + '/home/?utm_source=chatgpt&utm_medium=cpc', '').first.channel, 'paid');
assert.equal(visit(site + '/u/?name=private', '').first.landing, 'other');
assert.equal(visit(site + '/home/', 'https://google.evil.com/').first.channel, 'referral');
assert.equal(visit(site + '/home/', '').first.channel, 'direct_or_unknown');
assert.equal(visit(site + '/guides/?utm_source=google&utm_medium=organic', '').first.channel, 'organic_search');
for (const [source, channel, referrer] of [
  ['youtube', 'organic_video', 'https://m.youtube.com/watch?v=private'],
  ['tiktok', 'organic_video', 'https://www.tiktok.com/@private/video/1'],
  ['reddit', 'organic_social', 'https://www.reddit.com/r/chess/']
]) {
  const fromTag = visit(site + '/?utm_source=' + source + '&utm_medium=organic&utm_campaign=channel', '');
  assert.equal(fromTag.first.channel, channel);
  assert.equal(fromTag.first.source, source);
  assert.equal(visit(site + '/openings/', referrer).first.source, source);
  assert.equal(visit(site + '/?utm_source=' + source + '&utm_medium=paid_social', '').first.channel, 'paid');
  const follow = visit(site + '/signup/?source=guide', site + '/openings/', fromTag.localStorage, fromTag.sessionStorage);
  assert.equal(follow.entry.source, source);
}
assert.equal(visit(site + '/?utm_source=youtube.com.evil.example&utm_medium=organic', '').first.channel, 'direct_or_unknown');
assert.equal(visit(site + '/?utm_source=youtube&utm_medium=email', '').first.channel, 'campaign');
assert.equal(visit(site + '/?utm_source=reddit&utm_medium=organic&gclid=private', '').first.channel, 'paid');
const organic = visit(site + '/chess-opening-drills/', 'https://google.com/search?q=chess+opening+drills');
const signup = visit(site + '/signup/?source=guide&from=%2Fopenings%2Flibrary%2F', site + '/chess-opening-drills/', organic.localStorage, organic.sessionStorage);
assert.equal(signup.first.channel, 'organic_search');
assert.equal(signup.first.landing, '/chess-opening-drills');
assert.equal(signup.entry.channel, 'organic_search');
assert.equal(signup.entry.landing, '/chess-opening-drills');
const guideWindow = { location: new URL(site + '/guides/?utm_source=chatgpt.com&private=secret') };
const appended = [];
const guideListeners = {};
vm.runInNewContext(source, {
  URL, URLSearchParams, Date, localStorage: storage(), sessionStorage: storage(),
  window: guideWindow,
  document: {
    referrer: 'https://chatgpt.com/c/private-conversation',
    querySelector: () => ({ content: 'G-TEST123' }),
    createElement: () => ({}),
    addEventListener: (event, listener) => { guideListeners[event] = listener; },
    head: { appendChild: tag => appended.push(tag) }
  }
});
assert.equal(appended.length, 1);
assert.equal(appended[0].src, 'https://www.googletagmanager.com/gtag/js?id=G-TEST123');
const viewEvent = guideWindow.dataLayer.find(args => args[0] === 'event' && args[1] === 'guide_view');
assert(viewEvent);
assert.equal(viewEvent[2].guide_path, '/guides');
assert.equal(viewEvent[2].discovery_source, 'chatgpt');
const click = href => guideListeners.click({ target: { closest: () => ({ href }) } });
click(site + '/signup/?source=guide&private=secret');
click('https://other.example/signup/');
click(site + '/guides/');
const ctaEvents = guideWindow.dataLayer.filter(args => args[0] === 'event' && args[1] === 'guide_cta_click');
assert.equal(ctaEvents.length, 1);
assert.equal(ctaEvents[0][2].cta_target, '/signup');
assert.equal(ctaEvents[0][2].guide_path, '/guides');
assert.equal(ctaEvents[0][2].entry_source, 'chatgpt');
assert(!JSON.stringify(guideWindow.dataLayer).includes('secret'));
assert(!JSON.stringify(guideWindow.dataLayer).includes('private-conversation'));
const videoGuideWindow = { location: new URL(site + '/guides/?utm_source=youtube&utm_medium=organic&utm_campaign=channel&private=secret') };
vm.runInNewContext(source, {
  URL, URLSearchParams, Date, localStorage: storage(), sessionStorage: storage(),
  window: videoGuideWindow,
  document: {
    referrer: '', querySelector: () => ({ content: 'G-TEST123' }),
    createElement: () => ({}), addEventListener: () => {},
    head: { appendChild: () => {} }
  }
});
const videoConfig = videoGuideWindow.dataLayer.find(args => args[0] === 'config')[2];
assert.equal(videoConfig.campaign_source, 'youtube');
assert.equal(videoConfig.campaign_medium, 'video');
assert.equal(videoConfig.page_location, site + '/guides/');
assert(!JSON.stringify(videoGuideWindow.dataLayer).includes('secret'));
assert(!JSON.stringify(videoGuideWindow.dataLayer).includes('utm_campaign'));
assert.equal(getRouteSeo('/review/').canonical, '/my-games/');
assert.equal(getRouteSeo('/home/').canonical, '/home/');
assert.equal(getRouteSeo('/signup').noindex, true);
assert.equal(getRouteSeo('/my-games').noindex, undefined);
assert.equal(getRouteSeo('/u').noindex, undefined);

const examples = {
  london: { moves: ['d4', 'd5', 'Nf3', 'Nf6', 'Bf4', 'e6'], answer: 'e3' },
  sicilian: { moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4'], answer: 'Nxd4' },
  italian: { moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'], answer: 'd3' },
  fork: { moves: ['e4', 'e5', 'Nc3', 'Nc6', 'Nd5', 'Nf6'], answer: 'Nxc7+' },
  mate: { moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6'], answer: 'Qxf7#' },
  hanging: { fen: '6k1/5ppp/8/3q4/8/8/5PBP/5RK1 w - - 0 1', answer: 'Bxd5' }
};
for (const [name, example] of Object.entries(examples)) {
  const game = new Chess(example.fen);
  for (const move of example.moves || []) assert(game.move(move), name + ': ' + move);
  const svg = fs.readFileSync(path.join(project, 'public/guide-assets', name + '.svg'), 'utf8');
  assert(svg.includes('<desc>' + game.fen() + '</desc>'), name + ' FEN');
  assert.equal(game.move(example.answer).san, example.answer);
  if (name === 'mate') assert(game.in_checkmate());
}
console.log('PASS attribution, route lookup and six board examples');

// The postbuild renderer HTML-escapes metadata and visible headings.
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
const build = path.join(project, 'build');
if (fs.existsSync(path.join(build, 'index.html'))) {
  for (const route of Object.keys(routes)) {
    const info = getRouteSeo(route);
    const html = fs.readFileSync(path.join(build, route.replace(/^\//, ''), 'index.html'), 'utf8');
    assert(html.includes('<title>' + escapeHtml(info.title) + '</title>'), route + ' title');
    assert(html.includes('<h1>' + escapeHtml(info.heading) + '</h1>'), route + ' heading');
    assert(html.includes('href="/guides/"'), route + ' guide link');
    assert.equal((html.match(/name="description"/g) || []).length, 1);
    assert.equal(html.includes('content="noindex, follow"'), !!info.noindex);
    if (info.canonical && route !== '/openings') assert(html.includes('href="' + site + info.canonical + '"'), route + ' canonical');
    if (route === '/openings') {
      assert(!html.includes('rel="canonical"'), 'opening query canonicals must remain client-selected');
      assert(html.includes('Practice chess openings online'));
      assert(html.includes('href="/openings/?opening=london"'));
      assert(html.includes('href="/chess-opening-drills/"'));
    }
    if (route === '/my-games') assert(html.includes('Review a game without a subscription'));
  }
  console.log('PASS ' + Object.keys(routes).length + ' built route metadata checks');
}

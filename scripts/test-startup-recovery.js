const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const startup = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(match => match[1])
  .find(script => script.includes('window.chessdrillsRecoverStartup ='));
assert(startup, 'startup recovery script must exist');
const retryKey = 'chessdrills.startupRetry';
const drill = 'https://chessdrills.net/training?mode=vision&start=1';

function boot({ url = drill, state = { key: 'drill', state: { from: '/training' } },
  store = new Map(), now = 100000, mounted = false, storageDenied = false,
  historyDenied = false, registrations } = {}) {
  const events = {};
  const timers = new Map();
  const panels = [];
  const location = new URL(url);
  let reloads = 0;
  let nextTimer = 0;
  let historyState = state;
  let replacedUrl;
  let workerCalls = 0;
  location.reload = () => { reloads++; };
  const root = {
    querySelector(selector) {
      if (selector === '.board-container') return mounted ? {} : null;
      if (selector === '[data-startup-retry]') return panels[0] || null;
      return null;
    },
    appendChild(panel) { panels.push(panel); },
  };
  const document = {
    getElementById(id) { assert.strictEqual(id, 'root'); return root; },
    createElement(tagName) {
      return { tagName, style: {}, children: [], setAttribute() {},
        appendChild(child) { this.children.push(child); } };
    },
  };
  const window = {
    location,
    history: {
      get state() { return historyState; },
      replaceState(next, _, href) {
        if (historyDenied) throw new Error('History disabled');
        historyState = next;
        replacedUrl = href;
      },
    },
    sessionStorage: {
      getItem(key) {
        if (storageDenied) throw new Error('Storage disabled');
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        if (storageDenied) throw new Error('Storage disabled');
        store.set(key, value);
      },
    },
    addEventListener(name, listener) { events[name] = listener; },
    setTimeout(fn, delay) { timers.set(++nextTimer, { fn, delay }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  };
  const navigator = registrations ? {
    serviceWorker: {
      getRegistrations() { workerCalls++; return Promise.resolve(registrations); },
    },
  } : {};
  vm.runInNewContext(startup, { window, document, navigator, URL, Date: { now: () => now } });
  return { window, events, timers, panels, store,
    get state() { return historyState; }, get reloads() { return reloads; },
    get replacedUrl() { return replacedUrl; }, get workerCalls() { return workerCalls; },
    tick() {
      const pending = [...timers.values()];
      timers.clear();
      pending.forEach(timer => timer.fn());
    },
  };
}

test('fatal training render failure automatically reloads the exact drill URL, despite the legacy retry flag', () => {
  const f = boot({ mounted: true, store: new Map([[retryKey, '1']]) });
  assert.strictEqual(f.window.chessdrillsRecoverStartup(new TypeError('Board reference unavailable'), true), true);
  assert.strictEqual(f.panels.length, 0, 'React owns the fatal error panel');
  assert.strictEqual(f.replacedUrl, drill);
  assert.strictEqual(f.window.location.href, drill);
  assert.strictEqual(f.state.key, 'drill');
  assert.strictEqual(f.state.state.from, '/training');
  assert.strictEqual(f.workerCalls, 0);
  assert.strictEqual(f.timers.size, 1);
  f.tick();
  assert.strictEqual(f.reloads, 1);
});

test('the same failed navigation cannot auto reload twice, even after a slow load', () => {
  const first = boot();
  assert.strictEqual(first.window.chessdrillsRecoverStartup(new Error('Render failed'), true), true);
  first.tick();
  const afterReload = boot({ state: first.state, store: first.store, now: 900000 });
  assert.strictEqual(afterReload.window.chessdrillsRecoverStartup(new Error('Render still failed'), true), false);
  afterReload.tick();
  assert.strictEqual(afterReload.reloads, 0);
});

test('a later click into the same drill can recover again after a different history entry', () => {
  const first = boot();
  assert.strictEqual(first.window.chessdrillsRecoverStartup(new Error('Render failed'), true), true);
  first.tick();
  const next = boot({ state: { key: 'later-drill', state: { from: '/training' } },
    store: first.store, now: 120000 });
  assert.strictEqual(next.window.chessdrillsRecoverStartup(new Error('Render failed again'), true), true);
  next.tick();
  assert.strictEqual(next.reloads, 1);
});

test('rapid changes to the history entry cannot trigger consecutive automatic reloads', () => {
  const first = boot();
  first.window.chessdrillsRecoverStartup(new Error('Render failed'), true);
  const redirected = boot({ state: { key: 'redirect' }, store: first.store, now: 101000 });
  assert.strictEqual(redirected.window.chessdrillsRecoverStartup(new Error('Render failed'), true), false);
  redirected.tick();
  assert.strictEqual(redirected.reloads, 0);
});

test('Safari with denied session storage uses the history entry to guard one automatic retry', () => {
  const first = boot({ storageDenied: true });
  assert.strictEqual(first.window.chessdrillsRecoverStartup(new Error('Render failed'), true), true);
  first.tick();
  assert.strictEqual(first.reloads, 1);
  const afterReload = boot({ storageDenied: true, state: first.state });
  assert.strictEqual(afterReload.window.chessdrillsRecoverStartup(new Error('Render failed'), true), false);
  assert.strictEqual(afterReload.timers.size, 0);
});

test('the session guard also prevents a repeat when history state cannot be written', () => {
  const first = boot({ historyDenied: true });
  assert.strictEqual(first.window.chessdrillsRecoverStartup(new Error('Render failed'), true), true);
  first.tick();
  const afterReload = boot({ historyDenied: true, store: first.store, now: 900000 });
  assert.strictEqual(afterReload.window.chessdrillsRecoverStartup(new Error('Render failed again'), true), false);
  afterReload.tick();
  assert.strictEqual(afterReload.reloads, 0);
});

test('if neither persistent guard is available, preserve manual retry', () => {
  const f = boot({ storageDenied: true, historyDenied: true });
  assert.strictEqual(f.window.chessdrillsRecoverStartup(new Error('Loading chunk 4 failed')), false);
  assert.strictEqual(f.timers.size, 0);
  assert.strictEqual(f.panels[0].children[1].textContent, 'Try again');
  f.panels[0].children[1].onclick();
  assert.strictEqual(f.reloads, 1);
});

test('background script and import failures do not replace or reload a mounted training page', () => {
  const f = boot({ mounted: true });
  f.events.error({ target: { tagName: 'SCRIPT', src: '/static/js/optional.chunk.js' } });
  f.events.unhandledrejection({ reason: new Error('Loading chunk 4 failed') });
  assert.strictEqual(f.panels.length, 0);
  assert.strictEqual(f.timers.size, 0);
  assert.strictEqual(f.store.size, 0);
});

test('an actual fatal lazy chunk failure still reloads and cleans up the matching worker only', async () => {
  let own = 0;
  let other = 0;
  const f = boot({ mounted: true, registrations: [
    { scope: 'https://chessdrills.net/', unregister() { own++; return Promise.resolve(); } },
    { scope: 'https://chessdrills.net/unrelated/', unregister() { other++; return Promise.resolve(); } },
  ] });
  const error = new Error('Load failed');
  error.name = 'ChunkLoadError';
  assert.strictEqual(f.window.chessdrillsRecoverStartup(error, true), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(f.reloads, 1);
  assert.strictEqual(own, 1);
  assert.strictEqual(other, 0);
  f.tick();
  assert.strictEqual(f.reloads, 1);
});

test('an initial app script failure recovers automatically, but a persistent failure offers manual retry', async () => {
  const f = boot();
  f.events.error({ target: { tagName: 'SCRIPT', src: '/static/js/main.chunk.js' } });
  assert.strictEqual(f.panels[0].children[0].textContent, 'Reopening ChessDrills…');
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(f.reloads, 1);
  const afterReload = boot({ state: f.state, store: f.store });
  afterReload.events.error({ target: { tagName: 'SCRIPT', src: '/static/js/main.chunk.js' } });
  assert.strictEqual(afterReload.panels[0].children[1].textContent, 'Try again');
  assert.strictEqual(afterReload.timers.size, 0);
});

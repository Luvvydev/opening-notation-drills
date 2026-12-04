import assert from 'assert';
import { schedulePagePreloads } from './preloadPages';

function browserFixture({ readyState = 'complete', hidden = false, connection, idle = true } = {}) {
  const timers = new Map();
  const callbacks = new Map();
  const windowEvents = new Map();
  const documentEvents = new Map();
  let id = 0;
  const browser = {
    navigator: { connection },
    document: {
      readyState, hidden,
      addEventListener: (name, fn) => documentEvents.set(name, fn),
      removeEventListener: (name) => documentEvents.delete(name),
    },
    addEventListener: (name, fn) => windowEvents.set(name, fn),
    removeEventListener: (name) => windowEvents.delete(name),
    setTimeout: (fn, delay) => { timers.set(++id, { fn, delay }); return id; },
    clearTimeout: (key) => timers.delete(key),
  };
  if (idle) {
    browser.requestIdleCallback = (fn) => { callbacks.set(++id, fn); return id; };
    browser.cancelIdleCallback = (key) => callbacks.delete(key);
  }
  function tick() {
    const [key, timer] = timers.entries().next().value;
    timers.delete(key);
    timer.fn();
  }
  function runIdle() {
    const [key, fn] = callbacks.entries().next().value;
    callbacks.delete(key);
    fn();
  }
  return { browser, timers, callbacks, windowEvents, documentEvents, tick, runIdle };
}

async function flush() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

test('waits for page load and preloads only one route at a time', async () => {
  const f = browserFixture({ readyState: 'loading' });
  const calls = [];
  let resolveFirst;
  const stop = schedulePagePreloads([
    () => { calls.push('first'); return new Promise(resolve => { resolveFirst = resolve; }); },
    () => { calls.push('second'); },
  ], f.browser);
  assert.strictEqual(f.timers.size, 0);
  f.windowEvents.get('load')();
  assert.strictEqual([...f.timers.values()][0].delay, 1200);
  f.tick();
  assert.deepStrictEqual(calls, []);
  f.runIdle();
  await flush();
  assert.deepStrictEqual(calls, ['first']);
  assert.strictEqual(f.timers.size, 0);
  resolveFirst();
  await flush();
  f.tick();
  f.runIdle();
  await flush();
  assert.deepStrictEqual(calls, ['first', 'second']);
  assert.strictEqual(f.timers.size, 0);
  stop();
});

test('skips constrained connections', () => {
  for (const connection of [{ saveData: true }, { effectiveType: '2g' }, { effectiveType: 'slow-2g' }]) {
    const f = browserFixture({ connection });
    schedulePagePreloads([() => {}], f.browser)();
    assert.strictEqual(f.timers.size, 0);
    assert.strictEqual(f.documentEvents.size, 0);
  }
});

test('pauses when hidden and resumes when visible', async () => {
  const f = browserFixture();
  let calls = 0;
  const stop = schedulePagePreloads([() => { calls++; }], f.browser);
  f.tick();
  f.browser.document.hidden = true;
  f.documentEvents.get('visibilitychange')();
  assert.strictEqual(f.callbacks.size, 0);
  f.browser.document.hidden = false;
  f.documentEvents.get('visibilitychange')();
  f.tick();
  f.runIdle();
  await flush();
  assert.strictEqual(calls, 1);
  stop();
});

test('falls back to a timer and continues after a rejected speculative import', async () => {
  const f = browserFixture({ idle: false });
  let calls = 0;
  const stop = schedulePagePreloads([
    () => Promise.reject(new Error('offline')),
    () => { calls++; },
  ], f.browser);
  f.tick();
  await flush();
  f.tick();
  await flush();
  assert.strictEqual(calls, 1);
  stop();
});

test('cleanup prevents queued callbacks and further imports after an in-flight import settles', async () => {
  const f = browserFixture();
  let resolveFirst;
  let calls = 0;
  const stop = schedulePagePreloads([
    () => new Promise(resolve => { resolveFirst = resolve; }),
    () => { calls++; },
  ], f.browser);
  f.tick();
  f.runIdle();
  await flush();
  stop();
  resolveFirst();
  await flush();
  assert.strictEqual(f.timers.size, 0);
  assert.strictEqual(f.callbacks.size, 0);
  assert.strictEqual(f.documentEvents.size, 0);
  assert.strictEqual(calls, 0);
});

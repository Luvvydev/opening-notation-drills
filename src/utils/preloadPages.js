// Warm route chunks after the initial page has loaded, one at a time.
// Importing a component does not mount it or start its effects.
export function schedulePagePreloads(loaders, browser = window) {
  const connection = browser.navigator.connection;
  const constrained = () => connection && (connection.saveData || /^(slow-)?2g$/.test(connection.effectiveType));
  if (constrained()) return () => {};

  let cancelled = false;
  let timer = null;
  let idle = null;
  let index = 0;
  const doc = browser.document;

  function schedule(delay = 250) {
    if (cancelled || inFlight || timer !== null || idle !== null || index >= loaders.length || doc.hidden || constrained()) return;
    timer = browser.setTimeout(() => {
      timer = null;
      if (cancelled || doc.hidden || constrained()) return;
      if (typeof browser.requestIdleCallback === 'function' && typeof browser.cancelIdleCallback === 'function') {
        idle = browser.requestIdleCallback(run);
      } else {
        run();
      }
    }, delay);
  }

  let inFlight = false;
  function run() {
    idle = null;
    if (cancelled || doc.hidden || constrained() || inFlight || index >= loaders.length) return;
    const load = loaders[index++];
    inFlight = true;
    // A speculative import failure must not trigger the startup error boundary.
    Promise.resolve().then(() => {
      if (!cancelled) return load();
    }).catch(() => {}).then(() => {
      inFlight = false;
      schedule();
    });
  }

  function pause() {
    if (timer !== null) browser.clearTimeout(timer);
    if (idle !== null) browser.cancelIdleCallback(idle);
    timer = idle = null;
  }

  let started = false;
  function start() {
    if (cancelled || started) return;
    started = true;
    schedule(1200);
  }

  function visibilityChanged() {
    pause();
    if (started && !inFlight && !doc.hidden) schedule();
  }

  doc.addEventListener('visibilitychange', visibilityChanged);
  if (doc.readyState === 'complete') start();
  else browser.addEventListener('load', start, { once: true });

  return () => {
    cancelled = true;
    pause();
    browser.removeEventListener('load', start);
    doc.removeEventListener('visibilitychange', visibilityChanged);
  };
}

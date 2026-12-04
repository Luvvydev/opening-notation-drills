import { releaseIdleReviewPool } from './stockfishWorker';

function makePool() {
  const handle = { worker: { postMessage: jest.fn(), terminate: jest.fn() }, busy: false, listener: null };
  return { handles: [handle], initPromise: Promise.resolve([handle]), runPromise: null, activeRuns: 0, disposed: false };
}

test('an idle hidden pool releases workers and permits later initialization', () => {
  const pool = makePool();
  const [handle] = pool.handles;
  expect(releaseIdleReviewPool(pool)).toBe(true);
  expect(handle.worker.terminate).toHaveBeenCalledTimes(1);
  expect(pool.handles).toEqual([]);
  expect(pool.initPromise).toBeNull();
  expect(pool.disposed).toBe(false);
});

test('active reviews, verification, startup and commands keep their workers', () => {
  const pool = makePool();
  const [handle] = pool.handles;
  pool.activeRuns = 1;
  expect(releaseIdleReviewPool(pool)).toBe(false);
  pool.activeRuns = 0;
  pool.runPromise = Promise.resolve();
  expect(releaseIdleReviewPool(pool)).toBe(false);
  pool.runPromise = null;
  handle.busy = true;
  expect(releaseIdleReviewPool(pool)).toBe(false);
  handle.busy = false;
  handle.listener = () => {};
  expect(releaseIdleReviewPool(pool)).toBe(false);
  expect(handle.worker.terminate).not.toHaveBeenCalled();
  expect(releaseIdleReviewPool({ ...pool, handles: [] })).toBe(false);
});

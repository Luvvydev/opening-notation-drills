import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase';
import { readWeaknessAccounts, mergeCloudWeaknessHistory } from './weaknessInsights';

export function installWeaknessCloudSync(uid) {
  if (!uid) return undefined;
  const request = httpsCallable(functions, 'weaknessHistory');
  let stopped = false, running = false, pending = false;
  const acknowledged = new Map();
  const key = account => `${account.source}:${account.username.toLowerCase()}`;
  const payload = account => ({ source: account.source, username: account.username.toLowerCase(), games: account.games, trainedAt: account.trainedAt || null });
  const signature = account => JSON.stringify(payload(account), (name, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
  const sync = async () => {
    if (stopped) return;
    if (running) { pending = true; return; }
    running = true;
    let changed = false;
    try {
      const storage = window.localStorage;
      for (const account of readWeaknessAccounts(storage, uid)) {
        if (stopped) return;
        if (acknowledged.get(key(account)) === signature(account)) continue;
        const sent = signature(account);
        const result = await request({ action: 'merge', account: payload(account) });
        if (stopped) return;
        const current = readWeaknessAccounts(storage, uid).find(item => key(item) === key(account));
        changed = mergeCloudWeaknessHistory(storage, uid, result.data.account, current && signature(current) !== sent) || changed;
        acknowledged.set(key(account), signature(result.data.account));
      }
      const result = await request({ action: 'load' });
      if (stopped) return;
      for (const account of result.data.accounts) {
        const current = readWeaknessAccounts(storage, uid).find(item => key(item) === key(account));
        changed = mergeCloudWeaknessHistory(storage, uid, account, current && acknowledged.get(key(account)) !== signature(current)) || changed;
        acknowledged.set(key(account), signature(account));
      }
    } catch (error) {
      if (!stopped) console.warn('Weakness history sync failed; local history retained.', error);
    } finally {
      running = false;
      if (!stopped && changed) window.dispatchEvent(new Event('weakness:cloud-updated'));
      if (!stopped && pending) { pending = false; sync(); }
    }
  };
  window.addEventListener('weakness:updated', sync);
  window.addEventListener('focus', sync);
  window.addEventListener('online', sync);
  const timer = window.setInterval(sync, 120000);
  sync();
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener('weakness:updated', sync);
    window.removeEventListener('focus', sync);
    window.removeEventListener('online', sync);
  };
}

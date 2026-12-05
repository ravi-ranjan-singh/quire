// Browser mode only: reader settings are kept on the server too, so a theme picked on the laptop is what the tablet
// and phone show. The server stamps every save (`updatedAt`); a device applies the server copy when it is newer than
// the last one it saw, and pushes its own when it changed something (even offline: `dirty` survives a reload).
import { store, DEFAULTS } from './settings.js';

const PUSH_DELAY_MS = 700;   // settle sliders and repeated ⌘+ before saving
const state = () => store.get('settingsSync', { at: 0, dirty: false });
const save = (s) => store.set('settingsSync', s);

export function createSettingsSync(apply) {
  let timer = null;
  let disabled = false;     // server without QUIRE_DATA: settings stay per-browser

  async function push(keepalive = false) {
    clearTimeout(timer); timer = null;
    if (disabled) return;
    try {
      const res = await fetch('api/settings', {
        method: 'PUT', keepalive, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ settings: store.get('settings', {}) }),
      });
      if (res.status === 404) { disabled = true; return; }
      if (res.status === 401) return location.assign('login');
      if (!res.ok) return;
      const { updatedAt } = await res.json();
      save({ at: updatedAt, dirty: false });
    } catch { /* offline: still dirty, pushed on the next pull */ }
  }

  async function pull() {
    if (disabled) return;
    try {
      const res = await fetch('api/settings', { cache: 'no-store' });
      if (res.status === 404) { disabled = true; return; }
      if (res.status === 401) return location.assign('login');
      if (!res.ok) return;
      const { settings, updatedAt } = await res.json();
      const s = state();
      if (s.dirty || !settings) return push();          // local edits win; an empty server is seeded from here
      if (updatedAt > s.at) {
        apply({ ...DEFAULTS, ...settings });
        save({ at: updatedAt, dirty: false });
      }
    } catch { /* offline */ }
  }

  // Don't lose a change made just before closing the tab.
  addEventListener('pagehide', () => { if (timer) push(true); });

  return {
    pull,
    changed() {
      save({ ...state(), dirty: true });
      clearTimeout(timer);
      timer = setTimeout(push, PUSH_DELAY_MS);
    },
    /** True when the server reports a newer copy than this device has seen. */
    isBehind: (serverAt) => !!serverAt && serverAt > state().at && !state().dirty,
  };
}

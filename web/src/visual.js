// Interactive visuals written inside notes as ```visual blocks (an HTML fragment with <style>/<script>).
// Each runs in a sandboxed srcdoc frame (scripts only: no same-origin access, no storage, no network via CSP) that
// takes the reader's look: transparent background, the theme's colours and fonts as CSS variables, kept in sync when
// the theme changes, and a height that follows its content. Authoring contract: career-copilot/docs/note-visuals.md.

const TOKENS = ['--text', '--text-soft', '--muted', '--faint', '--accent', '--accent-soft', '--accent-line', '--rule',
  '--rule-strong', '--surface', '--surface-2', '--bg', '--mark', '--code-bg', '--font-ui', '--font-body', '--font-mono', '--hand'];

function themeState() {
  const cs = getComputedStyle(document.documentElement);
  const vars = {};
  for (const t of TOKENS) vars[t] = cs.getPropertyValue(t).trim();
  return { vars, mode: document.documentElement.dataset.mode || 'light', scheme: cs.colorScheme || 'normal' };
}

const BASE_CSS = `
html, body { margin: 0; padding: 0; background: transparent; }
body { color: var(--text); font: 15px/1.5 var(--font-ui); -webkit-font-smoothing: antialiased; overflow: hidden; padding: 2px; }
button { font: 500 13px/1 var(--font-ui); padding: 8px 13px; border-radius: 9px; border: 1px solid var(--rule-strong);
  background: var(--surface); color: var(--text); cursor: pointer; transition: border-color .15s, background .15s; }
button:hover { border-color: var(--accent); }
button.on, button[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent); }
button:disabled { opacity: .4; cursor: default; }
input[type=range] { accent-color: var(--accent); }
input, select { font: inherit; color: inherit; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 12px; }
.cap { color: var(--muted); font-size: 14px; margin: 12px 0 0; min-height: 1.5em; }
.hl { color: var(--accent); font-weight: 600; }
svg { max-width: 100%; height: auto; display: block; }
svg text { font-family: var(--font-ui); fill: var(--text); }
code { font: .92em var(--font-mono); background: var(--code-bg); padding: .1em .35em; border-radius: 5px; }
`;

// Runs inside the frame before the author's code: theme updates and height reports.
const BOOT = `
(function () {
  var root = document.documentElement;
  function apply(t) {
    for (var k in t.vars) root.style.setProperty(k, t.vars[k]);
    root.dataset.mode = t.mode;
    root.style.colorScheme = t.scheme;
  }
  apply(__THEME__);
  addEventListener('message', function (e) {
    if (e.data && e.data.quireTheme) { apply(e.data.quireTheme); dispatchEvent(new Event('quire:theme')); }
  });
  var last = 0;
  function report() {
    var h = Math.ceil(document.body ? document.body.scrollHeight : root.scrollHeight);
    if (h !== last) { last = h; parent.postMessage({ quireVisualHeight: h }, '*'); }
  }
  addEventListener('load', report);
  if (window.ResizeObserver) new ResizeObserver(report).observe(root);
  setInterval(report, 1000);
  addEventListener('error', function (e) {
    parent.postMessage({ quireVisualError: String(e.message || e) }, '*');
  });
})();
`;

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

function srcdoc(code, theme) {
  const boot = BOOT.replace('__THEME__', JSON.stringify(theme).replace(/</g, '\\u003c'));
  return `<!doctype html><html data-mode="${theme.mode}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<style>${BASE_CSS}</style><script>${boot}</script></head><body>${code}</body></html>`;
}

const frames = new Set();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  addEventListener('message', (e) => {
    for (const f of frames) {
      if (f.contentWindow !== e.source) continue;
      if (typeof e.data?.quireVisualHeight === 'number') f.style.height = Math.min(4000, e.data.quireVisualHeight) + 'px';
      if (e.data?.quireVisualError) {
        f.closest('.visual')?.setAttribute('data-error', e.data.quireVisualError);
        console.warn('visual error:', e.data.quireVisualError);
      }
    }
  });
  // Theme, mode, accent or fonts change → push the new tokens into every live frame.
  let pending = 0;
  new MutationObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      const theme = themeState();
      for (const f of [...frames]) {
        if (!f.isConnected) { frames.delete(f); continue; }
        f.contentWindow?.postMessage({ quireTheme: theme }, '*');
      }
    });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'data-theme', 'style'] });
}

/** Mount every unmounted .visual placeholder under root. */
export function mountVisuals(root) {
  const holders = root.querySelectorAll('.visual:not([data-mounted])');
  if (!holders.length) return;
  listen();
  const theme = themeState();
  for (const h of holders) {
    h.setAttribute('data-mounted', '');
    const code = h.dataset.code || '';
    const f = document.createElement('iframe');
    f.className = 'visual-frame';
    f.setAttribute('sandbox', 'allow-scripts');
    f.setAttribute('title', 'Interactive visual');
    f.setAttribute('loading', 'lazy');
    f.style.height = '160px';
    f.srcdoc = srcdoc(code, theme);
    frames.add(f);
    h.appendChild(f);
  }
}

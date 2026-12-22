// Screenshot notes the way Quire renders them, to check drawings and visuals (used by career-copilot's
// scripts/preview_note.py). Drives the installed Google Chrome through puppeteer-core.
//
//   node scripts/shot.mjs --base http://localhost:4747 --out /tmp/quire-preview <vault-relative note path> [...]
//
// For each note and each variant (mac-light, mac-dark, phone-light, phone-dark): one screenshot per drawing and
// per interactive visual, plus a full-page shot (mac-light only; capped in height). Prints the PNG paths and
// any problems found: drawings that failed, visuals that threw, labels squeezed to fit, console errors.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs/promises';
import path from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const base = opt('--base', 'http://localhost:4747');
const out = opt('--out', '/tmp/quire-preview');
const only = opt('--variants', 'mac-light,mac-dark,phone-light,phone-dark').split(',');
const notes = args;
const VARIANTS = {
  'mac-light': { width: 1280, height: 900, mode: 'light' },
  'mac-dark': { width: 1280, height: 900, mode: 'dark' },
  'phone-light': { width: 390, height: 844, mode: 'light' },
  'phone-dark': { width: 390, height: 844, mode: 'dark' },
};
const MAX_FULL = 12000;

await fs.mkdir(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--hide-scrollbars'] });
let problems = 0;
try {
  for (const note of notes) {
    const slug = path.basename(note).replace(/\.md$/i, '').replace(/[^\w.-]+/g, '-');
    for (const v of only) {
      const cfg = VARIANTS[v];
      if (!cfg) continue;
      const page = await browser.newPage();
      const logs = [];
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(m.text()); });
      page.on('pageerror', (e) => logs.push(String(e)));
      await page.setViewport({ width: cfg.width, height: cfg.height, deviceScaleFactor: 1 });
      const url = `${base}/?mode=${cfg.mode}&reveal=off#/n/${encodeURIComponent(note)}`;
      await page.goto(url, { waitUntil: 'networkidle0' });
      await page.waitForSelector('.prose', { timeout: 10000 });
      // Give visuals time to load, run and report their height.
      await page.evaluate(() => document.querySelectorAll('.visual-frame').forEach((f) => f.removeAttribute('loading')));
      await new Promise((r) => setTimeout(r, 1500));

      const report = await page.evaluate(() => {
        const r = { errors: [], squeezed: [], tall: [], drawings: 0, visuals: 0 };
        document.querySelectorAll('.prose .sketch-error').forEach((e) => r.errors.push(e.textContent));
        document.querySelectorAll('.prose .visual[data-error]').forEach((e) => r.errors.push('visual: ' + e.dataset.error));
        document.querySelectorAll('.prose figure.sketch tspan[textLength]').forEach((t) => r.squeezed.push(t.textContent));
        document.querySelectorAll('.prose figure.sketch [data-overflow]').forEach((g) => r.tall.push(g.dataset.overflow));
        document.querySelectorAll('.prose .visual-frame').forEach((f) => { if (parseInt(f.style.height) <= 20) r.errors.push('visual has no height (blank?)'); });
        r.drawings = document.querySelectorAll('.prose figure.sketch:not(.sketch-error)').length;
        r.visuals = document.querySelectorAll('.prose .visual-frame').length;
        const nf = [...document.querySelectorAll('.empty h2')].find((h) => /not found/i.test(h.textContent));
        if (nf) r.errors.push('note not found in the preview vault');
        return r;
      });

      const shots = [];
      const figs = await page.$$('.prose figure.sketch, .prose .visual');
      for (let i = 0; i < figs.length; i++) {
        const kind = await figs[i].evaluate((e) => (e.matches('figure.sketch') ? 'drawing' : 'visual'));
        const file = path.join(out, `${slug}-${v}-${kind}${i + 1}.png`);
        await figs[i].scrollIntoView();
        await figs[i].screenshot({ path: file });
        shots.push(file);
      }
      if (v === 'mac-light') {
        const h = await page.evaluate(() => document.querySelector('.reader-scroll')?.scrollHeight || 900);
        await page.setViewport({ width: cfg.width, height: Math.min(MAX_FULL, h), deviceScaleFactor: 1 });
        await new Promise((r) => setTimeout(r, 500));
        const file = path.join(out, `${slug}-${v}-page.png`);
        await page.screenshot({ path: file });
        shots.push(file + (h > MAX_FULL ? `  (first ${MAX_FULL}px of ${h})` : ''));
      }
      const errs = [...report.errors, ...logs.filter((l) => !/favicon|api\/settings|Failed to load resource/i.test(l)).map((l) => 'console: ' + l)];
      problems += errs.length;
      console.log(`\n${note} · ${v}: ${report.drawings} drawing(s), ${report.visuals} visual(s)`);
      for (const e of errs) console.log('  ERROR ' + e);
      for (const s of [...new Set(report.tall)]) console.log(`  WARN label taller than its shape (make the shape taller or the text shorter): "${s}"`);
      for (const s of [...new Set(report.squeezed)]) console.log(`  WARN label squeezed to fit its box (widen the box or add \\n): "${s}"`);
      for (const s of shots) console.log('  ' + s);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
process.exit(problems ? 1 : 0);

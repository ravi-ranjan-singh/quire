// Quire web server: serves the reader UI and a folder of Markdown notes (usually a git checkout of the
// Obsidian vault) to browsers. Mirrors the native app's quire:// API, so the same UI runs unchanged:
//
//   GET /                     web UI (index.html, styles.css, dist/app.js, icons)
//   GET /api/vault            every .md note with its content + the list of other files (one JSON payload)
//   GET /api/version          { rev, syncedAt, settingsAt } — tiny, polled by the UI to notice changes
//   GET/PUT /api/settings     reader settings shared by every browser (theme, mode, fonts …), when QUIRE_DATA is set
//   GET /vault/<path>         a file from the vault (images, PDFs …)
//   GET /healthz              liveness
//   GET/POST /login, /logout  password sign-in, when QUIRE_PASSWORD_HASH is set (see auth.mjs)
//
// No dependencies beyond Node itself. The payload is built once per vault revision (the git commit, read straight
// from .git without spawning git) and kept gzipped in memory, so a request costs a stat or two, not a vault walk.
//
// Environment:
//   QUIRE_VAULT    notes folder                         (default /vault)
//   QUIRE_WEB      folder with index.html/styles.css    (default ../web next to this file)
//   QUIRE_MTIMES   JSON {path: unixSeconds} with each note's last commit time, written by the sync job.
//                  A fresh checkout gives every file the same mtime, so "Recent" and note dates come from here.
//   QUIRE_NAME     display name                          (default: vault folder name)
//   QUIRE_DATA     writable folder for shared state (settings.json). Unset = settings stay per-browser.
//   PORT           listen port                           (default 8080)
//   QUIRE_PASSWORD_HASH / QUIRE_SESSION_SECRET   optional sign-in, see auth.mjs

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { authEnabled, isSignedIn, sessionCookie, renewedCookie, clearedCookie, attemptSignIn, safeNext } from './auth.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const VAULT = path.resolve(process.env.QUIRE_VAULT || '/vault');
const WEB = path.resolve(process.env.QUIRE_WEB || path.join(here, '..', 'web'));
const MTIMES = process.env.QUIRE_MTIMES || '';
const NAME = process.env.QUIRE_NAME || path.basename(VAULT);
const PORT = +(process.env.PORT || 8080);
const DATA = process.env.QUIRE_DATA ? path.resolve(process.env.QUIRE_DATA) : '';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2',
};
const COMPRESSIBLE = /^(text\/|application\/(json|manifest\+json)|image\/svg)/;

// ---------- vault revision ----------

// The checked-out commit, read from .git directly (no git binary in the container). Falls back to a 10-second time
// bucket for a folder that isn't a git checkout, so edits still show up.
function readRev() {
  const git = path.join(VAULT, '.git');
  try {
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head;
    const ref = head.slice(5);
    try { return fs.readFileSync(path.join(git, ref), 'utf8').trim(); } catch {}
    const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8');
    const line = packed.split('\n').find((l) => l.endsWith(' ' + ref));
    if (line) return line.split(' ')[0];
  } catch {}
  return 't' + Math.floor(Date.now() / 10000);
}

let revCache = { at: 0, rev: '' };
function currentRev() {
  const now = Date.now();
  if (now - revCache.at > 1000) revCache = { at: now, rev: readRev() };
  return revCache.rev;
}

// When the sync job last ran successfully (mtime of the mtimes file), else the newest of HEAD/index.
function syncedAt() {
  for (const f of [MTIMES, path.join(VAULT, '.git', 'FETCH_HEAD'), path.join(VAULT, '.git', 'index')]) {
    if (!f) continue;
    try { return Math.round(fs.statSync(f).mtimeMs); } catch {}
  }
  return null;
}

// ---------- payload ----------

async function walk(dir, rel, out) {
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;                    // .git, .obsidian, .trash, .DS_Store …
    const abs = path.join(dir, e.name), r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(abs, r, out);
    else if (!e.isFile()) continue;
    else if (e.name.toLowerCase().endsWith('.md')) {
      const [st, content] = await Promise.all([fsp.stat(abs), fsp.readFile(abs, 'utf8')]);
      out.notes.push({ path: r, mtime: st.mtimeMs, content });
    } else out.files.push(r);
  }
  return out;
}

let payload = null;          // { rev, json, gz, etag }
let building = null;

async function buildPayload(rev) {
  const t0 = Date.now();
  const data = await walk(VAULT, '', { notes: [], files: [] });
  if (MTIMES) {
    try {
      const times = JSON.parse(await fsp.readFile(MTIMES, 'utf8'));
      for (const n of data.notes) if (times[n.path]) n.mtime = times[n.path] * 1000;
    } catch (e) { console.warn(`mtimes: ${e.message}`); }
  }
  const json = Buffer.from(JSON.stringify({ name: NAME, root: NAME, rev, syncedAt: syncedAt(), ...data }));
  const gz = zlib.gzipSync(json, { level: 9 });
  console.log(`vault ${rev.slice(0, 8)}: ${data.notes.length} notes, ${data.files.length} files, ` +
    `${(json.length / 1024).toFixed(0)} KB → ${(gz.length / 1024).toFixed(0)} KB gz in ${Date.now() - t0} ms`);
  return { rev, json, gz, etag: `"v-${rev}"` };
}

async function getPayload() {
  const rev = currentRev();
  if (payload?.rev === rev) return payload;
  if (!building) building = buildPayload(rev).then((p) => (payload = p)).finally(() => { building = null; });
  return building;
}

// ---------- static files ----------

// Small UI assets are read once and kept (gzipped) in memory; the files only change on a redeploy, which restarts
// the container.
const webCache = new Map();
async function webAsset(rel) {
  if (webCache.has(rel)) return webCache.get(rel);
  const file = safeJoin(WEB, rel);
  if (!file) return null;
  let body;
  try { body = await fsp.readFile(file); } catch { return null; }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const asset = {
    body, type,
    gz: COMPRESSIBLE.test(type) ? zlib.gzipSync(body, { level: 9 }) : null,
    etag: `"w-${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`,
  };
  webCache.set(rel, asset);
  return asset;
}

// Resolves `rel` under `root`, refusing anything that escapes it or touches a dot-folder (.git, .obsidian).
function safeJoin(root, rel) {
  const parts = rel.split('/').filter(Boolean);
  if (parts.some((p) => p.startsWith('.') || p.includes('\0'))) return null;
  const full = path.resolve(root, ...parts);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

const acceptsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');

function send(req, res, status, { body, gz, type, etag, cache = 'no-cache', headers = {} }) {
  if (etag && req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag, 'cache-control': cache, ...headers });
    return res.end();
  }
  const useGz = gz && acceptsGzip(req);
  const out = useGz ? gz : body;
  res.writeHead(status, {
    'content-type': type,
    'content-length': out.length,
    'cache-control': cache,
    ...(etag ? { etag } : {}),
    ...(gz ? { vary: 'accept-encoding' } : {}),
    ...(useGz ? { 'content-encoding': 'gzip' } : {}),
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : out);
}

async function sendVaultFile(req, res, rel) {
  const file = safeJoin(VAULT, rel);
  if (!file) return notFound(res);
  let st;
  try { st = await fsp.stat(file); } catch { return notFound(res); }
  if (!st.isFile()) return notFound(res);
  const etag = `"f-${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  // Vault files are the user's own, but an SVG or HTML opened directly would run as this origin. A sandboxing CSP
  // keeps them inert while still letting the reader embed them as images.
  const headers = { 'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'; sandbox" };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag, 'cache-control': 'no-cache', ...headers });
    return res.end();
  }
  res.writeHead(200, { 'content-type': type, 'content-length': st.size, etag, 'cache-control': 'no-cache', ...headers });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function notFound(res) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}

// ---------- shared settings ----------

// One JSON object for the whole reader (single user), last write wins. `updatedAt` is assigned here, so devices with
// skewed clocks still agree on which version is newest.
const SETTINGS_FILE = DATA && path.join(DATA, 'settings.json');
const SETTINGS_MAX = 16 * 1024;
let settingsCache = null;

function readSettings() {
  if (settingsCache) return settingsCache;
  try { settingsCache = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); }
  catch { settingsCache = { settings: null, updatedAt: 0 }; }
  return settingsCache;
}

function writeSettings(settings) {
  const doc = { settings, updatedAt: Math.max(Date.now(), readSettings().updatedAt + 1) };
  const tmp = SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
  fs.renameSync(tmp, SETTINGS_FILE);
  settingsCache = doc;
  return doc;
}

const isPlainSettings = (v) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.entries(v).every(([k, x]) => k.length <= 40 && ['string', 'number', 'boolean'].includes(typeof x) && String(x).length <= 200);

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { body += d; if (body.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

async function handleSettings(req, res) {
  const json = (status, obj) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  if (req.method !== 'PUT') return json(200, readSettings());
  // Writes must be same-origin JSON: a cross-site page can't send this content type without a CORS preflight, and
  // the session cookie is SameSite=Lax anyway.
  const origin = req.headers.origin;
  if (!/^application\/json\b/.test(req.headers['content-type'] || '') ||
      (origin && new URL(origin).host !== req.headers.host)) return json(403, { error: 'forbidden' });
  let body;
  try { body = await readJson(req, SETTINGS_MAX); } catch { return json(400, { error: 'bad json' }); }
  if (!isPlainSettings(body?.settings)) return json(400, { error: 'settings must be a flat object' });
  const doc = writeSettings(body.settings);
  return json(200, { updatedAt: doc.updatedAt });
}

// ---------- sign-in ----------

// Reachable without a session: the login page itself and what a phone fetches for its home-screen icon.
const PUBLIC = new Set(['/healthz', '/login', '/logout', '/manifest.webmanifest', '/apple-touch-icon.png', '/icon-512.png', '/favicon.png']);

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function loginPage(next, message) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quire</title>
<link rel="icon" href="favicon.png"><link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Quire">
<meta name="color-scheme" content="light dark">
<style>
  :root { --bg: #fbfaf7; --card: #fff; --text: #1f1d1a; --muted: #77716a; --rule: rgba(60,45,30,.12); --accent: #c4552d; }
  @media (prefers-color-scheme: dark) { :root { --bg: #1c1a18; --card: #252220; --text: #ece7df; --muted: #9a938a; --rule: rgba(255,240,220,.12); --accent: #e0805c; } }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body { display: grid; place-items: center; background: var(--bg); color: var(--text);
         font: 16px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif; padding: 24px; }
  form { width: min(100%, 340px); }
  img { width: 64px; height: 64px; border-radius: 15px; display: block; margin: 0 auto 18px; box-shadow: 0 6px 20px rgba(0,0,0,.12); }
  h1 { font: 700 26px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif; letter-spacing: -.02em; text-align: center; margin: 0 0 6px; }
  p { color: var(--muted); text-align: center; margin: 0 0 26px; font-family: ui-serif, "New York", Charter, Georgia, serif; font-size: 17px; }
  input[type=password] { width: 100%; font: inherit; font-size: 17px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--rule);
          background: var(--card); color: var(--text); outline: none; }
  input[type=password]:focus { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
  button { width: 100%; margin-top: 12px; font: inherit; font-weight: 600; padding: 12px; border: 0; border-radius: 12px;
           background: var(--accent); color: #fff; cursor: pointer; }
  .msg { color: var(--accent); text-align: center; font-size: 14px; min-height: 21px; margin: 12px 0 0; font-family: inherit; }
  .user { position: absolute; left: -9999px; }
</style></head>
<body><form method="post" action="login">
  <img src="apple-touch-icon.png" alt="">
  <h1>Quire</h1>
  <p>Your notes, kept close.</p>
  <input class="user" type="text" name="username" value="quire" autocomplete="username" tabindex="-1" aria-hidden="true">
  <input type="password" name="password" placeholder="Password" autocomplete="current-password" autofocus required>
  <input type="hidden" name="next" value="${escapeHtml(next)}">
  <button type="submit">Open</button>
  <div class="msg">${message ? escapeHtml(message) : ''}</div>
</form></body></html>`;
}

function sendLogin(req, res, status, next, message) {
  const body = Buffer.from(loginPage(next, message));
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function readForm(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { body += d; if (body.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(new URLSearchParams(body)));
    req.on('error', reject);
  });
}

async function handleAuth(req, res, pathname, url) {
  if (pathname === '/logout') {
    res.writeHead(303, { location: 'login', 'set-cookie': clearedCookie(req), 'cache-control': 'no-store' });
    return res.end();
  }
  if (req.method === 'POST') {
    let form;
    try { form = await readForm(req); } catch { res.writeHead(413); return res.end(); }
    const next = safeNext(form.get('next'));
    const result = await attemptSignIn(req, form.get('password') || '');
    if (result === 'ok') {
      res.writeHead(303, { location: next, 'set-cookie': sessionCookie(req), 'cache-control': 'no-store' });
      return res.end();
    }
    return sendLogin(req, res, result === 'throttled' ? 429 : 401, next,
      result === 'throttled' ? 'Too many attempts. Try again in 15 minutes.' : 'That password didn’t work.');
  }
  if (isSignedIn(req)) { res.writeHead(303, { location: safeNext(url.searchParams.get('next')) }); return res.end(); }
  return sendLogin(req, res, 200, safeNext(url.searchParams.get('next')), '');
}

// ---------- server ----------

const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  let url;
  try { url = new URL(req.url, 'http://quire'); } catch { return notFound(res); }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return notFound(res); }
  const loginPost = req.method === 'POST' && pathname === '/login' && authEnabled;
  const settingsPut = req.method === 'PUT' && pathname === '/api/settings' && DATA;
  if (req.method !== 'GET' && req.method !== 'HEAD' && !loginPost && !settingsPut) {
    res.writeHead(405, { allow: 'GET, HEAD' });
    return res.end();
  }

  try {
    if (authEnabled && (pathname === '/login' || pathname === '/logout')) return await handleAuth(req, res, pathname, url);
    if (!PUBLIC.has(pathname) && !isSignedIn(req)) {
      if (pathname.startsWith('/api/') || pathname.startsWith('/vault/')) {
        res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end('{"error":"signed out"}');
      }
      res.writeHead(303, { location: 'login', 'cache-control': 'no-store' });
      return res.end();
    }
    if (pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('ok');
    }
    if (pathname === '/api/version') {
      const body = Buffer.from(JSON.stringify({
        rev: currentRev(), syncedAt: syncedAt(), auth: authEnabled, ...(DATA ? { settingsAt: readSettings().updatedAt } : {}),
      }));
      return send(req, res, 200, { body, type: 'application/json', cache: 'no-store' });
    }
    if (pathname === '/api/settings') return DATA ? await handleSettings(req, res) : notFound(res);
    if (pathname === '/api/vault') {
      const p = await getPayload();
      return send(req, res, 200, { body: p.json, gz: p.gz, type: 'application/json', etag: p.etag });
    }
    if (pathname.startsWith('/vault/')) return await sendVaultFile(req, res, pathname.slice(7));

    const asset = await webAsset(pathname === '/' ? 'index.html' : pathname.slice(1));
    if (!asset) return notFound(res);
    const renewed = authEnabled && pathname === '/' && renewedCookie(req);
    return send(req, res, 200, { ...asset, headers: renewed ? { 'set-cookie': renewed } : {} });
  } catch (e) {
    console.error(`${req.method} ${req.url}: ${e.stack || e}`);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Internal error');
  }
});

server.listen(PORT, () => {
  console.log(`Quire → http://localhost:${PORT}  (vault: ${VAULT}, ui: ${WEB})`);
  getPayload().catch((e) => console.error(`initial vault load failed: ${e.message}`));
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));

// Single-password sign-in for the web reader. Off unless QUIRE_PASSWORD_HASH is set.
//
//   QUIRE_PASSWORD_HASH    scrypt:<N>:<r>:<p>:<salt b64>:<hash b64>   (make one with `node server/auth.mjs hash`)
//   QUIRE_SESSION_SECRET   ≥32 random chars; signs the session cookie. Changing it signs every device out.
//
// A successful sign-in sets an HttpOnly cookie that lasts 90 days and is renewed while the reader keeps being
// opened, so a phone's home-screen app stays signed in. Failed attempts are throttled per client address.

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const HASH = process.env.QUIRE_PASSWORD_HASH || '';
const SECRET = process.env.QUIRE_SESSION_SECRET || '';
const COOKIE = 'quire_session';
const SESSION_DAYS = 90;
const RENEW_AFTER_DAYS = 1;
const MAX_FAILURES = 8;                 // per client address …
const FAILURE_WINDOW_MS = 15 * 60_000;  // … per 15 minutes

export const authEnabled = !!HASH;
if (authEnabled && SECRET.length < 32) throw new Error('QUIRE_SESSION_SECRET must be at least 32 characters');

// ---------- password ----------

export async function hashPassword(password) {
  const [N, r, p] = [32768, 8, 1];
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFC'), salt, 32, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', N, r, p, salt.toString('base64'), key.toString('base64')].join(':');
}

async function checkPassword(password) {
  const [kind, N, r, p, salt, hash] = HASH.split(':');
  if (kind !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scrypt(String(password).normalize('NFC'), Buffer.from(salt, 'base64'), expected.length,
    { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(key, expected);
}

// ---------- session cookie: "<expiry ms>.<hmac>" ----------

const sign = (exp) => crypto.createHmac('sha256', SECRET).update(`quire:${exp}`).digest('base64url');

function readCookie(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}

function sessionExpiry(req) {
  const value = readCookie(req);
  if (!value) return 0;
  const [exp, sig] = value.split('.');
  if (!exp || !sig || +exp < Date.now()) return 0;
  const good = Buffer.from(sign(exp)), given = Buffer.from(sig);
  return good.length === given.length && crypto.timingSafeEqual(good, given) ? +exp : 0;
}

export const isSignedIn = (req) => !authEnabled || sessionExpiry(req) > 0;

const secure = (req) => (req.headers['x-forwarded-proto'] === 'https' ? ' Secure;' : '');

export function sessionCookie(req) {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  return `${COOKIE}=${exp}.${sign(exp)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly;${secure(req)} SameSite=Lax`;
}

// A fresh cookie if the current one is more than a day old, so regular use never hits the 90-day expiry.
export function renewedCookie(req) {
  const exp = sessionExpiry(req);
  return exp && exp - Date.now() < (SESSION_DAYS - RENEW_AFTER_DAYS) * 864e5 ? sessionCookie(req) : null;
}

export const clearedCookie = (req) => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly;${secure(req)} SameSite=Lax`;

// ---------- throttling ----------

const failures = new Map();   // ip → { count, since }

// Requests only reach the server through Caddy (the port is bound to localhost), which sets X-Forwarded-For.
const clientIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;

function throttled(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.since > FAILURE_WINDOW_MS) { failures.delete(ip); return false; }
  return f.count >= MAX_FAILURES;
}

function recordFailure(ip) {
  const f = failures.get(ip);
  if (!f || Date.now() - f.since > FAILURE_WINDOW_MS) failures.set(ip, { count: 1, since: Date.now() });
  else f.count++;
  if (failures.size > 10_000) failures.clear();
}

/** Checks a sign-in attempt. Returns 'ok', 'wrong' or 'throttled'. */
export async function attemptSignIn(req, password) {
  const ip = clientIp(req);
  if (throttled(ip)) return 'throttled';
  if (password && (await checkPassword(password))) { failures.delete(ip); return 'ok'; }
  recordFailure(ip);
  return throttled(ip) ? 'throttled' : 'wrong';
}

// Only same-site paths survive as the post-sign-in destination.
export const safeNext = (next) => (typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/');

// ---------- CLI: node server/auth.mjs hash   (reads the password from stdin) ----------

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && process.argv[2] === 'hash') {
  let input = '';
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', async () => {
    const password = input.replace(/\r?\n$/, '');
    if (password.length < 8) { console.error('password must be at least 8 characters'); process.exit(1); }
    console.log(await hashPassword(password));
  });
}

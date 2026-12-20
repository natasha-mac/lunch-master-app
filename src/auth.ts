// Sign-in with one group access code, then the person picks their name and enters their personal PIN
// (chosen the first time that name is used). The PIN stops people with the code from using someone
// else's name, which matters because each outing is visible only to the people listed on it.
// The code is never stored: the server keeps only its SHA-256 (secret ACCESS_CODE_HASH).
// PINs are stored only as salted SHA-256 fingerprints. A 4-6 digit PIN is protected by the attempt
// limit (5 wrong per name per 15 minutes) and by the group code in front of it, not by the hash.
// Sessions are random tokens in an HttpOnly cookie; the database stores only their SHA-256.

import { Env, HttpError, json, readJson, parseCookies, cookieName, setCookie, randomToken, sha256, assertSameOrigin } from './http';
import { text } from './validate';
import * as db from './db';

export interface User { id: string; name: string }

const SESSION_DAYS = 180;          // the code is long, so stay signed in on a device for six months
const SESSION_COOKIE = 'lm_session';
const FAIL_LIMIT = 10;             // wrong codes allowed per network…
const FAIL_WINDOW_SEC = 15 * 60;   // …per 15 minutes
const PIN_FAIL_LIMIT = 5;          // wrong PINs allowed per name per 15 minutes
const PIN_RE = /^[0-9]{4,6}$/;

async function pinFingerprint(pin: string, salt = randomToken(16)): Promise<string> {
  return `s1$${salt}$${await sha256(`${salt}:${pin}`)}`;
}

async function pinMatches(pin: string, stored: string): Promise<boolean> {
  const [v, salt, hash] = stored.split('$');
  if (v !== 's1' || !salt || !hash) return false;
  return sameText(await sha256(`${salt}:${pin}`), hash);
}

export async function currentUser(env: Env, req: Request): Promise<User | null> {
  const token = parseCookies(req)[cookieName(req, SESSION_COOKIE)];
  if (!token || token.length > 100) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.name FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  ).bind(await sha256(token), Date.now()).first<User>();
  return row ?? null;
}

export async function requireUser(env: Env, req: Request): Promise<User> {
  const u = await currentUser(env, req);
  if (!u) throw new HttpError(401, 'unauthenticated', 'Please enter the group code.');
  return u;
}

/** Constant-time comparison, so response timing reveals nothing about the code. */
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function startSession(env: Env, req: Request, userId: string): Promise<string> {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(token), userId, now, now + SESSION_DAYS * 86400_000),
  ]);
  return setCookie(req, SESSION_COOKIE, token, SESSION_DAYS * 86400);
}

export async function handleAuth(env: Env, req: Request, url: URL): Promise<Response> {
  // POST /auth/code {code, name?, pin?}
  //   wrong code                 → 401 (counted: 10 per network per 15 minutes, then 429)
  //   right code, no name        → {needName: true, names: [...]}; nothing is created yet
  //   right code, name, no PIN   → {needPin: 'set' | 'enter', name}; nothing is created yet
  //   name without a PIN yet     → the PIN given becomes theirs; session cookie and {user}
  //   name with a PIN            → right PIN: session cookie and {user}; wrong: 401 (5 per name per 15 minutes, then 429)
  if (url.pathname === '/auth/code' && req.method === 'POST') {
    assertSameOrigin(req);
    const ip = req.headers.get('CF-Connecting-IP') || 'local';
    const bucket = `code-fail:${ip}`;
    if ((await db.failures(env, bucket, FAIL_WINDOW_SEC)) >= FAIL_LIMIT) {
      throw new HttpError(429, 'rate_limited', 'Too many wrong codes. Wait 15 minutes and try again.');
    }
    const expected = (env.ACCESS_CODE_HASH || '').trim();
    if (!expected) throw new HttpError(503, 'not_configured', 'The group code has not been set up yet.');
    const body = await readJson<{ code?: unknown; name?: unknown }>(req);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!code || code.length > 200 || !sameText(await sha256(code), expected)) {
      await db.addFailure(env, bucket, FAIL_WINDOW_SEC);
      throw new HttpError(401, 'wrong_code', 'That code isn’t right.');
    }
    if (body.name === undefined || body.name === null || (typeof body.name === 'string' && !body.name.trim())) {
      return json({ needName: true, names: await db.listUserNames(env) });
    }
    const name = text(body.name, 'name', 1, 40);
    const pin = (body as { pin?: unknown }).pin;
    const existing = await db.findUser(env, name);
    if (pin === undefined || pin === null || pin === '') {
      return json({ needPin: existing?.pinHash ? 'enter' : 'set', name: existing?.name ?? name });
    }
    if (typeof pin !== 'string' || !PIN_RE.test(pin)) {
      throw new HttpError(400, 'invalid_input', 'A PIN is 4 to 6 digits.', { field: 'pin' });
    }
    let user: User | null;
    if (existing?.pinHash) {
      const pinBucket = `pin-fail:${existing.id}`;
      if ((await db.failures(env, pinBucket, FAIL_WINDOW_SEC)) >= PIN_FAIL_LIMIT) {
        throw new HttpError(429, 'rate_limited', 'Too many wrong PINs for this name. Wait 15 minutes and try again.');
      }
      if (!(await pinMatches(pin, existing.pinHash))) {
        await db.addFailure(env, pinBucket, FAIL_WINDOW_SEC);
        throw new HttpError(401, 'wrong_pin', 'That PIN isn’t right.');
      }
      user = { id: existing.id, name: existing.name };
    } else {
      user = await db.claimUser(env, name, await pinFingerprint(pin));
      // Someone set a PIN for this name between the two steps: they own it now.
      if (!user) throw new HttpError(409, 'pin_taken', 'Someone has just set a PIN for this name. Enter that PIN, or pick another name.');
    }
    return json({ user }, 200, { 'Set-Cookie': await startSession(env, req, user.id) });
  }

  if (url.pathname === '/auth/logout' && req.method === 'POST') {
    assertSameOrigin(req);
    const token = parseCookies(req)[cookieName(req, SESSION_COOKIE)];
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return json(null, 204, { 'Set-Cookie': setCookie(req, SESSION_COOKIE, '', 0) });
  }

  throw new HttpError(404, 'not_found', 'Not found.');
}

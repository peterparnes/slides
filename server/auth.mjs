import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fault } from './http.mjs';

// Same login model as lb3's admin: one user, a scrypt password hash from the environment,
// passkeys, sessions kept only as hashes and saved beside the database.
const window = 15 * 60 * 1000;
const sessionHours = 8;
const rememberDays = 30;
const hashId = id => createHash('sha256').update(String(id)).digest('hex');
export const COOKIE = 'slides_session';

// A new password or user name signs out every saved session at the next start.
export const sessionCredential = (passwordHash, username = 'admin') =>
  createHmac('sha256', passwordHash)
    .update('sessions:' + username.toLowerCase())
    .digest('hex');

// The service only listens on loopback behind Apache, which appends the real client address last.
export function clientAddress(req) {
  const remote = req.socket.remoteAddress || '';
  const forwarded = (req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
  return /^(127\.|::1$|::ffff:127\.)/.test(remote) && forwarded ? forwarded : remote;
}

export function createAuth({ passwordHash, username = 'admin', secure, directory = null }) {
  if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash || '')) throw Error('Set ADMIN_PASSWORD_HASH');
  if (!/^[A-Za-z0-9._@-]{1,64}$/.test(username)) throw Error('Set a valid ADMIN_USERNAME');
  const [salt, hash] = passwordHash.split(':');
  const credential = sessionCredential(passwordHash, username);
  const file = directory && join(directory, 'sessions.json');
  const sessions = new Map(),
    failures = new Map();
  let allFailures = [];
  if (file)
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (saved?.credential !== credential || !Array.isArray(saved.sessions)) persist();
      else
        for (const s of saved.sessions)
          if (/^[a-f0-9]{64}$/.test(s.hash) && /^[a-f0-9]{64}$/.test(s.csrf) && s.expires > Date.now())
            sessions.set(s.hash, { csrf: s.csrf, expires: s.expires, remember: !!s.remember });
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Saved sessions could not be read:', error.message);
    }
  function persist() {
    if (!file) return;
    const saved = [...sessions].map(([hash, s]) => ({
      hash,
      csrf: s.csrf,
      expires: s.expires,
      remember: s.remember,
    }));
    try {
      writeFileSync(file + '.tmp', JSON.stringify({ credential, sessions: saved }), { mode: 0o600 });
      renameSync(file + '.tmp', file);
    } catch (error) {
      console.error('Sessions could not be saved:', error.message);
    }
  }

  const cookie = (id, age) =>
    `${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${age}${secure ? '; Secure' : ''}`;

  function checkLimit(req) {
    const now = Date.now(),
      client = clientAddress(req);
    allFailures = allFailures.filter(t => t > now - window);
    for (const [key, times] of failures) {
      const recent = times.filter(t => t > now - window);
      if (recent.length) failures.set(key, recent);
      else failures.delete(key);
    }
    if ((failures.get(client)?.length || 0) >= 10 || allFailures.length >= 100)
      throw fault(429, 'För många inloggningsförsök. Försök om 15 minuter.');
    return client;
  }
  function recordFailure(client) {
    const now = Date.now();
    if (failures.size >= 10000 && !failures.has(client)) failures.delete(failures.keys().next().value);
    failures.set(client, [...(failures.get(client) || []), now]);
    allFailures.push(now);
  }
  const digest = value => createHmac('sha256', salt).update(value).digest();
  const sameName = value =>
    typeof value === 'string' &&
    value.length <= 64 &&
    timingSafeEqual(digest(value.trim().toLowerCase()), digest(username.toLowerCase()));

  function login(req, res, body) {
    const client = checkLimit(req);
    // Both checks always run, so a wrong name and a wrong password take the same time.
    const nameOk = sameName(body.username);
    const passwordOk =
      typeof body.password === 'string' &&
      body.password.length <= 512 &&
      timingSafeEqual(scryptSync(body.password, salt, 64), Buffer.from(hash, 'hex'));
    if (!nameOk || !passwordOk) {
      recordFailure(client);
      throw fault(401, 'Fel användarnamn eller lösenord.');
    }
    failures.delete(client);
    return startSession(res, body.remember === true);
  }

  async function passkeyLogin(req, res, verify, remember = false) {
    const client = checkLimit(req);
    if (!(await verify())) {
      recordFailure(client);
      throw fault(401, 'Passkeyn kunde inte verifieras.');
    }
    failures.delete(client);
    return startSession(res, remember === true);
  }

  function startSession(res, remember = false) {
    const now = Date.now();
    for (const [key, s] of sessions) if (s.expires < now) sessions.delete(key);
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
    const id = randomBytes(32).toString('hex'),
      csrf = randomBytes(32).toString('hex'),
      seconds = remember ? rememberDays * 86400 : sessionHours * 3600;
    sessions.set(hashId(id), { csrf, expires: now + seconds * 1000, remember });
    persist();
    res.setHeader('Set-Cookie', cookie(id, seconds));
    return { csrf, remember, expires: new Date(now + seconds * 1000).toISOString() };
  }

  function authenticate(req) {
    const prefix = COOKIE + '=';
    const id = (req.headers.cookie || '')
      .split(';')
      .map(v => v.trim())
      .find(v => v.startsWith(prefix))
      ?.slice(prefix.length);
    const key = id && hashId(id),
      session = key && sessions.get(key);
    if (!session || session.expires < Date.now()) {
      if (session) {
        sessions.delete(key);
        persist();
      }
      throw fault(401, 'Logga in igen.');
    }
    return { id, session };
  }

  function logout(res, id) {
    sessions.delete(hashId(id));
    persist();
    res.setHeader('Set-Cookie', cookie('', 0));
  }

  return { login, passkeyLogin, authenticate, logout };
}

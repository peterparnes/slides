/**
 * OAuth 2.1 for the MCP connection, so Claude (claude.ai, the Claude apps and Claude Code) and
 * ChatGPT can search Peter's slides on the owner's behalf. The app registers itself (RFC 7591), sends the owner to
 * the web app to sign in as usual and approve the connection, and gets a short-lived access token and
 * a refresh token (authorization code with PKCE S256). The server's metadata is published as in
 * RFC 8414 and RFC 9728.
 *
 * Only Claude's and ChatGPT's own callback addresses and loopback addresses (Claude Code on a computer) may be
 * registered, so a code can never be sent to another website. Tokens are stored as hashes, belong
 * to one grant, and stop working when the grant is revoked in admin, when the password or user
 * name changes, after a restore, or when two-step verification is turned on or off.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fault } from './http.mjs';

const hash = value => createHash('sha256').update(String(value)).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 60;
const PENDING_MINUTES = 10;
// Registrations nobody has approved: few, and forgotten after an hour (a sign-in waits ten minutes
// for approval), so they cannot crowd out new ones. Approved clients are not counted: each needed
// the owner's approval.
const MAX_UNAPPROVED = 50;
const UNAPPROVED_MINUTES = 60;
// Unapproved registrations from one address within the hour, so one source cannot fill the quota
// for everyone else.
const MAX_UNAPPROVED_PER_SOURCE = 10;
export const MCP_PATH = '/api/mcp';

// Where a registered client may send the owner back: Claude's or ChatGPT's callback, or a loopback
// address on the owner's own computer (Claude Code and Claude Desktop listen there during sign-in).
export function allowedRedirect(uri) {
  let url;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash) return false;
  return appName(url) !== null;
}

// Which app a callback address belongs to, as shown to the owner before approving; null when the
// address is not one that may be registered.
export function appName(url) {
  const { protocol, hostname, pathname, port } = url;
  if (protocol === 'https:' && !port) {
    if (['claude.ai', 'claude.com'].includes(hostname) && pathname === '/api/mcp/auth_callback')
      return 'Claude';
    // ChatGPT uses one address, or one per connector when it cannot check the issuer (RFC 9207).
    if (
      hostname === 'chatgpt.com' &&
      (pathname === '/connector_platform_oauth_redirect' ||
        /^\/connector\/oauth\/[A-Za-z0-9_-]{1,200}$/.test(pathname))
    )
      return 'ChatGPT';
  }
  if (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname))
    return 'program på datorn';
  return null;
}

// Apps whose client ID may be the address of a published description of themselves (Client ID
// Metadata Documents, as Claude and ChatGPT offer). Only these are fetched, so the server never
// requests an address someone else chose.
const CIMD_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com', 'openai.com'];
export const cimdAddress = id => {
  let url;
  try {
    url = new URL(id);
  } catch {
    return null;
  }
  const allowed =
    url.protocol === 'https:' &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.hash &&
    url.pathname !== '/' &&
    CIMD_HOSTS.some(host => url.hostname === host || url.hostname.endsWith('.' + host));
  return allowed ? url : null;
};

// Whether a sign-in may be sent back to `requested` for a client that registered `registered`.
// Web addresses must match exactly. A program on the owner's computer (Claude Code) listens on a
// free port it picks at sign-in, so for loopback addresses only the port may differ (RFC 8252).
export function redirectMatches(registered, requested) {
  if (registered === requested) return true;
  let a, b;
  try {
    a = new URL(registered);
    b = new URL(requested);
  } catch {
    return false;
  }
  const loopback = url =>
    url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return (
    loopback(a) &&
    loopback(b) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search &&
    !b.username &&
    !b.password &&
    !b.hash
  );
}

// A published client description is small; reading stops past this many bytes.
const MAX_DOCUMENT_BYTES = 65536;
// At most this many descriptions are fetched at the same time.
const MAX_FETCHES = 4;

// The body of a response, or null once it passes `limit` bytes; never more is read.
async function readLimited(response, limit) {
  if (Number(response.headers?.get?.('content-length')) > limit) {
    await response.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    return Buffer.byteLength(text) <= limit ? text : null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function oauthStore(db, { origin, credential, now = Date.now, fetchImpl = fetch }) {
  db.exec(`CREATE TABLE IF NOT EXISTS oauth_clients(id TEXT PRIMARY KEY, name TEXT NOT NULL,
      redirect_uris TEXT NOT NULL, created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_grants(id TEXT PRIMARY KEY, client_id TEXT NOT NULL,
      client_name TEXT NOT NULL, credential TEXT NOT NULL, created TEXT NOT NULL, last_used TEXT);
    CREATE TABLE IF NOT EXISTS oauth_tokens(hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL,
      kind TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_client_sources(client_id TEXT PRIMARY KEY, source TEXT NOT NULL);`);
  // Where each registration came from (a table of its own, so older backups still match), so the
  // quota per address survives a restart.
  const resource = origin + MCP_PATH;
  const iso = () => new Date(now()).toISOString();
  // Sign-ins waiting for the owner's approval, and codes waiting to be exchanged; both short-lived.
  const pending = new Map(),
    codes = new Map();
  // Counts revocations of everything, so a sign-in started before one cannot finish after it.
  let epoch = 0;
  const sweep = () => {
    for (const map of [pending, codes])
      for (const [key, value] of map) if (value.expires < now()) map.delete(key);
    db.prepare('DELETE FROM oauth_tokens WHERE expires < ?').run(now());
    // A grant without tokens left can no longer be used; it is removed with them.
    db.prepare('DELETE FROM oauth_grants WHERE id NOT IN (SELECT grant_id FROM oauth_tokens)').run();
  };

  const metadata = {
    protectedResource: () => ({
      resource,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      resource_name: 'Slides',
    }),
    authorizationServer: () => ({
      issuer: origin,
      // The answer to a sign-in names this server (RFC 9207), which ChatGPT looks for.
      authorization_response_iss_parameter_supported: true,
      authorization_endpoint: `${origin}/api/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    }),
  };

  // RFC 7591: public clients only (no secret), with redirect addresses from the allowed list.
  function register(body, caller = '') {
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(u => typeof u === 'string'))
      throw oauthError(400, 'invalid_redirect_uri', 'redirect_uris saknas.');
    if (!uris.every(allowedRedirect))
      throw oauthError(
        400,
        'invalid_redirect_uri',
        'Bara Claudes och ChatGPT:s egna adresser kan kopplas hit.',
      );
    // The app is named by where it may send the owner back, never by the name it gives itself, so
    // one app cannot pass itself off as another on the approval page.
    const apps = new Set(uris.map(u => appName(new URL(u))));
    if (apps.size > 1) throw oauthError(400, 'invalid_redirect_uri', 'Adresserna hör till olika appar.');
    const [name] = apps;
    sweep();
    // Registrations nobody approved within an hour are forgotten, so the table cannot grow; one
    // a sign-in is still under way for is kept until that sign-in has run out.
    const unapproved = 'id NOT IN (SELECT client_id FROM oauth_grants)';
    const inUse = new Set([...pending.values(), ...codes.values()].map(p => p.clientId));
    const old = db
      .prepare(`SELECT id FROM oauth_clients WHERE created < ? AND ${unapproved}`)
      .all(new Date(now() - UNAPPROVED_MINUTES * 60000).toISOString());
    for (const { id } of old) if (!inUse.has(id)) db.prepare('DELETE FROM oauth_clients WHERE id=?').run(id);
    db.exec('DELETE FROM oauth_client_sources WHERE client_id NOT IN (SELECT id FROM oauth_clients)');
    // Both quotas count only registrations still waiting for approval, kept in the database.
    const waiting = (where = '', ...args) =>
      db.prepare(`SELECT COUNT(*) AS n FROM oauth_clients WHERE ${unapproved}${where}`).get(...args).n;
    const fromCaller = ' AND id IN (SELECT client_id FROM oauth_client_sources WHERE source=?)';
    if (waiting() >= MAX_UNAPPROVED || (caller && waiting(fromCaller, caller) >= MAX_UNAPPROVED_PER_SOURCE))
      throw oauthError(429, 'temporarily_unavailable', 'För många registreringar. Försök igen om en timme.');
    const id = token();
    db.prepare('INSERT INTO oauth_clients(id,name,redirect_uris,created) VALUES(?,?,?,?)').run(
      id,
      name,
      JSON.stringify(uris),
      iso(),
    );
    if (caller) db.prepare('INSERT INTO oauth_client_sources(client_id,source) VALUES(?,?)').run(id, caller);
    return {
      client_id: id,
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  // Published client descriptions, fetched at most once an hour per client ID. The ID is kept
  // exactly as the client sent it: it is what the description must name and what the code and
  // tokens are bound to, while the fetch uses its normalised address. Accepted and refused
  // descriptions are cached apart, so failed lookups never push out one that works. Sign-ins
  // asking for the same ID at the same time share one fetch, and only a few run at once.
  const accepted = new Map(),
    refused = new Map(),
    fetching = new Map();
  const remember = (cache, id, entry) => {
    cache.delete(id);
    cache.set(id, entry);
    while (cache.size > 20) cache.delete(cache.keys().next().value);
  };
  // How many new fetches each caller (the address a sign-in comes from) has running: one each, so
  // a few callers cannot hold every fetch and keep others from signing in.
  const callers = new Map();
  function described(id, url, caller = '') {
    for (const cache of [accepted, refused]) {
      const cached = cache.get(id);
      if (cached && cached.expires > now()) return Promise.resolve(cached.client);
    }
    const running = fetching.get(id);
    if (running) return running;
    if (fetching.size >= MAX_FETCHES || callers.has(caller))
      throw fault(503, 'Många inloggningar samtidigt. Försök igen om en stund.');
    callers.set(caller, true);
    const task = fetchDescription(id, url).finally(() => {
      fetching.delete(id);
      callers.delete(caller);
    });
    fetching.set(id, task);
    return task;
  }
  const unavailable = () =>
    fault(503, 'Appens beskrivning gick inte att hämta just nu. Försök igen om en stund.');
  async function fetchDescription(id, url) {
    let doc;
    try {
      const response = await fetchImpl(url.href, {
        // A redirect is never followed: its status is read like any other answer, so a moved
        // description (301, 308) is refused and remembered as such.
        redirect: 'manual',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      let text = null;
      if (response.ok) text = await readLimited(response, MAX_DOCUMENT_BYTES);
      // An error's or a redirect's body is not read, but cancelled, so the connection is not left open.
      else await response.body?.cancel?.().catch(() => {});
      // A busy or failing server says nothing about the client: try again later, cache nothing.
      if (response.status >= 500 || response.status === 429) throw unavailable();
      doc = text === null ? null : JSON.parse(text);
    } catch (error) {
      // A timeout or a network error is temporary too; a bad description is not.
      if (error.status === 503 || !(error instanceof SyntaxError)) throw error.status ? error : unavailable();
      doc = null;
    }
    // The description must name itself, as the client sent it, and list only addresses that may
    // receive a sign-in.
    const uris = doc?.redirect_uris;
    const valid =
      doc?.client_id === id &&
      Array.isArray(uris) &&
      uris.length > 0 &&
      uris.length <= 10 &&
      uris.every(u => typeof u === 'string' && allowedRedirect(u)) &&
      new Set(uris.map(u => appName(new URL(u)))).size === 1;
    const result = valid
      ? { id, name: appName(new URL(uris[0])), redirect_uris: uris, published: true }
      : null;
    if (result) {
      refused.delete(id);
      remember(accepted, id, { client: result, expires: now() + 3600000 });
    } else remember(refused, id, { client: null, expires: now() + 60000 });
    return result;
  }

  async function client(id, caller) {
    if (typeof id !== 'string') return null;
    const address = cimdAddress(id);
    if (address) return described(id, address, caller);
    const row = db.prepare('SELECT * FROM oauth_clients WHERE id=?').get(id);
    if (!row) return null;
    // A registration nobody approved within the hour is over, even before the next registration
    // clears it away.
    const approved = db.prepare('SELECT 1 FROM oauth_grants WHERE client_id=?').get(id);
    if (!approved && Date.parse(row.created) < now() - UNAPPROVED_MINUTES * 60000) return null;
    return { ...row, redirect_uris: JSON.parse(row.redirect_uris) };
  }

  /**
   * The start of a sign-in. Returns where to send the browser: back to the client with an error
   * when the request can be answered there, or to admin to sign in and approve.
   */
  async function authorize(params, caller = '') {
    sweep();
    const redirect = params.get('redirect_uri');
    const clientId = params.get('client_id') ?? '';
    // A published description is fetched only for a request that could otherwise succeed. One
    // already accepted needs no fetch, and the errors below go back to its own address.
    const known = accepted.get(clientId);
    if (
      cimdAddress(clientId) &&
      !(known && known.expires > now()) &&
      (params.get('response_type') !== 'code' ||
        params.get('code_challenge_method') !== 'S256' ||
        !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') ?? '') ||
        !allowedRedirect(redirect ?? '') ||
        (params.get('resource') && params.get('resource').replace(/\/$/, '') !== resource))
    )
      throw fault(400, 'Ogiltig inloggningsbegäran.');
    // Everything is revoked while a description is being fetched: this sign-in ends with them.
    const startedIn = epoch;
    const c = await client(clientId, caller);
    if (epoch !== startedIn)
      throw fault(409, 'Kopplingarna togs bort under inloggningen. Börja om från appen.');
    // Without a known client and one of its own addresses, nothing is sent anywhere.
    if (!c) throw fault(400, 'Okänd klient. Ta bort kopplingen i appen och lägg till den igen.');
    // Only a published description may name a loopback address without the port the program
    // picks at sign-in; a registered client gets back exactly the addresses it registered.
    const matches = registered =>
      c.published ? redirectMatches(registered, redirect) : registered === redirect;
    if (!redirect || !c.redirect_uris.some(matches)) throw fault(400, 'Okänd återkomstadress.');
    // Every answer sent back names this server (RFC 9207), errors included, so a client that
    // checks the issuer accepts them.
    const back = query => {
      const url = new URL(redirect);
      for (const [k, v] of Object.entries({ ...query, iss: origin }))
        if (v != null) url.searchParams.set(k, v);
      return url.href;
    };
    const state = params.get('state');
    if (params.get('response_type') !== 'code') return back({ error: 'unsupported_response_type', state });
    const challenge = params.get('code_challenge');
    if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge ?? ''))
      return back({ error: 'invalid_request', error_description: 'PKCE med S256 krävs.', state });
    const wanted = params.get('resource');
    if (wanted && wanted.replace(/\/$/, '') !== resource) return back({ error: 'invalid_target', state });
    const id = randomBytes(16).toString('hex');
    pending.set(id, {
      clientId: c.id,
      clientName: c.name,
      redirect,
      challenge,
      state,
      expires: now() + PENDING_MINUTES * 60000,
    });
    return `${origin}/?koppla=${id}`;
  }

  /** What admin shows before the owner approves: who is asking. */
  function request(id) {
    const p = pending.get(String(id));
    if (!p || p.expires < now()) throw fault(404, 'Inloggningen har gått ut. Börja om från appen.');
    const url = new URL(p.redirect);
    return { client: p.clientName, app: appName(url), redirect: url.host };
  }

  /** The owner's answer, from a signed-in admin session. Returns where to send the browser. */
  function decide(id, allow) {
    const p = pending.get(String(id));
    if (!p || p.expires < now()) throw fault(404, 'Inloggningen har gått ut. Börja om från appen.');
    pending.delete(String(id));
    const url = new URL(p.redirect);
    if (p.state != null) url.searchParams.set('state', p.state);
    // RFC 9207: the client can check that the answer comes from this server, also a refusal.
    url.searchParams.set('iss', origin);
    if (!allow) {
      url.searchParams.set('error', 'access_denied');
      return { redirect: url.href };
    }
    const code = token();
    codes.set(hash(code), { ...p, expires: now() + 60000 * 5 });
    url.searchParams.set('code', code);
    return { redirect: url.href };
  }

  function issue(grantId) {
    const access = token(),
      refresh = token();
    const insert = db.prepare('INSERT INTO oauth_tokens(hash,grant_id,kind,expires) VALUES(?,?,?,?)');
    insert.run(hash(access), grantId, 'access', now() + ACCESS_SECONDS * 1000);
    insert.run(hash(refresh), grantId, 'refresh', now() + REFRESH_DAYS * 86400000);
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      scope: 'slides',
    };
  }

  const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  /** The token endpoint, for both the first exchange and later refreshes. */
  function exchange(form) {
    sweep();
    const grantType = form.get('grant_type');
    if (grantType === 'authorization_code') {
      const key = hash(form.get('code') ?? '');
      const c = codes.get(key);
      // A code works once.
      codes.delete(key);
      if (!c || c.expires < now()) throw oauthError(400, 'invalid_grant', 'Koden har gått ut eller använts.');
      if (form.get('client_id') !== c.clientId || form.get('redirect_uri') !== c.redirect)
        throw oauthError(400, 'invalid_grant', 'Koden hör till en annan klient.');
      const verifier = form.get('code_verifier') ?? '';
      if (
        !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
        !same(createHash('sha256').update(verifier).digest('base64url'), c.challenge)
      )
        throw oauthError(400, 'invalid_grant', 'PKCE stämmer inte.');
      const wanted = form.get('resource');
      if (wanted && wanted.replace(/\/$/, '') !== resource)
        throw oauthError(400, 'invalid_target', 'Fel resurs.');
      const grantId = randomBytes(16).toString('hex');
      db.prepare(
        'INSERT INTO oauth_grants(id,client_id,client_name,credential,created) VALUES(?,?,?,?,?)',
      ).run(grantId, c.clientId, c.clientName, credential, iso());
      return issue(grantId);
    }
    if (grantType === 'refresh_token') {
      const key = hash(form.get('refresh_token') ?? '');
      const row = db
        .prepare(
          `SELECT t.grant_id, t.expires, g.client_id, g.credential FROM oauth_tokens t
           JOIN oauth_grants g ON g.id=t.grant_id WHERE t.hash=? AND t.kind='refresh'`,
        )
        .get(key);
      if (!row || row.expires < now() || row.credential !== credential)
        throw oauthError(400, 'invalid_grant', 'Kopplingen har gått ut. Anslut igen.');
      if (form.get('client_id') && form.get('client_id') !== row.client_id)
        throw oauthError(400, 'invalid_grant', 'Fel klient.');
      // Each refresh token works once; a new pair replaces it.
      db.prepare('DELETE FROM oauth_tokens WHERE hash=?').run(key);
      return issue(row.grant_id);
    }
    throw oauthError(400, 'unsupported_grant_type', 'Okänd grant_type.');
  }

  /** The grant behind a bearer token, or null. */
  function verify(header) {
    const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header ?? '');
    if (!match) return null;
    const row = db
      .prepare(
        `SELECT g.id, g.client_name, g.credential, g.last_used, t.expires FROM oauth_tokens t
         JOIN oauth_grants g ON g.id=t.grant_id WHERE t.hash=? AND t.kind='access'`,
      )
      .get(hash(match[1]));
    if (!row || row.expires < now() || row.credential !== credential) return null;
    // Remembered at most once a minute, for admin's list.
    if (!row.last_used || Date.parse(row.last_used) < now() - 60000)
      db.prepare('UPDATE oauth_grants SET last_used=? WHERE id=?').run(iso(), row.id);
    return { grant: row.id, client: row.client_name };
  }

  /** Whether a connection still exists (not revoked, and made with the current password). */
  function alive(id) {
    return !!db.prepare('SELECT 1 FROM oauth_grants WHERE id=? AND credential=?').get(String(id), credential);
  }

  /** The connections shown in admin. */
  function list() {
    sweep();
    return db
      .prepare(
        'SELECT id, client_name AS client, created, last_used AS lastUsed FROM oauth_grants WHERE credential=? ORDER BY created DESC',
      )
      .all(credential);
  }

  /** Ends one connection, or every one without an id. */
  function revoke(id) {
    if (id === undefined) {
      epoch++;
      db.exec('DELETE FROM oauth_tokens; DELETE FROM oauth_grants;');
      pending.clear();
      codes.clear();
    } else {
      db.prepare('DELETE FROM oauth_tokens WHERE grant_id=?').run(String(id));
      db.prepare('DELETE FROM oauth_grants WHERE id=?').run(String(id));
    }
    return list();
  }

  return { resource, metadata, register, authorize, request, decide, exchange, verify, alive, list, revoke };
}

export const oauthError = (status, error, description) =>
  Object.assign(new Error(description), { status, oauth: { error, error_description: description } });

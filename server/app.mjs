import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createAuth, clientAddress, sessionCredential } from './auth.mjs';
import { passkeysStore } from './passkeys.mjs';
import { MCP_PATH, oauthStore } from './oauth.mjs';
import { mcpServer } from './mcp.mjs';
import { createRouter, fault, readBinary, readJson, sendBytes, sendJson } from './http.mjs';
import { openDatabase, slideStore } from './store.mjs';
import { createSync } from './sync.mjs';
import { statistics } from './stats.mjs';
import { basketService } from './basket.mjs';
import { googleClient } from './google.mjs';

/**
 * The slides service behind Apache: login, the index of slides, their pictures, the basket, the
 * nightly sync from Drive and the MCP connection. Everything under /api except login, the one-time
 * picture addresses for Google and the OAuth endpoints needs a session.
 */
export function createApp({
  dbPath,
  imageDir,
  passwordHash,
  username = 'admin',
  origin,
  secure = true,
  google = null,
  googleConfig = null,
  syncYears = 0,
  syncHour = 3,
  schedule = true,
  render,
}) {
  if (!origin) throw Error('Set PUBLIC_ORIGIN');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(imageDir, { recursive: true });
  const db = openDatabase(dbPath);
  const store = slideStore(db);
  const auth = createAuth({
    passwordHash,
    username,
    secure,
    directory: dbPath === ':memory:' ? null : dirname(dbPath),
  });
  const passkeys = passkeysStore(db, { origin, username });
  const oauth = oauthStore(db, { origin, credential: sessionCredential(passwordHash, username) });
  const gclient = google || (googleConfig ? googleClient(googleConfig) : null);
  const sync = createSync({
    store,
    google: gclient,
    imageDir,
    years: syncYears,
    hour: syncHour,
    render,
    backupDir: dbPath === ':memory:' ? null : join(dirname(dbPath), 'backups'),
  });
  const basket = basketService({ store, google: gclient, imageDir, origin });
  const mcp = mcpServer({ store, sync, basket, imageDir });
  const resourceMetadata = `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;

  const imageHeaders = { 'Cache-Control': 'private, max-age=86400' };
  async function sendImage(res, id, size) {
    const row = store.get(id);
    if (!row?.image) throw fault(404, 'Bilden finns inte.');
    const bytes = await readFile(join(imageDir, row.image + (size === 'l' ? '-l.webp' : '-s.webp'))).catch(
      () => null,
    );
    if (!bytes) throw fault(404, 'Bilden finns inte.');
    sendBytes(res, 'image/webp', bytes, imageHeaders);
  }

  const num = v => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw fault(400, 'Ogiltigt id.');
    return n;
  };

  const router = createRouter([
    {
      method: 'POST',
      path: '/api/login',
      login: true,
      handler: ({ req, res, body, send }) => send(200, auth.login(req, res, body)),
    },
    {
      method: 'POST',
      path: '/api/login/passkey/options',
      login: true,
      handler: async ({ send }) => send(200, await passkeys.authenticationOptions()),
    },
    {
      method: 'POST',
      path: '/api/login/passkey',
      login: true,
      handler: async ({ req, res, body, send }) =>
        send(
          200,
          await auth.passkeyLogin(req, res, () => passkeys.authenticate(body), body.remember === true),
        ),
    },
    {
      method: 'GET',
      path: '/api/session',
      handler: ({ session, send }) => send(200, { csrf: session.csrf, user: username }),
    },
    {
      method: 'POST',
      path: '/api/logout',
      handler: ({ res, sessionId, send }) => {
        auth.logout(res, sessionId);
        send(200, { ok: true });
      },
    },
    { method: 'GET', path: '/api/passkeys', handler: ({ send }) => send(200, { passkeys: passkeys.list() }) },
    {
      method: 'POST',
      path: '/api/passkeys/options',
      handler: async ({ session, send }) => send(200, await passkeys.registrationOptions(session)),
    },
    {
      method: 'POST',
      path: '/api/passkeys',
      handler: async ({ session, body, send }) =>
        send(201, { passkeys: await passkeys.register(session, body) }),
    },
    {
      method: 'POST',
      path: '/api/passkeys/remove',
      handler: ({ body, send }) => send(200, { passkeys: passkeys.remove(body.id) }),
    },

    {
      method: 'GET',
      path: '/api/slides',
      handler: ({ url, send }) => {
        const p = url.searchParams;
        send(
          200,
          store.search({
            q: p.get('q') || '',
            lang: p.get('lang') || '',
            presentation: p.get('presentation') || '',
            fromYear: p.get('from') || null,
            toYear: p.get('to') || null,
            grouped: p.get('grouped') !== '0',
            offset: p.get('offset') || 0,
            limit: p.get('limit') || 120,
          }),
        );
      },
    },
    {
      method: 'GET',
      path: /^\/api\/slides\/(\d+)$/,
      handler: ({ params, send }) => send(200, store.detail(num(params[0]))),
    },
    {
      method: 'GET',
      path: /^\/api\/slides\/(\d+)\/versions$/,
      handler: ({ params, send }) => send(200, { versions: store.group(num(params[0])) }),
    },
    {
      method: 'POST',
      path: /^\/api\/slides\/(\d+)\/language$/,
      handler: ({ params, body, send }) => send(200, store.setLanguage(num(params[0]), body.lang || '')),
    },
    {
      method: 'GET',
      path: /^\/api\/images\/(\d+)-(s|l)\.webp$/,
      handler: ({ res, params }) => sendImage(res, num(params[0]), params[1]),
    },
    {
      method: 'GET',
      path: '/api/presentations',
      handler: ({ send }) =>
        send(200, { presentations: store.presentations(), languages: store.languageCounts() }),
    },
    { method: 'GET', path: '/api/stats', handler: ({ send }) => send(200, statistics(db)) },
    { method: 'GET', path: '/api/sync', handler: ({ send }) => send(200, sync.status()) },
    {
      method: 'POST',
      path: '/api/sync',
      handler: ({ body, send }) => send(202, sync.start({ full: body.full === true })),
    },
    {
      method: 'POST',
      path: '/api/basket',
      handler: async ({ body, send }) => send(201, await basket.create(body)),
    },

    {
      method: 'GET',
      path: '/api/oauth/request',
      handler: ({ url, send }) => send(200, oauth.request(url.searchParams.get('id'))),
    },
    {
      method: 'POST',
      path: '/api/oauth/decide',
      handler: ({ body, send }) => send(200, oauth.decide(body.id, body.allow === true)),
    },
    {
      method: 'GET',
      path: '/api/oauth/connections',
      handler: ({ send }) => send(200, { connections: oauth.list() }),
    },
    {
      method: 'POST',
      path: '/api/oauth/revoke',
      handler: ({ body, send }) => send(200, { connections: oauth.revoke(body.id) }),
    },
  ]);

  // OAuth for the MCP connection, the connection itself and the one-time picture addresses.
  async function handleOpen(ctx) {
    const { req, res, path, url, send } = ctx;
    const oauthReply = (status, data) => {
      res.setHeader('Pragma', 'no-cache');
      send(status, data);
    };
    if (req.method === 'GET' && /^\/\.well-known\/oauth-protected-resource(\/api\/mcp)?$/.test(path))
      return (send(200, oauth.metadata.protectedResource()), true);
    if (req.method === 'GET' && /^\/\.well-known\/oauth-authorization-server(\/api\/mcp)?$/.test(path))
      return (send(200, oauth.metadata.authorizationServer()), true);
    if (path === '/api/oauth/register' && req.method === 'POST') {
      try {
        oauthReply(201, oauth.register(await readJson(req, 16384), clientAddress(req)));
      } catch (error) {
        if (!error.oauth && !error.status) throw error;
        oauthReply(
          error.status,
          error.oauth ?? { error: 'invalid_client_metadata', error_description: error.message },
        );
      }
      return true;
    }
    if (path === '/api/oauth/authorize' && req.method === 'GET') {
      res.writeHead(302, {
        Location: await oauth.authorize(url.searchParams, clientAddress(req)),
        'Cache-Control': 'no-store',
      });
      res.end();
      return true;
    }
    if (path === '/api/oauth/token' && req.method === 'POST') {
      try {
        if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))
          throw Object.assign(Error('Formulärdata krävs.'), {
            status: 400,
            oauth: { error: 'invalid_request' },
          });
        const form = new URLSearchParams(
          (await readBinary(req, 16384, 'För stor begäran.')).toString('utf8'),
        );
        oauthReply(200, oauth.exchange(form));
      } catch (error) {
        if (!error.oauth) throw error;
        oauthReply(error.status, error.oauth);
      }
      return true;
    }
    // For install.sh and the Dashboard: the service is up and the database answers. Says nothing
    // about the slides, so it needs no login.
    if (path === '/api/health' && req.method === 'GET') {
      db.prepare('SELECT 1').get();
      send(200, { ok: true, service: 'slides', syncing: sync.status().running });
      return true;
    }
    const shared = /^\/api\/share\/([a-f0-9]{48})\.png$/.exec(path);
    if (shared && req.method === 'GET') {
      const png = await basket.sharedImage(shared[1]);
      if (!png) throw fault(404, 'Finns inte.');
      sendBytes(res, 'image/png', png);
      return true;
    }
    if (path !== MCP_PATH) return false;
    const from = req.headers.origin;
    if (from && ![origin, 'https://claude.ai', 'https://claude.com', 'https://chatgpt.com'].includes(from))
      throw fault(403, 'Otillåten begäran.');
    const grant = oauth.verify(req.headers.authorization);
    if (!grant) {
      res.writeHead(401, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer resource_metadata="${resourceMetadata}"`,
      });
      res.end(JSON.stringify({ error: 'Logga in via Claude igen.' }));
      return true;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST', 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    let message;
    try {
      message = JSON.parse((await readBinary(req, 262144, 'För stor begäran.')).toString('utf8'));
    } catch (error) {
      if (error.status) throw error;
      return (
        send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Ogiltig JSON.' } }),
        true
      );
    }
    const answer = await mcp.handle(message, { grant: grant.grant });
    if (!answer) {
      res.writeHead(202, { 'Cache-Control': 'no-store' });
      res.end();
    } else send(200, answer);
    return true;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const ctx = { req, res, url, path, send: (status, data) => sendJson(res, status, data) };
    if (await handleOpen(ctx)) return;
    if (!path.startsWith('/api/')) return ctx.send(404, { error: 'Finns inte.' });
    const found = router.find(req.method, path);
    const route = found[0]?.route;
    const mutating = req.method !== 'GET';
    if (
      mutating &&
      (req.headers.origin !== origin || !req.headers['content-type']?.startsWith('application/json'))
    )
      throw fault(403, 'Otillåten begäran.');
    ctx.body = mutating ? await readJson(req) : {};
    ctx.params = found[0]?.params ?? [];
    if (route?.login) return await route.handler(ctx);
    const { id, session } = auth.authenticate(req);
    ctx.sessionId = id;
    ctx.session = session;
    if (mutating && req.headers['x-csrf-token'] !== session.csrf)
      throw fault(403, 'Ladda om sidan och försök igen.');
    if (!route) return ctx.send(404, { error: 'Finns inte.' });
    return await route.handler(ctx);
  }

  const server = createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      if (res.headersSent) return res.end();
      sendJson(res, e.status || 500, { error: e.status ? e.message : 'Något gick fel. Försök igen.' });
      if (!e.status) console.error(e);
    }
  });
  server.headersTimeout = 10000;
  if (schedule) server.once('listening', () => sync.schedule());
  server.on('close', () => {
    sync.stop();
    const task = sync.wait();
    if (task) task.finally(() => db.close());
    else db.close();
  });
  return Object.assign(server, { store, sync, basket, mcp, oauth });
}

// Small HTTP helpers shared by the catalog routes.
export const fault = (status, message) => Object.assign(new Error(message), { status });

export function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

export function sendBytes(res, type, bytes, headers = {}) {
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(bytes);
}

export async function readJson(req, limit = 65536) {
  // The bytes are decoded once, at the end: a body arrives in pieces (Apache forwards 8 kB at a
  // time), and a piece may end in the middle of a letter such as å, ä or ö.
  const raw = (await readBinary(req, limit, 'För stor begäran.')).toString('utf8');
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw fault(400, 'Ogiltig begäran.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fault(400, 'Ogiltig begäran.');
  return body;
}

export async function readBinary(req, limit, message) {
  if (Number(req.headers['content-length']) > limit) throw fault(413, message);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw fault(413, message);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Routes are plain objects:
 *   { method, path: string | RegExp, handler(ctx), public?: boolean | (ctx => boolean),
 *     login?: true, body?: 'binary' }
 * Regex capture groups are passed to the handler as ctx.params.
 */
export function createRouter(routes) {
  const matches = (route, method, path) => {
    if (route.method !== method) return null;
    if (typeof route.path === 'string') return route.path === path ? [] : null;
    return path.match(route.path)?.slice(1) ?? null;
  };
  return {
    // Every route that matches, in declaration order, with its captured parameters.
    find(method, path) {
      const found = [];
      for (const route of routes) {
        const params = matches(route, method, path);
        if (params) found.push({ route, params });
      }
      return found;
    },
  };
}

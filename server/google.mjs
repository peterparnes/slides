// Google Drive and Slides over plain REST with a refresh token from google-auth.mjs.
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const SLIDES = 'https://slides.googleapis.com/v1';
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  // Creating a new presentation from the basket.
  'https://www.googleapis.com/auth/presentations',
].join(' ');
export const PRESENTATION_MIME = 'application/vnd.google-apps.presentation';

export function googleConfig(env) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim(),
    clientSecret = env.GOOGLE_CLIENT_SECRET?.trim(),
    refreshToken = env.GOOGLE_REFRESH_TOKEN?.trim();
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

export function googleClient(config, fetchImpl = fetch, { thumbnailGap = 1500, retryScale = 1 } = {}) {
  let cached = null;
  async function token() {
    if (cached && cached.expires > Date.now() + 60_000) return cached.value;
    const response = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: config.refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token)
      throw Error(
        data.error === 'invalid_grant'
          ? 'Google-inloggningen har gått ut eller återkallats. Kör google-auth.mjs igen.'
          : `Kunde inte logga in hos Google (${data.error || response.status}).`,
      );
    cached = { value: data.access_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
    return cached.value;
  }

  // Drive answers 403 (not 429) when a quota per minute is used up; those are waited out too.
  const RATE_REASONS = ['rateLimitExceeded', 'userRateLimitExceeded', 'RESOURCE_EXHAUSTED'];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // The sync listens here to show in the web app when Google makes it wait.
  const hooks = { onWait: null };

  async function call(url, { method = 'GET', body, raw = false, timeout = 60000 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${await token()}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
      });
      if (response.ok) return raw ? Buffer.from(await response.arrayBuffer()) : response.json();
      const data = await response.json().catch(() => ({}));
      const reason = data.error?.errors?.[0]?.reason || data.error?.status || '';
      const quota = response.status === 429 || (response.status === 403 && RATE_REASONS.includes(reason));
      // Quotas are counted per minute: wait up to a minute and try again. Server errors: shorter.
      if ((quota || response.status >= 500) && attempt < 5) {
        const after = Number(response.headers.get('retry-after'));
        const ms =
          after > 0 ? after * 1000 : quota ? Math.min(60000, 5000 * 2 ** attempt) : 2000 * 2 ** attempt;
        console.log(
          `Google ${response.status} ${reason || ''}: väntar ${Math.round(ms / 1000)} s (${attempt + 1}/5)`,
        );
        hooks.onWait?.({ ms, status: response.status, reason, attempt: attempt + 1, quota });
        try {
          await wait(ms * retryScale);
        } finally {
          hooks.onWait?.(null);
        }
        continue;
      }
      const error = Error(data.error?.message || `Google svarade ${response.status}`);
      error.status = response.status;
      error.reason = reason;
      throw error;
    }
  }

  // Slide pictures from the Slides API count against a small quota per minute: space them out.
  let lastThumbnail = 0;
  async function paced() {
    const gap = thumbnailGap - (Date.now() - lastThumbnail);
    if (gap > 0) await wait(gap);
    lastThumbnail = Date.now();
  }

  return {
    hooks,
    /** The presentations the account owns; with `since` (an ISO time) only those changed after it. */
    async listPresentations(since = null) {
      const q = [
        `mimeType='${PRESENTATION_MIME}'`,
        `'me' in owners`,
        'trashed=false',
        ...(since ? [`modifiedTime > '${since}'`] : []),
      ].join(' and ');
      const files = [];
      let pageToken = '';
      do {
        const params = new URLSearchParams({
          q,
          pageSize: '100',
          orderBy: 'modifiedTime desc',
          fields: 'nextPageToken,files(id,name,createdTime,modifiedTime,version,webViewLink)',
          ...(pageToken ? { pageToken } : {}),
        });
        const data = await call(`${DRIVE}/files?${params}`);
        files.push(...(data.files || []));
        pageToken = data.nextPageToken || '';
      } while (pageToken);
      return files;
    },
    getPresentation: id => call(`${SLIDES}/presentations/${encodeURIComponent(id)}`),
    /** The whole presentation as PDF. Drive refuses exports over 10 MB (exportSizeLimitExceeded). */
    exportPdf: id =>
      call(`${DRIVE}/files/${encodeURIComponent(id)}/export?mimeType=application%2Fpdf`, {
        raw: true,
        timeout: 180000,
      }),
    /** One slide as PNG, about 1600 px wide. Slower: Google allows few of these a minute. */
    async thumbnail(presentationId, pageId) {
      await paced();
      const data = await call(
        `${SLIDES}/presentations/${encodeURIComponent(presentationId)}/pages/${encodeURIComponent(pageId)}/thumbnail?thumbnailProperties.thumbnailSize=LARGE&thumbnailProperties.mimeType=PNG`,
      );
      const response = await fetchImpl(data.contentUrl, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw Error(`Miniatyren kunde inte hämtas (${response.status}).`);
      return Buffer.from(await response.arrayBuffer());
    },
    createPresentation: title => call(`${SLIDES}/presentations`, { method: 'POST', body: { title } }),
    batchUpdate: (id, requests) =>
      call(`${SLIDES}/presentations/${encodeURIComponent(id)}:batchUpdate`, {
        method: 'POST',
        body: { requests },
        timeout: 180000,
      }),
  };
}

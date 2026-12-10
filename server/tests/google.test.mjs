import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleClient } from '../google.mjs';

// A fetch stand-in: the token call always works; API calls answer from `replies` in order.
function fakeFetch(replies) {
  const seen = [];
  const fn = async (url, options) => {
    if (url.startsWith('https://oauth2.googleapis.com/token'))
      return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
    seen.push(url);
    const [status, body] = replies.shift();
    return new Response(JSON.stringify(body), { status });
  };
  fn.seen = seen;
  return fn;
}
const config = { clientId: 'c', clientSecret: 's', refreshToken: 'r' };
const rate = reason => [403, { error: { message: 'Rate Limit Exceeded', errors: [{ reason }] } }];

test('Drive quota answers (403 rate limit and 429) are waited out and retried', async () => {
  const fetch = fakeFetch([rate('userRateLimitExceeded'), [429, {}], [200, { slides: [] }]]);
  const google = googleClient(config, fetch, { retryScale: 0 });
  assert.deepEqual(await google.getPresentation('p'), { slides: [] });
  assert.equal(fetch.seen.length, 3);
});

test('other 403 errors are not retried and keep their reason', async () => {
  const fetch = fakeFetch([
    [403, { error: { message: 'too large', errors: [{ reason: 'exportSizeLimitExceeded' }] } }],
  ]);
  const google = googleClient(config, fetch, { retryScale: 0 });
  await assert.rejects(
    google.exportPdf('p'),
    e => e.reason === 'exportSizeLimitExceeded' && e.status === 403,
  );
  assert.equal(fetch.seen.length, 1);
});

test('gives up after five waits', async () => {
  const fetch = fakeFetch(Array.from({ length: 6 }, () => rate('rateLimitExceeded')));
  const google = googleClient(config, fetch, { retryScale: 0 });
  await assert.rejects(google.getPresentation('p'), e => e.reason === 'rateLimitExceeded');
  assert.equal(fetch.seen.length, 6);
});

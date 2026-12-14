// Connects the slides service to Peter's Google account, once.
//
//   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node server/google-auth.mjs
//
// Opens a Google sign-in on http://127.0.0.1:8765 and prints the lines for /etc/slides.env. Run it
// on a computer with a browser, or on the server through `ssh -L 8765:127.0.0.1:8765 server`.
//
//   node --env-file=/etc/slides.env server/google-auth.mjs --check
//
// lists the presentations the service would read, without changing anything.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { GOOGLE_SCOPES, googleClient, googleConfig } from './google.mjs';

if (process.argv.includes('--check')) {
  const config = googleConfig(process.env);
  if (!config) {
    console.error('Sätt GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET och GOOGLE_REFRESH_TOKEN.');
    process.exit(1);
  }
  const years = Number(process.env.SYNC_YEARS || 0);
  const since = new Date();
  since.setUTCFullYear(since.getUTCFullYear() - years);
  const files = await googleClient(config).listPresentations(years > 0 ? since.toISOString() : null);
  console.log(
    years > 0
      ? `${files.length} presentationer ändrade sedan ${since.toISOString().slice(0, 10)}:`
      : `${files.length} presentationer:`,
  );
  for (const f of files) console.log(`  ${f.modifiedTime.slice(0, 10)}  ${f.name}`);
  process.exit(0);
}

const clientId = process.env.GOOGLE_CLIENT_ID,
  clientSecret = process.env.GOOGLE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error('Sätt GOOGLE_CLIENT_ID och GOOGLE_CLIENT_SECRET (se README.md, "Google-anslutning").');
  process.exit(1);
}
const port = 8765,
  redirect = `http://127.0.0.1:${port}`,
  state = randomBytes(16).toString('hex');
const url =
  'https://accounts.google.com/o/oauth2/v2/auth?' +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: GOOGLE_SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
console.log('Öppna den här adressen och logga in med kontot som äger presentationerna:\n');
console.log(url + '\n');

const code = await new Promise((resolve, reject) => {
  const server = createServer((req, res) => {
    const params = new URL(req.url, redirect).searchParams;
    if (!params.get('code') && !params.get('error')) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Klart. Gå tillbaka till terminalen.');
    server.close();
    if (params.get('state') !== state) reject(Error('Fel state i svaret från Google.'));
    else if (params.get('error')) reject(Error(`Google: ${params.get('error')}`));
    else resolve(params.get('code'));
  });
  server.listen(port, '127.0.0.1');
});

const response = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirect,
    grant_type: 'authorization_code',
  }),
});
const tokens = await response.json();
if (!tokens.refresh_token) {
  console.error('Fick ingen refresh token:', tokens.error_description || tokens.error || 'okänt fel');
  process.exit(1);
}
console.log('\nLägg till i /etc/slides.env och kör install.sh igen (eller sudo systemctl restart slides):\n');
console.log(`GOOGLE_CLIENT_ID=${clientId}`);
console.log(`GOOGLE_CLIENT_SECRET=${clientSecret}`);
console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);

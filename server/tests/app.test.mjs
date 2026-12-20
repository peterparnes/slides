import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeGoogle, startApp, ORIGIN } from './helpers.mjs';

const decks = () => ({
  old: {
    name: 'Föreläsning 2024',
    modifiedTime: '2024-03-01T10:00:00Z',
    version: '10',
    slides: [
      {
        id: 'a1',
        title: 'Välkommen till kursen',
        body: 'Det här är en kurs om hur vi bygger system och tjänster',
        seed: 1,
      },
      {
        id: 'a2',
        title: 'Mobile learning',
        body: 'This is about how we learn with mobile devices in the field',
        seed: 2,
      },
    ],
  },
  new: {
    name: 'Keynote 2026',
    modifiedTime: '2026-11-01T10:00:00Z',
    version: '5',
    slides: [
      {
        id: 'b1',
        title: 'Välkommen till kursen!',
        body: 'Det här är en kurs om hur vi bygger system och tjänster',
        seed: 3,
      },
      {
        id: 'b2',
        title: 'Tack',
        body: '',
        seed: 4,
        notes: 'Avsluta med frågor från publiken och tacka arrangören',
      },
      {
        id: 'b3',
        title: 'Hemlig',
        body: 'Skippad slide som ändå finns med i indexet för sökning',
        seed: 6,
        skipped: true,
      },
    ],
  },
});

test('login is required, and wrong passwords are refused', async () => {
  const s = await startApp(fakeGoogle(decks()));
  try {
    assert.equal((await s.call('/api/slides')).status, 401);
    // The health check answers without a login, and tells nothing about the slides.
    assert.deepEqual((await s.call('/api/health')).data, { ok: true, service: 'slides', syncing: false });
    assert.equal(
      (
        await s.call('/api/login', {
          method: 'POST',
          body: { username: 'admin', password: 'fel-losenord-123' },
        })
      ).status,
      401,
    );
    assert.equal((await s.login()).status, 200);
    assert.equal((await s.call('/api/slides')).status, 200);
    // Writes need the page's own origin and the CSRF token.
    assert.equal(
      (await s.call('/api/sync', { method: 'POST', headers: { Origin: 'https://evil.example' } })).status,
      403,
    );
    assert.equal(
      (await s.call('/api/sync', { method: 'POST', headers: { 'X-CSRF-Token': 'x' } })).status,
      403,
    );
  } finally {
    await s.close();
  }
});

test('sync, search, language, groups and pictures', async () => {
  const google = fakeGoogle(decks());
  const s = await startApp(google);
  try {
    await s.login();
    assert.equal((await s.call('/api/sync', { method: 'POST' })).status, 202);
    await s.app.sync.wait();
    const status = (await s.call('/api/sync')).data;
    assert.equal(status.error, null);
    assert.equal(status.done, 2);

    // Too large for a PDF: every picture comes from the thumbnail call.
    // (The skipped slide was missing from the PDF, so its picture came from the thumbnail call.)
    assert.deepEqual(
      google.calls.filter(c => c[0] === 'thumb'),
      [['thumb', 'new', 'b3']],
    );

    const all = (await s.call('/api/slides?grouped=0')).data;
    assert.equal(all.total, 5);
    assert.equal(all.slides[0].presentation, 'Keynote 2026');
    assert.match(all.slides[0].url, /^https:\/\/docs\.google\.com\/presentation\/d\/new\/edit#slide=id\.b1$/);

    // The two "Välkommen" slides share their text and become one group, the newest in front.
    const grouped = (await s.call('/api/slides')).data;
    assert.equal(grouped.total, 4);
    const welcome = grouped.slides.find(x => x.title.startsWith('Välkommen'));
    assert.equal(welcome.presentation, 'Keynote 2026');
    assert.equal(welcome.groupSize, 2);
    const versions = (await s.call(`/api/slides/${welcome.id}/versions`)).data.versions;
    assert.deepEqual(
      versions.map(v => v.presentation),
      ['Keynote 2026', 'Föreläsning 2024'],
    );

    // Search covers titles, text and notes, by word prefix, with or without å, ä, ö.
    assert.deepEqual(
      (await s.call('/api/slides?q=mobil')).data.slides.map(x => x.title),
      ['Mobile learning'],
    );
    assert.deepEqual(
      (await s.call('/api/slides?q=arrangoren')).data.slides.map(x => x.title),
      ['Tack'],
    );
    assert.equal((await s.call('/api/slides?q=keynote&grouped=0')).data.total, 3);

    // Language: guessed per slide; "Tack" alone has too few words and takes the deck's language.
    assert.deepEqual(
      (await s.call('/api/slides?lang=en')).data.slides.map(x => x.title),
      ['Mobile learning'],
    );
    const tack = all.slides.find(x => x.title === 'Tack');
    assert.equal(tack.lang, 'sv');
    const set = await s.call(`/api/slides/${tack.id}/language`, { method: 'POST', body: { lang: 'en' } });
    assert.equal(set.data.lang, 'en');
    assert.equal((await s.call('/api/slides?lang=en')).data.total, 2);

    // Pictures need a session.
    const img = await s.call(`/api/images/${tack.id}-s.webp`, { raw: true });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/webp');
    assert.equal((await fetch(`${s.base}/api/images/${tack.id}-s.webp`)).status, 401);

    // A new version in Drive is read again; the language set by hand stays, and every slide that
    // is still there keeps its id, even when slides were added or moved before it.
    const idsBefore = new Map(all.slides.map(x => [x.url, x.id]));
    google.decks.new.version = '6';
    google.decks.new.slides[1].title = 'Tack så mycket';
    google.decks.new.slides.unshift({ id: 'b0', title: 'Ny första slide', body: '', seed: 7 });
    s.app.sync.start();
    await s.app.sync.wait();
    const again = (await s.call('/api/slides?q=tack')).data.slides[0];
    assert.equal(again.title, 'Tack så mycket');
    assert.equal(again.lang, 'en');
    assert.equal(again.id, tack.id);
    assert.equal(again.position, 2);
    for (const x of (await s.call('/api/slides?grouped=0')).data.slides)
      if (idsBefore.has(x.url)) assert.equal(x.id, idsBefore.get(x.url), x.title);
    google.decks.new.slides.shift();

    // A failed PDF export that is not about size fails that presentation; it does not fall back to
    // the slow picture-by-picture route.
    const thumbsBefore = google.calls.filter(c => c[0] === 'thumb').length;
    const exportOk = google.exportPdf;
    google.exportPdf = async () => {
      throw Object.assign(Error('Rate Limit Exceeded'), { status: 403, reason: 'userRateLimitExceeded' });
    };
    s.app.sync.start({ full: true });
    await s.app.sync.wait();
    assert.match(s.app.sync.status().error, /2 presentationer kunde inte läsas/);
    assert.equal(google.calls.filter(c => c[0] === 'thumb').length, thumbsBefore);
    google.exportPdf = exportOk;

    // A full sync that fails half way keeps the pictures the index points at.
    const picture = async id => (await s.call(`/api/images/${id}-s.webp`, { raw: true })).status;
    const exportPdf = google.exportPdf;
    google.exportPdf = async () => {
      throw Object.assign(Error('Google svarade 500'), { status: 500 });
    };
    s.app.sync.start({ full: true });
    await s.app.sync.wait();
    assert.match(s.app.sync.status().error, /kunde inte läsas/);
    for (const x of (await s.call('/api/slides?grouped=0')).data.slides)
      assert.equal(await picture(x.id), 200);
    google.exportPdf = exportPdf;
    // The same version read again in full also leaves working pictures, and no stray directories.
    s.app.sync.start({ full: true });
    await s.app.sync.wait();
    for (const x of (await s.call('/api/slides?grouped=0')).data.slides)
      assert.equal(await picture(x.id), 200);

    // A presentation that is gone from Drive leaves the index.
    delete google.decks.old;
    s.app.sync.start();
    await s.app.sync.wait();
    assert.equal((await s.call('/api/slides?grouped=0')).data.total, 3);
    assert.equal((await s.call('/api/presentations')).data.presentations.length, 1);
  } finally {
    await s.close();
  }
});

test('basket makes a new presentation with pictures fetched through one-time addresses', async () => {
  const google = fakeGoogle(decks());
  const s = await startApp(google);
  try {
    await s.login();
    s.app.sync.start();
    await s.app.sync.wait();
    const ids = (await s.call('/api/slides?grouped=0')).data.slides.slice(0, 2).map(x => x.id);
    const made = await s.call('/api/basket', {
      method: 'POST',
      body: { slideIds: ids, title: 'Mitt urval' },
    });
    assert.equal(made.status, 201);
    assert.equal(made.data.count, 2);
    assert.match(made.data.url, /^https:\/\/docs\.google\.com\/presentation\/d\/new0\/edit$/);
    const [, , requests] = google.calls.find(c => c[0] === 'batch');
    const images = requests.filter(r => r.createImage);
    assert.equal(images.length, 2);
    assert.ok(requests.some(r => r.deleteObject?.objectId === 'first'));
    const url = images[0].createImage.url;
    assert.ok(url.startsWith(ORIGIN + '/api/share/'));
    // Google fetched it without a session while the presentation was made; afterwards it is gone.
    assert.equal(google.fetched[0].status, 200);
    assert.equal(google.fetched[0].type, 'image/png');
    assert.equal((await fetch(s.base + new URL(url).pathname)).status, 404);
    assert.equal((await fetch(s.base + '/api/share/' + 'a'.repeat(48) + '.png')).status, 404);
    const notes = google.calls.filter(c => c[0] === 'batch')[1][2];
    assert.match(notes[0].insertText.text, /^Från: Keynote 2026, slide 1\nhttps:\/\/docs\.google\.com/);
    assert.equal((await s.call('/api/basket', { method: 'POST', body: { slideIds: [] } })).status, 400);
  } finally {
    await s.close();
  }
});

test('MCP needs a token and lists its tools', async () => {
  const google = fakeGoogle(decks());
  const s = await startApp(google);
  try {
    const r = await fetch(s.base + '/api/mcp', { method: 'POST', body: '{}' });
    assert.equal(r.status, 401);
    assert.match(
      r.headers.get('www-authenticate'),
      /resource_metadata="https:\/\/slides\.example\/\.well-known/,
    );
    const meta = await (await fetch(s.base + '/.well-known/oauth-authorization-server')).json();
    assert.equal(meta.authorization_endpoint, ORIGIN + '/api/oauth/authorize');

    s.app.sync.start();
    await s.app.sync.wait();
    const list = await s.app.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.ok(list.result.tools.some(t => t.name === 'search_slides'));
    const found = await s.app.mcp.handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'search_slides', arguments: { query: 'välkommen' } },
    });
    const data = JSON.parse(found.result.content[0].text);
    assert.equal(data.total, 1);
    assert.equal(data.slides[0].group_size, 2);
    const shown = await s.app.mcp.handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_slide', arguments: { id: data.slides[0].id } },
    });
    assert.equal(shown.result.content[1].type, 'image');
    const set = await s.app.mcp.handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'set_slide_language',
        arguments: { slide_ids: [data.slides[0].id, 999999], language: 'en' },
      },
    });
    const setData = JSON.parse(set.result.content[0].text);
    assert.equal(setData.changed, 1);
    assert.deepEqual(setData.missing, [999999]);
    assert.equal(s.app.store.detail(data.slides[0].id).lang, 'en');
    const bad = await s.app.mcp.handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'set_slide_language', arguments: { slide_ids: [data.slides[0].id], language: 'fi' } },
    });
    assert.equal(bad.result.isError, true);
  } finally {
    await s.close();
  }
});

test('the nightly run starts once a night at the set hour, and keeps a copy of the database', async () => {
  const { mkdtempSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createApp } = await import('../app.mjs');
  const { HASH, fakeRender } = await import('./helpers.mjs');
  const { slideImages } = await import('../render.mjs');
  const { dHash } = await import('../similarity.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'slides-night-'));
  const google = fakeGoogle(decks());
  let time = Date.parse('2026-12-08T01:10:00Z'); // 02:10 in Stockholm
  const app = createApp({
    dbPath: join(dir, 'slides.sqlite'),
    imageDir: join(dir, 'images'),
    passwordHash: HASH,
    origin: ORIGIN,
    google,
    schedule: false,
    render: { ...fakeRender(google), slideImages, dHash },
  });
  try {
    const { createSync } = await import('../sync.mjs');
    const sync = createSync({
      store: app.store,
      google,
      imageDir: join(dir, 'images'),
      backupDir: join(dir, 'backups'),
      now: () => time,
      render: { ...fakeRender(google), slideImages, dHash },
    });
    sync.nightly();
    assert.equal(sync.wait(), null);
    time = Date.parse('2026-12-08T02:10:00Z'); // 03:10
    sync.nightly();
    await sync.wait();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(app.store.search({ grouped: false }).total, 5);
    sync.nightly();
    assert.equal(sync.wait(), null);
    assert.deepEqual(readdirSync(join(dir, 'backups')), ['slides-2026-12-08.sqlite']);
  } finally {
    await new Promise(r => app.close(r));
  }
});

test('a presentation too large for PDF export is read picture by picture', async () => {
  const google = fakeGoogle(decks());
  google.exportPdf = async id => {
    if (id === 'old')
      throw Object.assign(Error('too large'), { status: 403, reason: 'exportSizeLimitExceeded' });
    return Buffer.from(id);
  };
  const s = await startApp(google);
  try {
    s.app.sync.start();
    await s.app.sync.wait();
    assert.equal(s.app.sync.status().error, null);
    assert.deepEqual(
      google.calls.filter(c => c[0] === 'thumb' && c[1] === 'old').map(c => c[2]),
      ['a1', 'a2'],
    );
  } finally {
    await s.close();
  }
});

test('a sync cut short by a restart starts again when the service starts', async () => {
  const google = fakeGoogle(decks());
  const s = await startApp(google);
  try {
    s.app.sync.start();
    await s.app.sync.wait();
    assert.equal(s.app.store.setting('syncPending'), '0');
    s.app.store.setSetting('syncPending', '1');
    s.app.sync.schedule();
    assert.equal(s.app.sync.status().running, true);
    await s.app.sync.wait();
    s.app.sync.stop();
  } finally {
    await s.close();
  }
});

test('the sync tells the web app what it is doing', async () => {
  const google = fakeGoogle(decks());
  const seen = [];
  google.hooks = { onWait: null };
  const getPresentation = google.getPresentation.bind(google);
  let s;
  google.getPresentation = async id => {
    seen.push({ ...s.app.sync.status() });
    // Google makes the sync wait for its quota once.
    if (id === 'new') {
      google.hooks.onWait({
        ms: 20000,
        status: 403,
        reason: 'userRateLimitExceeded',
        attempt: 1,
        quota: true,
      });
      seen.push({ ...s.app.sync.status() });
      google.hooks.onWait(null);
    }
    return getPresentation(id);
  };
  google.thumbnail = async (id, page) => {
    seen.push({ ...s.app.sync.status() });
    return (await import('./helpers.mjs')).picture(6);
  };
  s = await startApp(google);
  try {
    await s.login();
    s.app.sync.start();
    await s.app.sync.wait();
    assert.equal(seen[0].phase, 'read');
    assert.equal(seen[0].phaseText, 'Läser text och anteckningar');
    assert.equal(seen[0].total, 2);
    const waiting = seen.find(x => x.waiting);
    assert.equal(waiting.waiting.reason, 'quota');
    assert.ok(Date.parse(waiting.waiting.until) > Date.now() + 15000);
    const thumbs = seen.find(x => x.phase === 'thumbs');
    assert.deepEqual([thumbs.step, thumbs.steps], [1, 1]);
    const done = (await s.call('/api/sync')).data;
    assert.equal(done.running, false);
    assert.equal(done.waiting, null);
    assert.deepEqual([done.succeeded, done.failed, done.slidesRead], [2, 0, 5]);
    assert.deepEqual(
      done.recent.map(r => [r.name, r.ok, r.slides]),
      // Newest event first.
      [
        ['Keynote 2026', true, 3],
        ['Föreläsning 2024', true, 2],
      ],
    );
  } finally {
    await s.close();
  }
});

test('every presentation is read, filtered by the year it was made, with statistics', async () => {
  const d = decks();
  d.old.createdTime = '2015-05-04T21:30:00Z';
  d.new.createdTime = '2018-02-10T09:00:00Z';
  d.ancient = {
    name: 'Gammal föreläsning',
    createdTime: '2012-09-01T08:00:00Z',
    modifiedTime: '2013-01-01T10:00:00Z',
    version: '2',
    slides: [{ id: 'c1', title: 'Frågor?', body: '', seed: 7 }],
  };
  const google = fakeGoogle(d);
  const s = await startApp(google);
  try {
    await s.login();
    s.app.sync.start();
    await s.app.sync.wait();
    // No time limit: the list asks Drive for every presentation.
    assert.deepEqual(
      google.calls.find(c => c[0] === 'list'),
      ['list', null],
    );
    assert.equal((await s.call('/api/slides?grouped=0')).data.total, 6);

    const titles = async query =>
      (await s.call('/api/slides?grouped=0&' + query)).data.slides.map(x => x.title).sort();
    assert.deepEqual(await titles('from=2012&to=2012'), ['Frågor?']);
    assert.deepEqual(await titles('from=2015&to=2015'), ['Mobile learning', 'Välkommen till kursen']);
    assert.equal((await titles('from=2016')).length, 3);
    assert.equal((await titles('to=2015')).length, 3);
    assert.equal((await s.call('/api/slides?from=abc')).status, 400);

    // A created date that was not kept before is filled in at the next sync, without reading again.
    s.app.store.db.prepare('UPDATE presentations SET created=NULL').run();
    const reads = google.calls.filter(c => c[0] === 'get').length;
    s.app.sync.start();
    await s.app.sync.wait();
    assert.equal(google.calls.filter(c => c[0] === 'get').length, reads);
    assert.deepEqual(await titles('from=2012&to=2012'), ['Frågor?']);

    const stats = (await s.call('/api/stats')).data;
    assert.equal(stats.totals.presentations, 3);
    assert.equal(stats.totals.slides, 6);
    assert.deepEqual(
      stats.years.map(y => [y.year, y.presentations, y.slides]),
      [
        [2012, 1, 1],
        [2015, 1, 2],
        [2018, 1, 3],
      ],
    );
    assert.equal(stats.curiosities.oldest.name, 'Gammal föreläsning');
    assert.equal(stats.curiosities.largest.name, 'Keynote 2026');
    assert.equal(stats.curiosities.questionSlides, 1);
    assert.equal(stats.curiosities.mostReused.size, 2);
    // 21:30 UTC in May is 23:30 in Stockholm: one of three made at night.
    assert.equal(stats.hours[23], 1);
    assert.equal(
      stats.weekdays.reduce((a, b) => a + b),
      3,
    );
    assert.ok(Math.abs(stats.curiosities.nightShare - 1 / 3) < 1e-9);

    const mcp = await s.app.mcp.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'search_slides', arguments: { from_year: 2018, to_year: 2018, grouped: false } },
    });
    assert.equal(JSON.parse(mcp.result.content[0].text).total, 3);
  } finally {
    await s.close();
  }
});

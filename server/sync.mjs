import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { slideText } from './extract.mjs';
import { detectLanguage } from './lang.mjs';
import { dHash } from './similarity.mjs';
import { pdfPages, slideImages } from './render.mjs';

const safe = id => String(id).replace(/[^A-Za-z0-9_-]/g, '_');
export const stockholm = (time = Date.now()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Stockholm',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(time))
      .map(p => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
};

/**
 * Reads the owner's presentations from Drive into the index: one picture and the text of every
 * slide. Only presentations whose Drive version changed are read again. `years` above 0 limits it
 * to presentations changed in that many years; 0 reads them all. Each presentation is saved as
 * soon as it is read, so a long first sync shows results as it goes and a restart only has the
 * rest left to do. Runs every night at
 * `hour` (Stockholm time) and when started by hand.
 */
export function createSync({
  store,
  google,
  imageDir,
  years = 0,
  regroupEvery = 25,
  hour = 3,
  backupDir = null,
  now = Date.now,
  render = { pdfPages, slideImages, dHash },
}) {
  const db = store.db;
  // What the web app shows while a sync runs: which presentation, which step, how far into it,
  // whether Google makes it wait, a time estimate and the latest finished presentations.
  const status = {
    running: false,
    started: null,
    finished: null,
    done: 0,
    total: 0,
    current: '',
    phase: '',
    step: 0,
    steps: 0,
    waiting: null,
    succeeded: 0,
    failed: 0,
    slidesRead: 0,
    remainingSeconds: null,
    recent: [],
    error: null,
  };
  const PHASES = {
    list: 'Hämtar listan över presentationer',
    read: 'Läser text och anteckningar',
    pdf: 'Exporterar PDF från Drive',
    thumbs: 'Hämtar bilder en och en',
    images: 'Gör bilder av varje slide',
    save: 'Sparar',
    group: 'Grupperar nästan lika slides',
  };
  const phase = (name, steps = 0) =>
    Object.assign(status, { phase: name, phaseText: PHASES[name], step: 0, steps });
  const durations = [];
  const remember = event => {
    status.recent.unshift({ time: new Date(now()).toISOString(), ...event });
    status.recent.length = Math.min(status.recent.length, 30);
  };
  if (google?.hooks)
    google.hooks.onWait = w => {
      status.waiting = w && {
        until: new Date(now() + w.ms).toISOString(),
        reason: w.quota ? 'quota' : 'server',
        attempt: w.attempt,
      };
    };
  let task = null,
    timer = null;

  async function picturesFor(id, slides) {
    let pages = null;
    try {
      phase('pdf');
      const pdf = await google.exportPdf(id);
      phase('images', slides.length);
      pages = await render.pdfPages(pdf);
    } catch (error) {
      // Too large to export as PDF: fetch each slide's picture instead. Any other error stops
      // this presentation, which is tried again at the next sync.
      if (error.reason !== 'exportSizeLimitExceeded') throw error;
      console.log(`${id}: för stor för PDF-export, hämtar ${slides.length} bilder en och en`);
    }
    const shown = slides.filter(s => !s.slideProperties?.isSkipped);
    let byId = new Map();
    if (pages?.length === slides.length) byId = new Map(slides.map((s, i) => [s.objectId, pages[i]]));
    else if (pages?.length === shown.length) byId = new Map(shown.map((s, i) => [s.objectId, pages[i]]));
    const missing = slides.filter(s => !byId.has(s.objectId));
    if (missing.length) phase('thumbs', missing.length);
    for (const [i, s] of missing.entries()) {
      status.step = i + 1;
      byId.set(s.objectId, await google.thumbnail(id, s.objectId));
    }
    return byId;
  }

  async function readPresentation(file) {
    const began = Date.now();
    phase('read');
    const presentation = await google.getPresentation(file.id);
    const slides = presentation.slides || [];
    console.log(`Läser "${file.name}" (${file.id}), ${slides.length} slides`);
    const pictures = await picturesFor(file.id, slides);
    // Each read gets a directory of its own, so the pictures the index points at now stay in
    // place until the new ones are committed, also when the same version is read again.
    const dir = join(safe(file.id), `${safe(file.version)}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(join(imageDir, dir), { recursive: true });
      const read = [];
      phase('images', slides.length);
      for (const [position, slide] of slides.entries()) {
        status.step = position + 1;
        const text = slideText(slide);
        const png = pictures.get(slide.objectId);
        const images = await render.slideImages(png);
        const name = join(dir, String(position));
        await writeFile(join(imageDir, name + '-l.webp'), images.large);
        await writeFile(join(imageDir, name + '-s.webp'), images.small);
        read.push({
          ...text,
          objectId: slide.objectId,
          position,
          guess: detectLanguage([text.title, text.body, text.notes].join('\n')),
          dhash: await render.dHash(png),
          width: images.width,
          height: images.height,
          image: name,
        });
      }
      phase('save');
      const oldDirs = store.write(file, read, now());
      for (const old of oldDirs)
        if (old !== dir) await rm(join(imageDir, old), { recursive: true, force: true });
      const seconds = Math.round((Date.now() - began) / 1000);
      console.log(`Klar med "${file.name}" på ${seconds} s`);
      durations.push(seconds);
      status.slidesRead += slides.length;
      remember({ name: file.name, ok: true, slides: slides.length, seconds });
    } catch (e) {
      await rm(join(imageDir, dir), { recursive: true, force: true });
      throw e;
    }
  }

  function removeRows(id) {
    db.prepare('DELETE FROM slides_fts WHERE rowid IN (SELECT id FROM slides WHERE presentation_id=?)').run(
      id,
    );
    db.prepare('DELETE FROM slides WHERE presentation_id=?').run(id);
    db.prepare('DELETE FROM presentations WHERE id=?').run(id);
  }

  async function run({ full = false } = {}) {
    Object.assign(status, {
      running: true,
      started: new Date(now()).toISOString(),
      done: 0,
      total: 0,
      error: null,
      current: '',
      waiting: null,
      succeeded: 0,
      failed: 0,
      slidesRead: 0,
      remainingSeconds: null,
      recent: [],
    });
    durations.length = 0;
    phase('list');
    // Remembered, so that a sync cut short by a restart carries on when the service starts again.
    store.setSetting('syncPending', '1');
    try {
      const since = new Date(now());
      since.setUTCFullYear(since.getUTCFullYear() - years);
      const files = await google.listPresentations(years > 0 ? since.toISOString() : null);
      // The created date comes with the list: set for every presentation, also those read before
      // it was kept and those that are not read again now.
      const created = db.prepare('UPDATE presentations SET created=? WHERE id=?');
      for (const f of files) created.run(f.createdTime || null, f.id);
      const known = new Map(
        db
          .prepare('SELECT id, version, error FROM presentations')
          .all()
          .map(r => [r.id, r]),
      );
      const keep = new Set(files.map(f => f.id));
      for (const id of known.keys())
        if (!keep.has(id)) {
          removeRows(id);
          await rm(join(imageDir, safe(id)), { recursive: true, force: true });
        }
      const todo = files.filter(f => {
        const k = known.get(f.id);
        return full || !k || k.version !== String(f.version) || k.error;
      });
      status.total = todo.length;
      console.log(`Synk: ${files.length} presentationer i Drive, ${todo.length} att läsa`);
      const failures = [];
      for (const file of todo) {
        status.current = status.name = file.name;
        try {
          await readPresentation(file);
          status.succeeded++;
        } catch (error) {
          status.failed++;
          remember({ name: file.name, ok: false, error: error.message });
          console.error(
            `Kunde inte läsa "${file.name}" (${file.id}): ${error.status || ''} ${error.reason || ''} ${error.message}`,
          );
          failures.push(file.name);
          // Keep what was read before; remember the error so the next run tries again.
          if (known.has(file.id))
            db.prepare('UPDATE presentations SET error=? WHERE id=?').run(error.message, file.id);
          else
            db.prepare(
              `INSERT INTO presentations(id,name,created,modified,version,url,synced,error) VALUES(?,?,?,?,?,?,?,?)`,
            ).run(
              file.id,
              file.name,
              file.createdTime || null,
              file.modifiedTime,
              '',
              file.webViewLink,
              new Date(now()).toISOString(),
              error.message,
            );
        }
        status.done++;
        // A long sync groups now and then, so that what is already read is grouped too.
        if (regroupEvery && status.done % regroupEvery === 0 && status.done < todo.length) {
          const reading = { phase: status.phase, phaseText: status.phaseText };
          phase('group');
          status.groups = await store.regroup();
          Object.assign(status, reading);
        }
        if (durations.length)
          status.remainingSeconds = Math.round(
            (durations.reduce((a, b) => a + b, 0) / durations.length) * (status.total - status.done),
          );
      }
      status.current = '';
      phase('group');
      status.groups = await store.regroup();
      if (failures.length)
        status.error = `${failures.length} presentationer kunde inte läsas: ${failures.slice(0, 3).join(', ')}`;
      store.setSetting('lastSync', new Date(now()).toISOString());
      store.setSetting('syncPending', '0');
      console.log(
        `Synk klar: ${status.done - failures.length} av ${status.total} lästa, ${failures.length} fel`,
      );
    } catch (error) {
      status.error = error.message;
      console.error('Sync failed:', error);
    } finally {
      status.running = false;
      status.current = '';
      status.waiting = null;
      status.remainingSeconds = null;
      phase('');
      status.finished = new Date(now()).toISOString();
    }
  }

  function start(options) {
    if (!google) throw Object.assign(Error('Google är inte anslutet. Kör google-auth.mjs.'), { status: 503 });
    if (!task) task = run(options).finally(() => (task = null));
    return snapshot();
  }

  const snapshot = () => ({ ...status, lastSync: store.setting('lastSync'), connected: !!google });

  // A copy of the database each night (language set by hand, passkeys, connections); a week is kept.
  // The slides themselves can always be read again from Drive.
  async function backup(day) {
    if (!backupDir) return;
    try {
      await mkdir(backupDir, { recursive: true });
      const target = join(backupDir, `slides-${day}.sqlite`);
      await rm(target, { force: true });
      db.prepare('VACUUM INTO ?').run(target);
      const old = (await readdir(backupDir))
        .filter(f => /^slides-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f))
        .sort()
        .slice(0, -7);
      for (const f of old) await rm(join(backupDir, f), { force: true });
    } catch (error) {
      console.error('Backup failed:', error.message);
    }
  }

  function nightly() {
    const { day, hour: h } = stockholm(now());
    if (h !== hour || store.setting('lastNightly') === day || task) return;
    store.setSetting('lastNightly', day);
    start();
    task?.then(() => backup(day));
  }

  return {
    start,
    status: snapshot,
    wait: () => task,
    schedule() {
      if (!google) return;
      timer = setInterval(nightly, 5 * 60_000);
      timer.unref();
      // The very first start fills the index right away, and a sync cut short by a restart goes on.
      if (!store.setting('lastSync') || store.setting('syncPending') === '1') start();
    },
    stop: () => clearInterval(timer),
    readPresentation,
    nightly,
    backup,
  };
}

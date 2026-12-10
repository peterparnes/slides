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
 * slide. Only presentations whose Drive version changed are read again. Runs every night at
 * `hour` (Stockholm time) and when started by hand.
 */
export function createSync({
  store,
  google,
  imageDir,
  years = 3,
  hour = 3,
  backupDir = null,
  now = Date.now,
  render = { pdfPages, slideImages, dHash },
}) {
  const db = store.db;
  const status = {
    running: false,
    started: null,
    finished: null,
    done: 0,
    total: 0,
    current: '',
    error: null,
  };
  let task = null,
    timer = null;

  async function picturesFor(id, slides) {
    let pages = null;
    try {
      pages = await render.pdfPages(await google.exportPdf(id));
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
    for (const [i, s] of missing.entries()) {
      status.current = `${status.name} (bild ${i + 1}/${missing.length})`;
      byId.set(s.objectId, await google.thumbnail(id, s.objectId));
    }
    return byId;
  }

  async function readPresentation(file) {
    const began = Date.now();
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
      for (const [position, slide] of slides.entries()) {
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
      const oldDirs = store.write(file, read, now());
      for (const old of oldDirs)
        if (old !== dir) await rm(join(imageDir, old), { recursive: true, force: true });
      console.log(`Klar med "${file.name}" på ${Math.round((Date.now() - began) / 1000)} s`);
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
    });
    // Remembered, so that a sync cut short by a restart carries on when the service starts again.
    store.setSetting('syncPending', '1');
    try {
      const since = new Date(now());
      since.setUTCFullYear(since.getUTCFullYear() - years);
      const files = await google.listPresentations(since.toISOString());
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
        } catch (error) {
          console.error(
            `Kunde inte läsa "${file.name}" (${file.id}): ${error.status || ''} ${error.reason || ''} ${error.message}`,
          );
          failures.push(file.name);
          // Keep what was read before; remember the error so the next run tries again.
          if (known.has(file.id))
            db.prepare('UPDATE presentations SET error=? WHERE id=?').run(error.message, file.id);
          else
            db.prepare(
              `INSERT INTO presentations(id,name,modified,version,url,synced,error) VALUES(?,?,?,?,?,?,?)`,
            ).run(
              file.id,
              file.name,
              file.modifiedTime,
              '',
              file.webViewLink,
              new Date(now()).toISOString(),
              error.message,
            );
        }
        status.done++;
      }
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

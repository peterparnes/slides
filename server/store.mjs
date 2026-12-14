import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { newestFirst } from './similarity.mjs';

const inWorker = (slides, options) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./group-worker.mjs', import.meta.url), {
      workerData: { slides, options },
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => code && reject(Error(`Grupperingen avbröts (${code}).`)));
  });
import { LANGUAGES } from './lang.mjs';
import { fault } from './http.mjs';

// The index: presentations, their slides and the search table, in one SQLite file.
export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS presentations(id TEXT PRIMARY KEY, name TEXT NOT NULL, modified TEXT NOT NULL,
      version TEXT NOT NULL, url TEXT NOT NULL, lang TEXT NOT NULL DEFAULT 'unknown', slide_count INTEGER NOT NULL DEFAULT 0,
      synced TEXT, error TEXT);
    CREATE TABLE IF NOT EXISTS slides(id INTEGER PRIMARY KEY, presentation_id TEXT NOT NULL
      REFERENCES presentations(id) ON DELETE CASCADE, object_id TEXT NOT NULL, position INTEGER NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, notes TEXT NOT NULL, lang TEXT NOT NULL, detected_lang TEXT NOT NULL,
      skipped INTEGER NOT NULL, dhash TEXT, width INTEGER, height INTEGER, image TEXT,
      group_id INTEGER, group_size INTEGER NOT NULL DEFAULT 1, UNIQUE(presentation_id, object_id));
    CREATE INDEX IF NOT EXISTS slides_group ON slides(group_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS slides_fts USING fts5(title, body, notes, presentation,
      tokenize='unicode61 remove_diacritics 2');
    CREATE TABLE IF NOT EXISTS lang_overrides(presentation_id TEXT NOT NULL, object_id TEXT NOT NULL,
      lang TEXT NOT NULL, PRIMARY KEY(presentation_id, object_id));
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  // Added later: when the presentation was made in Drive.
  if (
    !db
      .prepare('PRAGMA table_info(presentations)')
      .all()
      .some(c => c.name === 'created')
  )
    db.exec('ALTER TABLE presentations ADD COLUMN created TEXT');
  return db;
}

// "lösning sv" → "lösning"* AND "sv"*: every word must match, as the start of a word.
export function ftsQuery(q) {
  const words = String(q || '').match(/[\p{L}\p{N}]+/gu) || [];
  return words
    .slice(0, 12)
    .map(w => `"${w}"*`)
    .join(' ');
}

const majority = langs => {
  const counts = {};
  for (const l of langs) if (l === 'sv' || l === 'en') counts[l] = (counts[l] || 0) + 1;
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : 'unknown';
};

// The year a presentation was made; before the created date is known, the year it was changed.
const YEAR = `CAST(substr(COALESCE(p.created, p.modified), 1, 4) AS INTEGER)`;
const year = (v, name) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1990 || n > 2100) throw fault(400, `Ogiltigt ${name}.`);
  return n;
};

const publicSlide = r => ({
  id: r.id,
  presentationId: r.presentation_id,
  presentation: r.name,
  created: r.created,
  modified: r.modified,
  position: r.position,
  title: r.title,
  lang: r.lang,
  groupId: r.group_id,
  groupSize: r.group_size,
  width: r.width,
  height: r.height,
  url: `${r.url.split('#')[0].replace(/\/edit.*$/, '/edit')}#slide=id.${r.object_id}`,
});

export function slideStore(db) {
  const get = id =>
    db
      .prepare(
        `SELECT s.*, p.name, p.created, p.modified, p.url FROM slides s JOIN presentations p ON p.id=s.presentation_id WHERE s.id=?`,
      )
      .get(id);

  return {
    db,
    get,
    setting: key => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value ?? null,
    setSetting: (key, value) =>
      db
        .prepare(
          'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        )
        .run(key, value),

    presentations: () =>
      db
        .prepare(
          'SELECT id, name, created, modified, url, lang, slide_count AS slideCount, synced, error FROM presentations ORDER BY modified DESC',
        )
        .all(),

    /**
     * Slides matching the filters, newest presentation first. With `grouped`, near-identical slides
     * are shown once: the newest matching member of each group, with the group's size. `fromYear`
     * and `toYear` keep presentations made in those years (both included).
     */
    search({
      q = '',
      lang = '',
      presentation = '',
      fromYear = null,
      toYear = null,
      grouped = true,
      offset = 0,
      limit = 120,
    } = {}) {
      const where = [],
        args = [];
      const from = year(fromYear, 'startår'),
        to = year(toYear, 'slutår');
      if (from !== null) {
        where.push(`${YEAR} >= ?`);
        args.push(from);
      }
      if (to !== null) {
        where.push(`${YEAR} <= ?`);
        args.push(to);
      }
      const match = ftsQuery(q);
      if (q && !match) return { total: 0, slides: [] };
      if (match) {
        where.push('s.id IN (SELECT rowid FROM slides_fts WHERE slides_fts MATCH ?)');
        args.push(match);
      }
      if (lang) {
        if (!LANGUAGES.includes(lang)) throw fault(400, 'Okänt språk.');
        where.push('s.lang=?');
        args.push(lang);
      }
      if (presentation) {
        where.push('s.presentation_id=?');
        args.push(presentation);
      }
      const rows = db
        .prepare(
          `SELECT s.*, p.name, p.created, p.modified, p.url FROM slides s JOIN presentations p ON p.id=s.presentation_id
           ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.modified DESC, s.position`,
        )
        .all(...args);
      let list = rows;
      if (grouped) {
        const seen = new Set();
        list = rows.filter(r => {
          const key = r.group_id ?? r.id;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      }
      const start = Math.max(0, Number(offset) || 0),
        count = Math.min(500, Math.max(1, Number(limit) || 120));
      return { total: list.length, slides: list.slice(start, start + count).map(publicSlide) };
    },

    /** Every version of a slide, newest first, with the text. */
    group(id) {
      const row = get(id);
      if (!row) throw fault(404, 'Sliden finns inte.');
      const rows = db
        .prepare(
          `SELECT s.*, p.name, p.created, p.modified, p.url FROM slides s JOIN presentations p ON p.id=s.presentation_id
           WHERE s.group_id=? ORDER BY p.modified DESC, s.position`,
        )
        .all(row.group_id ?? row.id);
      return (rows.length ? rows : [row]).map(r => ({ ...publicSlide(r), body: r.body, notes: r.notes }));
    },

    detail(id) {
      const row = get(id);
      if (!row) throw fault(404, 'Sliden finns inte.');
      return { ...publicSlide(row), body: row.body, notes: row.notes, detectedLang: row.detected_lang };
    },

    /** A language set by hand; it outlives later syncs. An empty value goes back to the guess. */
    setLanguage(id, lang) {
      const row = get(id);
      if (!row) throw fault(404, 'Sliden finns inte.');
      if (lang && !LANGUAGES.includes(lang)) throw fault(400, 'Okänt språk.');
      if (lang)
        db.prepare(
          'INSERT INTO lang_overrides VALUES(?,?,?) ON CONFLICT DO UPDATE SET lang=excluded.lang',
        ).run(row.presentation_id, row.object_id, lang);
      else
        db.prepare('DELETE FROM lang_overrides WHERE presentation_id=? AND object_id=?').run(
          row.presentation_id,
          row.object_id,
        );
      db.prepare('UPDATE slides SET lang=? WHERE id=?').run(lang || row.detected_lang, id);
      return this.detail(id);
    },

    languageCounts: () =>
      Object.fromEntries(
        db
          .prepare('SELECT lang, COUNT(*) AS n FROM slides GROUP BY lang')
          .all()
          .map(r => [r.lang, r.n]),
      ),

    /**
     * Saves a presentation as just read from Drive. A slide keeps its id for as long as it is in
     * the presentation (Google's object id stays the same when a slide is edited or moved), so a
     * slide chosen in the basket or by an MCP client is still the same slide after a sync. Returns
     * the picture directories the presentation used before, for the caller to remove.
     */
    write(file, read, time = Date.now()) {
      const deckLang = majority(read.map(r => r.guess));
      const overrides = new Map(
        db
          .prepare('SELECT object_id, lang FROM lang_overrides WHERE presentation_id=?')
          .all(file.id)
          .map(r => [r.object_id, r.lang]),
      );
      const before = db
        .prepare('SELECT id, object_id, image FROM slides WHERE presentation_id=?')
        .all(file.id);
      const existing = new Map(before.map(r => [r.object_id, r.id]));
      const oldDirs = new Set(
        before.filter(r => r.image).map(r => r.image.split('/').slice(0, -1).join('/')),
      );
      const keep = new Set(read.map(r => r.objectId));
      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO presentations(id,name,created,modified,version,url,lang,slide_count,synced,error) VALUES(?,?,?,?,?,?,?,?,?,NULL)
           ON CONFLICT(id) DO UPDATE SET name=excluded.name, created=COALESCE(excluded.created, created),
             modified=excluded.modified, version=excluded.version,
             url=excluded.url, lang=excluded.lang, slide_count=excluded.slide_count, synced=excluded.synced, error=NULL`,
        ).run(
          file.id,
          file.name,
          file.createdTime || null,
          file.modifiedTime,
          String(file.version),
          file.webViewLink,
          deckLang,
          read.length,
          new Date(time).toISOString(),
        );
        const dropFts = db.prepare('DELETE FROM slides_fts WHERE rowid=?');
        for (const r of before)
          if (!keep.has(r.object_id)) {
            dropFts.run(r.id);
            db.prepare('DELETE FROM slides WHERE id=?').run(r.id);
          }
        const insert = db.prepare(
          `INSERT INTO slides(presentation_id,object_id,position,title,body,notes,lang,detected_lang,skipped,dhash,width,height,image)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        );
        const update = db.prepare(
          `UPDATE slides SET position=?, title=?, body=?, notes=?, lang=?, detected_lang=?, skipped=?, dhash=?,
             width=?, height=?, image=? WHERE id=?`,
        );
        const fts = db.prepare(
          'INSERT INTO slides_fts(rowid,title,body,notes,presentation) VALUES(?,?,?,?,?)',
        );
        for (const r of read) {
          const detected = r.guess === 'unknown' ? deckLang : r.guess;
          const lang = overrides.get(r.objectId) || detected;
          let id = existing.get(r.objectId);
          if (id) {
            update.run(
              r.position,
              r.title,
              r.body,
              r.notes,
              lang,
              detected,
              r.skipped ? 1 : 0,
              r.dhash,
              r.width,
              r.height,
              r.image,
              id,
            );
            dropFts.run(id);
          } else
            id = Number(
              insert.run(
                file.id,
                r.objectId,
                r.position,
                r.title,
                r.body,
                r.notes,
                lang,
                detected,
                r.skipped ? 1 : 0,
                r.dhash,
                r.width,
                r.height,
                r.image,
              ).lastInsertRowid,
            );
          fts.run(id, r.title, r.body, r.notes, file.name);
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return [...oldDirs];
    },

    /** Groups again after a sync. */
    async regroup(options = {}) {
      const rows = db
        .prepare(
          `SELECT s.id, s.dhash, s.title || '\n' || s.body AS text, s.position, p.modified
           FROM slides s JOIN presentations p ON p.id=s.presentation_id`,
        )
        .all();
      const groups = await inWorker(rows, options);
      const update = db.prepare('UPDATE slides SET group_id=?, group_size=? WHERE id=?');
      db.exec('BEGIN');
      try {
        // Slides removed while the worker ran are simply not there to update.
        for (const [id, group, size] of groups) update.run(group, size, id);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return new Set(groups.map(g => g[1])).size;
    },
    newestFirst,
  };
}

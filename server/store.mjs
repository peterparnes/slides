import { DatabaseSync } from 'node:sqlite';
import { groupSlides, newestFirst } from './similarity.mjs';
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

const publicSlide = r => ({
  id: r.id,
  presentationId: r.presentation_id,
  presentation: r.name,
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
        `SELECT s.*, p.name, p.modified, p.url FROM slides s JOIN presentations p ON p.id=s.presentation_id WHERE s.id=?`,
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
          'SELECT id, name, modified, url, lang, slide_count AS slideCount, synced, error FROM presentations ORDER BY modified DESC',
        )
        .all(),

    /**
     * Slides matching the filters, newest presentation first. With `grouped`, near-identical slides
     * are shown once: the newest matching member of each group, with the group's size.
     */
    search({ q = '', lang = '', presentation = '', grouped = true, offset = 0, limit = 120 } = {}) {
      const where = [],
        args = [];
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
          `SELECT s.*, p.name, p.modified, p.url FROM slides s JOIN presentations p ON p.id=s.presentation_id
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
          `SELECT s.*, p.name, p.modified, p.url FROM slides s JOIN presentations p ON p.id=s.presentation_id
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

    /** Groups again after a sync. */
    regroup(options) {
      const rows = db
        .prepare(
          `SELECT s.id, s.dhash, s.title || '\n' || s.body AS text, s.position, p.modified
           FROM slides s JOIN presentations p ON p.id=s.presentation_id`,
        )
        .all();
      const groups = groupSlides(rows, options);
      const update = db.prepare('UPDATE slides SET group_id=?, group_size=? WHERE id=?');
      db.exec('BEGIN');
      try {
        for (const [id, g] of groups) update.run(g.group, g.size, id);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return new Set([...groups.values()].map(g => g.group)).size;
    },
    newestFirst,
  };
}

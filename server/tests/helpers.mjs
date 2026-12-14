import { randomBytes, scryptSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createApp } from '../app.mjs';

export const PASSWORD = 'ett-langt-losenord';
export const ORIGIN = 'https://slides.example';
const salt = randomBytes(16).toString('hex');
export const HASH = salt + ':' + scryptSync(PASSWORD, salt, 64).toString('hex');

// A picture per slide: a coloured background and a box at a place given by the seed, so equal
// seeds give equal pictures and different seeds clearly different ones.
export async function picture(seed) {
  const colours = [
    [240, 240, 240],
    [20, 60, 160],
    [200, 40, 40],
    [30, 150, 60],
    [250, 200, 0],
  ];
  const [r, g, b] = colours[seed % colours.length];
  const x = (seed * 97) % 1200,
    y = (seed * 53) % 500;
  return sharp({ create: { width: 1600, height: 900, channels: 3, background: { r, g, b } } })
    .composite([
      {
        input: await sharp({
          create: {
            width: 400,
            height: 400,
            channels: 3,
            background: { r: 255 - r, g: 255 - g, b: 255 - b },
          },
        })
          .png()
          .toBuffer(),
        left: x,
        top: y,
      },
    ])
    .png()
    .toBuffer();
}

const shape = (text, type = '') => ({
  objectId: 'e' + Math.random().toString(36).slice(2),
  shape: {
    ...(type ? { placeholder: { type } } : {}),
    text: { textElements: [{ textRun: { content: text } }] },
  },
});

// slide spec: { id, title, body, notes, seed }
export function presentationJson(slides) {
  return {
    pageSize: { width: { magnitude: 9144000, unit: 'EMU' }, height: { magnitude: 5143500, unit: 'EMU' } },
    slides: slides.map(s => ({
      objectId: s.id,
      pageElements: [shape(s.title, 'TITLE'), ...(s.body ? [shape(s.body, 'BODY')] : [])],
      slideProperties: {
        isSkipped: !!s.skipped,
        notesPage: {
          notesProperties: { speakerNotesObjectId: 'n_' + s.id },
          pageElements: [
            {
              objectId: 'n_' + s.id,
              shape: { text: { textElements: [{ textRun: { content: s.notes || '' } }] } },
            },
          ],
        },
      },
    })),
  };
}

/** A Google stand-in: `decks` is { id: { name, modifiedTime, version, slides } }. */
export function fakeGoogle(decks) {
  const calls = [];
  return {
    calls,
    decks,
    async listPresentations(since) {
      calls.push(['list', since]);
      return Object.entries(decks).map(([id, d]) => ({
        id,
        name: d.name,
        createdTime: d.createdTime || d.modifiedTime,
        modifiedTime: d.modifiedTime,
        version: d.version,
        webViewLink: `https://docs.google.com/presentation/d/${id}/edit?usp=drivesdk`,
      }));
    },
    async getPresentation(id) {
      calls.push(['get', id]);
      if (decks[id]) return presentationJson(decks[id].slides);
      return this.created?.[id];
    },
    async exportPdf(id) {
      calls.push(['pdf', id]);
      return Buffer.from(id);
    },
    async thumbnail(id, page) {
      calls.push(['thumb', id, page]);
      const s = decks[id].slides.find(x => x.id === page);
      return picture(s.seed);
    },
    created: {},
    async createPresentation(title) {
      calls.push(['create', title]);
      const id = 'new' + Object.keys(this.created).length;
      this.created[id] = {
        presentationId: id,
        pageSize: { width: { magnitude: 9144000 }, height: { magnitude: 5143500 } },
        slides: [{ objectId: 'first' }],
      };
      return this.created[id];
    },
    fetched: [],
    async batchUpdate(id, requests) {
      calls.push(['batch', id, requests]);
      // Google fetches each picture while the request runs.
      for (const r of requests)
        if (r.createImage) {
          const path = new URL(r.createImage.url).pathname;
          const response = await fetch(this.base + path);
          this.fetched.push({ status: response.status, type: response.headers.get('content-type') });
        }
      const made = requests
        .filter(r => r.createSlide)
        .map(r => ({
          objectId: r.createSlide.objectId,
          slideProperties: {
            notesPage: { notesProperties: { speakerNotesObjectId: 'notes_' + r.createSlide.objectId } },
          },
        }));
      if (made.length) this.created[id].slides = made;
      return {};
    },
  };
}

// The PDF "export" carries the deck id; pages are drawn from the deck's seeds, without skipped slides.
export const fakeRender = google => ({
  async pdfPages(pdf) {
    const deck = google.decks[pdf.toString()];
    return Promise.all(deck.slides.filter(s => !s.skipped).map(s => picture(s.seed)));
  },
});

export async function startApp(google, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'slides-test-'));
  const { slideImages } = await import('../render.mjs');
  const { dHash } = await import('../similarity.mjs');
  const app = createApp({
    dbPath: ':memory:',
    imageDir: join(dir, 'images'),
    passwordHash: HASH,
    origin: ORIGIN,
    secure: false,
    google,
    schedule: false,
    render: { ...fakeRender(google), slideImages, dHash },
    ...options,
  });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  google.base = base;
  let cookie = '',
    csrf = '';
  async function call(path, { method = 'GET', body, raw = false, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(method !== 'GET'
          ? { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }
          : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : method !== 'GET' ? '{}' : undefined,
    });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    if (raw) return response;
    return { status: response.status, data: await response.json().catch(() => null) };
  }
  async function login() {
    const r = await call('/api/login', { method: 'POST', body: { username: 'admin', password: PASSWORD } });
    csrf = r.data.csrf;
    return r;
  }
  return { app, base, call, login, close: () => new Promise(r => app.close(r)) };
}

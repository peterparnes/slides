import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { fault } from './http.mjs';

const MAX_SLIDES = 100;
const LINK_MINUTES = 15;

/**
 * The basket: a new Google Slides presentation with one chosen slide per page, as a full-page
 * picture, and where it came from in the speaker notes. Google fetches each picture from a
 * one-time address on this server, so the pictures never have to be shared in Drive.
 */
export function basketService({ store, google, imageDir, origin, now = Date.now }) {
  const links = new Map();

  // `issued` collects the tokens of one basket, so they can be withdrawn once Google is done.
  function shareLink(slideId, issued = []) {
    const t = now();
    for (const [k, v] of links) if (v.expires < t) links.delete(k);
    const token = randomBytes(24).toString('hex');
    links.set(token, { slideId, expires: t + LINK_MINUTES * 60000 });
    issued.push(token);
    return `${origin}/api/share/${token}.png`;
  }

  /** The picture behind a one-time address, as PNG; null when the address is unknown or used. */
  async function sharedImage(token) {
    const link = links.get(token);
    if (!link || link.expires < now()) return null;
    const row = store.get(link.slideId);
    if (!row?.image) return null;
    return sharp(await readFile(join(imageDir, row.image + '-l.webp')))
      .png()
      .toBuffer();
  }

  async function create({ slideIds, title }) {
    if (!google) throw fault(503, 'Google är inte anslutet.');
    if (!Array.isArray(slideIds) || !slideIds.length) throw fault(400, 'Korgen är tom.');
    if (slideIds.length > MAX_SLIDES) throw fault(400, `Högst ${MAX_SLIDES} slides åt gången.`);
    const rows = slideIds.map(id => {
      const row = Number.isInteger(id) && store.get(id);
      if (!row) throw fault(400, 'En vald slide finns inte längre. Ladda om sidan.');
      return row;
    });
    const name =
      typeof title === 'string' && title.trim()
        ? title.trim().slice(0, 200)
        : `Urval ${new Date(now()).toISOString().slice(0, 10)}`;
    const created = await google.createPresentation(name);
    const page = created.pageSize;
    const W = page.width.magnitude,
      H = page.height.magnitude;
    const requests = [],
      issued = [];
    rows.forEach((row, i) => {
      const pageId = `basket_${String(i).padStart(3, '0')}`;
      // Fit the picture inside the page and centre it.
      const scale = Math.min(W / row.width, H / row.height);
      const w = Math.round(row.width * scale),
        h = Math.round(row.height * scale);
      requests.push(
        {
          createSlide: {
            objectId: pageId,
            insertionIndex: i + 1,
            slideLayoutReference: { predefinedLayout: 'BLANK' },
          },
        },
        {
          createImage: {
            url: shareLink(row.id, issued),
            elementProperties: {
              pageObjectId: pageId,
              size: { width: { magnitude: w, unit: 'EMU' }, height: { magnitude: h, unit: 'EMU' } },
              transform: {
                scaleX: 1,
                scaleY: 1,
                translateX: (W - w) / 2,
                translateY: (H - h) / 2,
                unit: 'EMU',
              },
            },
          },
        },
      );
    });
    for (const s of created.slides || []) requests.push({ deleteObject: { objectId: s.objectId } });
    try {
      await google.batchUpdate(created.presentationId, requests);
    } finally {
      // Google has copied the pictures into the presentation (or given up): the addresses go.
      for (const token of issued) links.delete(token);
    }

    // Where each slide came from, in its speaker notes.
    const made = await google.getPresentation(created.presentationId);
    const notes = [];
    (made.slides || []).forEach((slide, i) => {
      const id = slide.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId;
      const row = rows[i];
      if (!id || !row) return;
      const source = `${row.url.split('#')[0].replace(/\/edit.*$/, '/edit')}#slide=id.${row.object_id}`;
      notes.push({
        insertText: { objectId: id, text: `Från: ${row.name}, slide ${row.position + 1}\n${source}` },
      });
    });
    if (notes.length) await google.batchUpdate(created.presentationId, notes).catch(() => {});
    return {
      id: created.presentationId,
      title: name,
      url: `https://docs.google.com/presentation/d/${created.presentationId}/edit`,
      count: rows.length,
    };
  }

  return { create, sharedImage, shareLink };
}

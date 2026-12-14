import sharp from 'sharp';

/** 64-bit difference hash of an image, as 16 hex digits. Survives resizing and small edits. */
export async function dHash(input) {
  const { data } = await sharp(input).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer({
    resolveWithObject: true,
  });
  let bits = 0n;
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) bits = (bits << 1n) | (data[y * 9 + x] > data[y * 9 + x + 1] ? 1n : 0n);
  return bits.toString(16).padStart(16, '0');
}

const popcount = x => {
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
};
export const hamming = (a, b) => popcount(BigInt('0x' + a) ^ BigInt('0x' + b));
const normal = t =>
  (t || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Word trigrams of a text, for Jaccard similarity. Empty for short texts. */
export function shingles(text = '') {
  const w = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const set = new Set();
  if (w.length < 8) return set;
  for (let i = 0; i + 2 < w.length; i++) set.add(w[i] + ' ' + w[i + 1] + ' ' + w[i + 2]);
  return set;
}

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const x of a) if (b.has(x)) common++;
  return common / (a.size + b.size - common);
}

/**
 * Groups near-identical slides. `slides` are { id, dhash, text, modified, position } and the
 * result maps each id to its group: { group (id of the newest member), size }.
 * Two slides join when their texts (8 words or more) share at least `minText` of their word
 * trigrams, or when their pictures differ in at most `maxBits` of 64 bits and the texts agree too:
 * half the trigrams for longer texts, the same words for short ones. Text slides on white have
 * nearly the same picture, so the picture is never enough on its own.
 */
export function groupSlides(slides, { maxBits = 6, minText = 0.8 } = {}) {
  const parent = new Map(slides.map(s => [s.id, s.id]));
  const find = x => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a),
      rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const sh = slides.map(s => shingles(s.text));
  // Only pairs that can be similar are compared, so thousands of presentations group in seconds:
  // longer texts must share a word trigram, and short texts must be the same words (equal short
  // texts always have the same number of words, so never pair with a long one).
  const hashes = slides.map(s => (s.dhash ? splitHash(s.dhash) : null));
  const byShingle = new Map(),
    byShort = new Map();
  for (let i = 0; i < slides.length; i++)
    if (sh[i].size)
      for (const x of sh[i]) {
        if (!byShingle.has(x)) byShingle.set(x, []);
        byShingle.get(x).push(i);
      }
    else {
      const key = normal(slides[i].text);
      if (!byShort.has(key)) byShort.set(key, []);
      byShort.get(key).push(i);
    }
  const compare = (i, j) => {
    if (similar(slides[i], slides[j], sh[i], sh[j], hashes[i], hashes[j], maxBits, minText))
      union(slides[i].id, slides[j].id);
  };
  for (let i = 0; i < slides.length; i++) {
    if (!sh[i].size) continue;
    const seen = new Set();
    for (const x of sh[i]) for (const j of byShingle.get(x)) if (j > i) seen.add(j);
    for (const j of seen) compare(i, j);
  }
  for (const list of byShort.values())
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) compare(list[a], list[b]);
  const members = new Map();
  for (const s of slides) {
    const root = find(s.id);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(s);
  }
  const result = new Map();
  for (const list of members.values()) {
    list.sort(newestFirst);
    for (const s of list) result.set(s.id, { group: list[0].id, size: list.length });
  }
  return result;
}

const splitHash = hex => [parseInt(hex.slice(0, 8), 16) | 0, parseInt(hex.slice(8, 16), 16) | 0];
const bits32 = x => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

function similar(a, b, sa, sb, ha, hb, maxBits, minText) {
  const text = jaccard(sa, sb);
  if (text >= minText) return true;
  if (!ha || !hb || bits32(ha[0] ^ hb[0]) + bits32(ha[1] ^ hb[1]) > maxBits) return false;
  if (sa.size && sb.size) return text >= 0.5;
  // Short texts (a title, "Tack!") or none at all, as on a photo: the words must be the same.
  return normal(a.text) === normal(b.text);
}

export const newestFirst = (a, b) =>
  b.modified.localeCompare(a.modified) || a.position - b.position || a.id - b.id;

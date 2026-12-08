import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage } from '../lang.mjs';
import { slideText } from '../extract.mjs';
import { groupSlides, hamming, jaccard, shingles } from '../similarity.mjs';
import { ftsQuery } from '../store.mjs';
import { stockholm } from '../sync.mjs';
import { presentationJson } from './helpers.mjs';

test('language guess', () => {
  assert.equal(detectLanguage('Det här är en bild om hur vi arbetar med forskning och undervisning'), 'sv');
  assert.equal(detectLanguage('This is a slide about how we work with research and teaching'), 'en');
  assert.equal(detectLanguage('Tack!'), 'unknown');
  assert.equal(detectLanguage('Lorem ipsum dolor sit amet consectetur adipiscing elit'), 'other');
  assert.equal(detectLanguage('Mobil närvaro'), 'unknown');
});

test('text, title and notes from a slide', () => {
  const [slide] = presentationJson([
    { id: 's1', title: 'Rubrik', body: 'Rad ett\u000bRad två', notes: 'Säg detta' },
  ]).slides;
  assert.deepEqual(slideText(slide), {
    title: 'Rubrik',
    body: 'Rad ett\nRad två',
    notes: 'Säg detta',
    skipped: false,
  });
});

test('similarity helpers', () => {
  assert.equal(hamming('ffffffffffffffff', 'fffffffffffffff0'), 4);
  const a = shingles('ett två tre fyra fem sex sju åtta nio tio');
  assert.equal(jaccard(a, shingles('ett två tre fyra fem sex sju åtta nio tio')), 1);
  assert.equal(shingles('för kort text').size, 0);
});

test('groups near-identical slides, newest first', () => {
  const groups = groupSlides([
    { id: 1, dhash: '0000000000000000', text: '', modified: '2024-01-01', position: 0 },
    { id: 2, dhash: '0000000000000003', text: '', modified: '2025-06-01', position: 4 },
    { id: 3, dhash: 'ffffffffffffffff', text: '', modified: '2026-01-01', position: 0 },
    // Same picture, different words: text slides on white look alike, so they stay apart.
    { id: 4, dhash: 'ffffffffffffffff', text: 'Agenda', modified: '2026-01-01', position: 1 },
    { id: 5, dhash: 'fffffffffffffff0', text: 'Agenda!', modified: '2025-01-01', position: 1 },
    { id: 6, dhash: 'ffffffffffffff00', text: 'Resultat', modified: '2025-01-01', position: 2 },
  ]);
  assert.deepEqual(groups.get(5), { group: 4, size: 2 });
  assert.deepEqual(groups.get(6), { group: 6, size: 1 });
  assert.deepEqual(groups.get(1), { group: 2, size: 2 });
  assert.deepEqual(groups.get(2), { group: 2, size: 2 });
  assert.deepEqual(groups.get(3), { group: 3, size: 1 });
});

test('search words become prefix terms', () => {
  assert.equal(ftsQuery('lärande "AI'), '"lärande"* "AI"*');
  assert.equal(ftsQuery('***'), '');
});

test('Stockholm day and hour', () => {
  assert.deepEqual(stockholm(Date.parse('2026-12-08T02:30:00Z')), { day: '2026-12-08', hour: 3 });
  assert.deepEqual(stockholm(Date.parse('2026-07-01T23:30:00Z')), { day: '2026-07-02', hour: 1 });
});

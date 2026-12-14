// Statistics and curiosities about the index, for the statistics page and the MCP tool. Years,
// months, weekdays and hours are those when each presentation was made in Drive, in Swedish time.

const STOP = new Set(
  `och att det som en på är av för med till den har de inte om ett han var men så vi kan man
  från ska när du vad sig eller hur nu här där också mer bara alla då efter vid kommer finns
  får blir göra ut upp in mot över under vill sina sin sitt dem detta dessa vara varit
  the and of to a in is for on that with are be as it this by or an at from your you we our
  can how what why not will all more use using new about its their they have has do does
  slide titel title untitled utan`.split(/\s+/),
);

const parts = iso => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Stockholm',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map(x => [x.type, x.value]),
  );
  const weekday = ['mån', 'tis', 'ons', 'tors', 'fre', 'lör', 'sön'].indexOf(p.weekday.replace('.', ''));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour),
    weekday,
  };
};

const words = text => (text || '').toLowerCase().match(/[\p{L}][\p{L}\p{N}-]+/gu) || [];
const top = (counts, n) =>
  [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'sv'))
    .slice(0, n)
    .map(([word, count]) => ({ word, count }));

export function statistics(db) {
  const decks = db
    .prepare(
      `SELECT id, name, COALESCE(created, modified) AS created, modified, url, lang, slide_count AS slides
       FROM presentations WHERE error IS NULL OR slide_count > 0`,
    )
    .all()
    .map(d => ({ ...d, when: parts(d.created) }));
  const slides = db
    .prepare(
      `SELECT s.id, s.presentation_id, s.title, s.body, s.notes, s.lang, s.group_id, s.group_size
       FROM slides s JOIN presentations p ON p.id=s.presentation_id`,
    )
    .all();
  const deckById = new Map(decks.map(d => [d.id, d]));

  const years = new Map();
  const yearOf = y => {
    if (!years.has(y))
      years.set(y, {
        year: y,
        presentations: 0,
        slides: 0,
        words: 0,
        languages: { sv: 0, en: 0, other: 0, unknown: 0 },
        counts: new Map(),
      });
    return years.get(y);
  };
  const months = new Map(),
    days = new Map();
  const weekdays = Array(7).fill(0),
    hours = Array(24).fill(0);
  for (const d of decks) {
    const y = yearOf(d.when.year);
    y.presentations++;
    const m = `${d.when.year}-${String(d.when.month).padStart(2, '0')}`;
    months.set(m, (months.get(m) || 0) + 1);
    days.set(d.when.day, (days.get(d.when.day) || 0) + 1);
    if (d.when.weekday >= 0) weekdays[d.when.weekday]++;
    hours[d.when.hour]++;
  }

  const allTitles = new Map();
  let totalWords = 0,
    withNotes = 0,
    wordiest = null,
    questions = 0,
    thanks = 0,
    reused = null;
  const groups = new Set();
  for (const s of slides) {
    const deck = deckById.get(s.presentation_id);
    if (!deck) continue;
    const y = yearOf(deck.when.year);
    const n = words(s.title).length + words(s.body).length;
    y.slides++;
    y.words += n;
    y.languages[s.lang] = (y.languages[s.lang] || 0) + 1;
    totalWords += n;
    if (s.notes?.trim()) withNotes++;
    groups.add(s.group_id ?? `s${s.id}`);
    if (!wordiest || n > wordiest.words)
      wordiest = { id: s.id, title: s.title, presentation: deck.name, words: n };
    if (!reused || s.group_size > reused.size)
      reused = { id: s.id, title: s.title, presentation: deck.name, size: s.group_size };
    const title = (s.title || '').trim().toLowerCase();
    if (/^(frågor|questions|q\s*&\s*a|diskussion|discussion)\b/u.test(title)) questions++;
    if (/^(tack|thank|thanks)\b/u.test(title)) thanks++;
    for (const w of new Set(words(s.title)))
      if (w.length > 2 && !STOP.has(w) && !/^\d/.test(w)) {
        y.counts.set(w, (y.counts.get(w) || 0) + 1);
        allTitles.set(w, (allTitles.get(w) || 0) + 1);
      }
  }

  const byCreated = [...decks].sort((a, b) => a.created.localeCompare(b.created));
  let gap = null;
  for (let i = 1; i < byCreated.length; i++) {
    const days = (Date.parse(byCreated[i].created) - Date.parse(byCreated[i - 1].created)) / 86400000;
    if (!gap || days > gap.days)
      gap = { days: Math.round(days), from: byCreated[i - 1].created, to: byCreated[i].created };
  }
  const brief = d => d && { id: d.id, name: d.name, created: d.created, slides: d.slides, url: d.url };
  const most = map => {
    let best = null;
    for (const [key, count] of map) if (!best || count > best.count) best = { key, count };
    return best;
  };
  const yearList = [...years.values()]
    .sort((a, b) => a.year - b.year)
    .map(({ counts, ...y }) => ({
      ...y,
      averageSlides: y.presentations ? Math.round((y.slides / y.presentations) * 10) / 10 : 0,
      topWords: top(counts, 5),
    }));
  const busiestYear = yearList.reduce((a, b) => (!a || b.presentations > a.presentations ? b : a), null);
  const night = hours.reduce((sum, n, h) => sum + (h >= 22 || h < 5 ? n : 0), 0);
  const sizes = decks.map(d => d.slides).sort((a, b) => a - b);

  return {
    totals: {
      presentations: decks.length,
      slides: slides.length,
      words: totalWords,
      uniqueSlides: groups.size,
      notesShare: slides.length ? withNotes / slides.length : 0,
      medianSlides: sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0,
      firstYear: yearList[0]?.year ?? null,
      lastYear: yearList.at(-1)?.year ?? null,
    },
    years: yearList,
    months: [...months.entries()].sort().map(([month, count]) => ({ month, count })),
    weekdays,
    hours,
    curiosities: {
      oldest: brief(byCreated[0]),
      newest: brief(byCreated.at(-1)),
      largest: brief([...decks].sort((a, b) => b.slides - a.slides)[0]),
      busiestYear: busiestYear && { year: busiestYear.year, presentations: busiestYear.presentations },
      busiestMonth: (m => m && { month: m.key, presentations: m.count })(most(months)),
      busiestDay: (d => d && { day: d.key, presentations: d.count })(most(days)),
      longestGap: gap,
      nightShare: decks.length ? night / decks.length : 0,
      weekendShare: decks.length ? (weekdays[5] + weekdays[6]) / decks.length : 0,
      mostReused: reused?.size > 1 ? reused : null,
      wordiest,
      questionSlides: questions,
      thanksSlides: thanks,
      topTitleWords: top(allTitles, 20),
    },
  };
}

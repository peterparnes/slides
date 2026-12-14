import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, day, LANG_NAMES, type Lang } from "./api";

interface Deck {
  id: string;
  name: string;
  created: string;
  slides: number;
  url: string;
}
interface Year {
  year: number;
  presentations: number;
  slides: number;
  words: number;
  averageSlides: number;
  languages: Record<Lang, number>;
  topWords: { word: string; count: number }[];
}
interface Stats {
  totals: {
    presentations: number;
    slides: number;
    words: number;
    uniqueSlides: number;
    notesShare: number;
    medianSlides: number;
    firstYear: number | null;
    lastYear: number | null;
  };
  years: Year[];
  months: { month: string; count: number }[];
  weekdays: number[];
  hours: number[];
  curiosities: {
    oldest: Deck | null;
    newest: Deck | null;
    largest: Deck | null;
    busiestYear: { year: number; presentations: number } | null;
    busiestMonth: { month: string; presentations: number } | null;
    busiestDay: { day: string; presentations: number } | null;
    longestGap: { days: number; from: string; to: string } | null;
    nightShare: number;
    weekendShare: number;
    mostReused: {
      id: number;
      title: string;
      presentation: string;
      size: number;
    } | null;
    wordiest: {
      id: number;
      title: string;
      presentation: string;
      words: number;
    } | null;
    questionSlides: number;
    thanksSlides: number;
    topTitleWords: { word: string; count: number }[];
  };
}

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "maj",
  "jun",
  "jul",
  "aug",
  "sep",
  "okt",
  "nov",
  "dec",
];
const MONTH_NAMES = [
  "januari",
  "februari",
  "mars",
  "april",
  "maj",
  "juni",
  "juli",
  "augusti",
  "september",
  "oktober",
  "november",
  "december",
];
const WEEKDAYS = ["mån", "tis", "ons", "tor", "fre", "lör", "sön"];
const BLUE = "#257de0";
// One hue, light to dark, for counts per month.
const RAMP = ["#dbe9fa", "#b3d1f5", "#84b5ee", "#5598e6", "#257de0", "#1a5fb0"];
const num = (n: number) => n.toLocaleString("sv-SE");
const pct = (x: number) => `${Math.round(x * 100)} %`;
const monthName = (m: string) =>
  `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** A floating note next to the pointer, for the charts' hover. */
function useTip() {
  const [tip, setTip] = useState<{
    x: number;
    y: number;
    text: ReactNode;
  } | null>(null);
  const el = tip && (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-50 rounded-md bg-stone-900 px-2 py-1 text-xs text-white shadow-lg"
      style={{ left: tip.x + 12, top: tip.y + 12 }}
    >
      {tip.text}
    </div>
  );
  const on = (text: ReactNode) => ({
    onPointerMove: (e: React.PointerEvent) =>
      setTip({ x: e.clientX, y: e.clientY, text }),
    onPointerLeave: () => setTip(null),
  });
  return { el, on };
}

/** Bars over the years, with every year in the range shown, also those without any. */
function YearChart({ years }: { years: Year[] }) {
  const [measure, setMeasure] = useState<"presentations" | "slides">(
    "presentations",
  );
  const tip = useTip();
  if (!years.length) return null;
  const first = years[0].year,
    last = years.at(-1)!.year;
  const all = Array.from(
    { length: last - first + 1 },
    (_, i) =>
      years.find((y) => y.year === first + i) ?? {
        year: first + i,
        presentations: 0,
        slides: 0,
      },
  );
  const max = Math.max(1, ...all.map((y) => y[measure]));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const W = 760,
    H = 280,
    left = 40,
    bottom = 24,
    pad = 22,
    plot = H - bottom - pad;
  const slot = (W - left) / all.length;
  const bar = Math.max(4, Math.min(44, slot - 2));
  const peak = all.reduce((a, b) => (b[measure] > a[measure] ? b : a));
  return (
    <section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">När presentationerna skapades</h2>
        <span className="text-sm text-stone-500">
          per år, efter skapad-datum
        </span>
        <div className="ml-auto flex rounded-lg bg-stone-100 p-0.5 text-sm">
          {(["presentations", "slides"] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMeasure(m)}
              className={`rounded-md px-3 py-1 ${measure === m ? "bg-white shadow-sm" : "text-stone-600"}`}
            >
              {m === "presentations" ? "Presentationer" : "Slides"}
            </button>
          ))}
        </div>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`${measure === "presentations" ? "Presentationer" : "Slides"} per år ${first}–${last}`}
      >
        {Array.from({ length: top / step + 1 }, (_, i) => {
          const v = i * step,
            y = pad + plot - (v / top) * plot;
          return (
            <g key={v}>
              <line
                x1={left}
                x2={W}
                y1={y}
                y2={y}
                stroke="#e7e5e4"
                strokeWidth={1}
              />
              <text
                x={left - 6}
                y={y + 4}
                textAnchor="end"
                fontSize={11}
                fill="#78716c"
              >
                {num(v)}
              </text>
            </g>
          );
        })}
        {all.map((y, i) => {
          const h = (y[measure] / top) * plot;
          const x = left + i * slot + (slot - bar) / 2;
          const r = Math.min(4, bar / 2, h);
          const y0 = pad + plot;
          return (
            <g
              key={y.year}
              {...tip.on(
                <>
                  <b>{y.year}</b>: {num(y.presentations)} presentationer,{" "}
                  {num(y.slides)} slides
                </>,
              )}
            >
              <rect
                x={left + i * slot}
                y={pad}
                width={slot}
                height={plot + bottom}
                fill="transparent"
              />
              {h > 0 && (
                <path
                  d={`M${x},${y0} V${y0 - h + r} Q${x},${y0 - h} ${x + r},${y0 - h} H${x + bar - r} Q${x + bar},${y0 - h} ${x + bar},${y0 - h + r} V${y0} Z`}
                  fill={BLUE}
                  className="transition-opacity hover:opacity-80"
                />
              )}
              {y === peak && (
                <text
                  x={x + bar / 2}
                  y={y0 - h - 6}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight={600}
                  fill="#1c1917"
                >
                  {num(y[measure])}
                </text>
              )}
              {(all.length <= 16 || y.year % 2 === 0) && (
                <text
                  x={left + i * slot + slot / 2}
                  y={H - 6}
                  textAnchor="middle"
                  fontSize={11}
                  fill="#78716c"
                >
                  {all.length > 12 ? `'${String(y.year).slice(2)}` : y.year}
                </text>
              )}
            </g>
          );
        })}
        <line
          x1={left}
          x2={W}
          y1={pad + plot}
          y2={pad + plot}
          stroke="#a8a29e"
          strokeWidth={1}
        />
      </svg>
      {tip.el}
    </section>
  );
}

function niceStep(max: number) {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? p * 10;
}

/** Years down, months across: how many presentations were made each month. */
function MonthGrid({
  months,
  years,
}: {
  months: Stats["months"];
  years: Year[];
}) {
  const tip = useTip();
  if (!years.length) return null;
  const counts = new Map(months.map((m) => [m.month, m.count]));
  const max = Math.max(1, ...months.map((m) => m.count));
  const color = (n: number) =>
    n
      ? RAMP[Math.min(RAMP.length - 1, Math.floor((n / max) * RAMP.length))]
      : "#f5f5f4";
  const first = years[0].year,
    last = years.at(-1)!.year;
  const rows = Array.from({ length: last - first + 1 }, (_, i) => last - i);
  return (
    <section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
      <h2 className="mb-3 font-semibold">Månad för månad</h2>
      <div
        className="grid gap-[2px] text-xs"
        style={{ gridTemplateColumns: "3rem repeat(12, minmax(0, 1fr))" }}
      >
        <span />
        {MONTHS.map((m) => (
          <span key={m} className="text-center text-stone-500">
            {m}
          </span>
        ))}
        {rows.map((y) => (
          <Fragment key={y}>
            <span className="pr-2 text-right leading-6 text-stone-500">
              {y}
            </span>
            {MONTHS.map((_, i) => {
              const key = `${y}-${String(i + 1).padStart(2, "0")}`;
              const n = counts.get(key) || 0;
              return (
                <span
                  key={key}
                  className="h-6 rounded-[3px] hover:ring-2 hover:ring-stone-900"
                  style={{ background: color(n) }}
                  {...tip.on(
                    <>
                      {monthName(key)}: <b>{n}</b>{" "}
                      {n === 1 ? "presentation" : "presentationer"}
                    </>,
                  )}
                />
              );
            })}
          </Fragment>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-1 text-xs text-stone-500">
        Färre
        {["#f5f5f4", ...RAMP].map((c) => (
          <span
            key={c}
            className="h-3 w-5 rounded-[2px]"
            style={{ background: c }}
          />
        ))}
        Fler (som mest {max} på en månad)
      </div>
      {tip.el}
    </section>
  );
}

/** Small bars: weekdays or hours of the day. */
function Small({
  title,
  values,
  labels,
  every = 1,
  unit,
}: {
  title: string;
  values: number[];
  labels: string[];
  every?: number;
  unit: (i: number) => string;
}) {
  const tip = useTip();
  const max = Math.max(1, ...values);
  return (
    <section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
      <h2 className="mb-3 font-semibold">{title}</h2>
      <div className="flex h-32 items-end gap-[2px]">
        {values.map((v, i) => (
          <div
            key={i}
            className="flex h-full flex-1 items-end"
            {...tip.on(
              <>
                {unit(i)}: <b>{v}</b>{" "}
                {v === 1 ? "presentation" : "presentationer"}
              </>,
            )}
          >
            <div
              className="w-full rounded-t-[4px] hover:opacity-80"
              style={{
                height: `${(v / max) * 100}%`,
                minHeight: v ? 2 : 0,
                background: BLUE,
              }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-[2px] text-xs text-stone-500">
        {labels.map((l, i) => (
          <span key={i} className="flex-1 text-center">
            {i % every === 0 ? l : ""}
          </span>
        ))}
      </div>
      {tip.el}
    </section>
  );
}

function Tile({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-sm text-stone-500">{label}</div>
    </div>
  );
}

function Fact({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 rounded-xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
      <span className="text-2xl" aria-hidden>
        {icon}
      </span>
      <span className="text-sm leading-relaxed">{children}</span>
    </li>
  );
}

const Link = ({ deck }: { deck: Deck }) => (
  <a
    href={deck.url}
    target="_blank"
    rel="noreferrer"
    className="font-medium underline"
  >
    {deck.name}
  </a>
);

export default function StatsPage({ onLogout }: { onLogout: () => void }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Stats>("stats")
      .then(setStats)
      .catch((e) =>
        e.status === 401 ? onLogout() : setError((e as Error).message),
      );
  }, [onLogout]);

  const share = useMemo(
    () =>
      stats?.years.map((y) => {
        const known = y.languages.sv + y.languages.en;
        return known ? y.languages.sv / known : null;
      }),
    [stats],
  );

  const t = stats?.totals,
    c = stats?.curiosities;
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-stone-200 bg-stone-100/95 backdrop-blur">
        <div className="mx-auto flex max-w-screen-xl items-center gap-3 px-4 py-3">
          <a
            href="#"
            className="rounded-lg px-2 py-1 text-sm hover:bg-stone-200"
          >
            ← Slides
          </a>
          <h1 className="text-lg font-semibold">Statistik</h1>
        </div>
      </header>
      <main className="mx-auto max-w-screen-xl space-y-4 px-4 py-4">
        {error && <p className="text-red-700">{error}</p>}
        {!stats && !error && <p className="text-stone-500">Räknar …</p>}
        {stats && !t!.presentations && (
          <p className="py-16 text-center text-stone-500">
            Inga presentationer än. Synka först.
          </p>
        )}
        {stats && t!.presentations > 0 && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Tile value={num(t!.presentations)} label="presentationer" />
              <Tile value={num(t!.slides)} label="slides" />
              <Tile value={num(t!.uniqueSlides)} label="unika slides" />
              <Tile value={num(t!.words)} label="ord på slides" />
              <Tile
                value={t!.medianSlides}
                label="slides i en typisk presentation"
              />
              <Tile
                value={
                  t!.firstYear === t!.lastYear
                    ? t!.firstYear
                    : `${t!.firstYear}–${String(t!.lastYear).slice(2)}`
                }
                label={`${(t!.lastYear ?? 0) - (t!.firstYear ?? 0) + 1} år av presentationer`}
              />
            </div>

            <YearChart years={stats.years} />

            <div className="grid gap-4 lg:grid-cols-2">
              <MonthGrid months={stats.months} years={stats.years} />
              <div className="grid gap-4">
                <Small
                  title="Veckodag"
                  values={stats.weekdays}
                  labels={WEEKDAYS}
                  unit={(i) => WEEKDAYS[i]}
                />
                <Small
                  title="Tid på dygnet"
                  values={stats.hours}
                  labels={stats.hours.map((_, h) => String(h).padStart(2, "0"))}
                  every={3}
                  unit={(h) =>
                    `kl ${String(h).padStart(2, "0")}–${String((h + 1) % 24).padStart(2, "0")}`
                  }
                />
              </div>
            </div>

            <h2 className="pt-2 text-lg font-semibold">Kuriosa</h2>
            <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {c!.oldest && (
                <Fact icon="🦕">
                  Äldst är <Link deck={c!.oldest} />, skapad{" "}
                  {day(c!.oldest.created)}.
                </Fact>
              )}
              {c!.largest && (
                <Fact icon="🐘">
                  Störst är <Link deck={c!.largest} /> med{" "}
                  {num(c!.largest.slides)} slides.
                </Fact>
              )}
              {c!.busiestYear && (
                <Fact icon="🔥">
                  Flitigast var {c!.busiestYear.year} med{" "}
                  {c!.busiestYear.presentations} nya presentationer
                  {c!.busiestMonth && (
                    <>
                      , och flest på en månad blev det i{" "}
                      {monthName(c!.busiestMonth.month)} (
                      {c!.busiestMonth.presentations} st)
                    </>
                  )}
                  .
                </Fact>
              )}
              {c!.busiestDay && c!.busiestDay.presentations > 1 && (
                <Fact icon="⚡">
                  Den {day(c!.busiestDay.day)} skapades{" "}
                  {c!.busiestDay.presentations} presentationer på en och samma
                  dag.
                </Fact>
              )}
              {c!.longestGap && c!.longestGap.days > 1 && (
                <Fact icon="🏝️">
                  Längsta pausen utan en ny presentation var{" "}
                  {num(c!.longestGap.days)} dagar, från{" "}
                  {day(c!.longestGap.from)} till {day(c!.longestGap.to)}.
                </Fact>
              )}
              {c!.mostReused && (
                <Fact icon="♻️">
                  Mest återanvänd är ”{c!.mostReused.title || "Utan titel"}”,
                  som finns i {c!.mostReused.size} nästan lika versioner.
                </Fact>
              )}
              <Fact icon="🦉">
                {pct(c!.nightShare)} av presentationerna skapades mellan 22 och
                05, och {pct(c!.weekendShare)} på en helg.
              </Fact>
              <Fact icon="📝">
                {pct(t!.notesShare)} av alla slides har talaranteckningar.
              </Fact>
              {(c!.questionSlides > 0 || c!.thanksSlides > 0) && (
                <Fact icon="🙋">
                  {num(c!.thanksSlides)} slides börjar med ”Tack” och{" "}
                  {num(c!.questionSlides)} med ”Frågor” eller ”Questions”.
                </Fact>
              )}
              {c!.wordiest && c!.wordiest.words > 0 && (
                <Fact icon="📚">
                  Pratigast är ”{c!.wordiest.title || "Utan titel"}” i{" "}
                  {c!.wordiest.presentation}, med {num(c!.wordiest.words)} ord
                  på en slide.
                </Fact>
              )}
            </ul>

            {c!.topTitleWords.length > 0 && (
              <section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
                <h2 className="mb-3 font-semibold">
                  Vanligaste orden i rubrikerna
                </h2>
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
                  {c!.topTitleWords.map((w) => (
                    <a
                      key={w.word}
                      href={`#sok=${encodeURIComponent(w.word)}`}
                      title={`${num(w.count)} slides – sök`}
                      className="hover:underline"
                      style={{
                        fontSize: `${0.85 + (w.count / c!.topTitleWords[0].count) * 1.1}rem`,
                      }}
                    >
                      {w.word}
                    </a>
                  ))}
                </div>
              </section>
            )}

            <section className="overflow-x-auto rounded-xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
              <h2 className="mb-3 font-semibold">År för år</h2>
              <table className="w-full text-sm">
                <thead className="text-left text-stone-500">
                  <tr>
                    <th className="py-1 pr-4 font-normal">År</th>
                    <th className="py-1 pr-4 text-right font-normal">
                      Presentationer
                    </th>
                    <th className="py-1 pr-4 text-right font-normal">Slides</th>
                    <th className="py-1 pr-4 text-right font-normal">Snitt</th>
                    <th className="py-1 pr-4 text-right font-normal">
                      {LANG_NAMES.sv}
                    </th>
                    <th className="py-1 font-normal">
                      Vanligaste orden i rubrikerna
                    </th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {[...stats.years].reverse().map((y) => {
                    const sv = share![stats.years.indexOf(y)];
                    return (
                      <tr key={y.year} className="border-t border-stone-100">
                        <td className="py-1.5 pr-4 font-medium">{y.year}</td>
                        <td className="py-1.5 pr-4 text-right">
                          {num(y.presentations)}
                        </td>
                        <td className="py-1.5 pr-4 text-right">
                          {num(y.slides)}
                        </td>
                        <td className="py-1.5 pr-4 text-right">
                          {String(y.averageSlides).replace(".", ",")}
                        </td>
                        <td className="py-1.5 pr-4 text-right">
                          {sv === null ? "–" : pct(sv)}
                        </td>
                        <td className="py-1.5 text-stone-600">
                          {y.topWords.map((w) => w.word).join(", ")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

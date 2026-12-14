import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  day,
  imageUrl,
  LANG_NAMES,
  when,
  type Lang,
  type Presentation,
  type Slide,
  type SyncStatus,
  yearOf,
} from "./api";
import SlideDialog from "./SlideDialog";
import Basket, { useBasket } from "./Basket";
import Settings from "./Settings";
import SyncPanel from "./SyncPanel";

const PAGE = 120;
const SIZES = [160, 220, 300, 420];

export default function Browser({ onLogout }: { onLogout: () => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [lang, setLang] = useState<Lang | "">("");
  const [presentation, setPresentation] = useState("");
  const [fromYear, setFromYear] = useState("");
  const [toYear, setToYear] = useState("");
  const [grouped, setGrouped] = useState(true);
  const [size, setSize] = useState(
    () => Number(localStorage.getItem("slides.size")) || 1,
  );
  const [slides, setSlides] = useState<Slide[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [presentations, setPresentations] = useState<Presentation[]>([]);
  const [languages, setLanguages] = useState<Record<string, number>>({});
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [showBasket, setShowBasket] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState("");
  const basket = useBasket();
  const sentinel = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const lastDone = useRef(0);

  // A word clicked on the statistics page arrives as #sok=word.
  useEffect(() => {
    const take = () => {
      const m = /^#sok=(.*)$/.exec(location.hash);
      if (!m) return;
      setQ(decodeURIComponent(m[1]));
      history.replaceState(null, "", location.pathname + location.search);
    };
    take();
    addEventListener("hashchange", take);
    return () => removeEventListener("hashchange", take);
  }, []);

  // Searching starts a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => localStorage.setItem("slides.size", String(size)), [size]);

  const params = useCallback(
    (offset: number) =>
      new URLSearchParams({
        q: query,
        lang,
        presentation,
        from: fromYear,
        to: toYear,
        grouped: grouped ? "1" : "0",
        offset: String(offset),
        limit: String(PAGE),
      }),
    [query, lang, presentation, fromYear, toYear, grouped],
  );

  const load = useCallback(
    async (offset: number) => {
      const id = ++request.current;
      setLoading(true);
      try {
        const r = await api<{ total: number; slides: Slide[] }>(
          "slides?" + params(offset),
        );
        if (id !== request.current) return;
        setTotal(r.total);
        setSlides((prev) => (offset ? [...prev, ...r.slides] : r.slides));
      } catch (e) {
        if ((e as { status?: number }).status === 401) onLogout();
        else setToast((e as Error).message);
      } finally {
        if (id === request.current) setLoading(false);
      }
    },
    [params, onLogout],
  );

  useEffect(() => {
    load(0);
  }, [load]);

  const refreshMeta = useCallback(() => {
    api<{ presentations: Presentation[]; languages: Record<string, number> }>(
      "presentations",
    ).then((r) => {
      setPresentations(r.presentations);
      setLanguages(r.languages);
    });
    api<SyncStatus>("sync").then(setSync);
  }, []);
  useEffect(refreshMeta, [refreshMeta]);

  // While a sync runs, follow it and reload the grid when it ends.
  useEffect(() => {
    if (!sync?.running) return;
    const t = setInterval(async () => {
      const s = await api<SyncStatus>("sync");
      setSync(s);
      // Each finished presentation shows up in the list and the counts right away.
      if (s.done !== lastDone.current) {
        lastDone.current = s.done;
        refreshMeta();
        // Only while the first page is shown, so a scrolled grid does not jump.
        if (window.scrollY < 400) load(0);
      }
      if (!s.running) {
        refreshMeta();
        load(0);
      }
    }, 1500);
    return () => clearInterval(t);
  }, [sync?.running, refreshMeta, load]);

  // More slides when the end of the grid comes into view.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !loading && slides.length < total)
        load(slides.length);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, slides.length, total, load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  async function startSync() {
    try {
      setSync(await api<SyncStatus>("sync", "POST"));
    } catch (e) {
      setToast((e as Error).message);
    }
  }

  // The years there are presentations from, and those inside the chosen years.
  const years = [...new Set(presentations.map(yearOf))].sort((a, b) => a - b);
  const inYears = (p: Presentation) =>
    (!fromYear || yearOf(p) >= Number(fromYear)) &&
    (!toYear || yearOf(p) <= Number(toYear));
  const shown = presentations.filter(inYears);
  function chooseYears(from: string, to: string) {
    // Choosing a start after the end (or an end before the start) moves the other along.
    if (from && to && Number(from) > Number(to)) {
      if (from !== fromYear) to = from;
      else from = to;
    }
    setFromYear(from);
    setToYear(to);
    const chosen = presentations.find((p) => p.id === presentation);
    if (
      chosen &&
      ((from && yearOf(chosen) < Number(from)) ||
        (to && yearOf(chosen) > Number(to)))
    )
      setPresentation("");
  }

  const index = open === null ? -1 : slides.findIndex((s) => s.id === open);
  const chip = (active: boolean) =>
    `rounded-full px-3 py-1 text-sm whitespace-nowrap ${active ? "bg-stone-900 text-white" : "bg-white text-stone-700 hover:bg-stone-200"}`;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-stone-200 bg-stone-100/95 backdrop-blur">
        <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-3 px-4 py-3">
          <h1 className="text-lg font-semibold">Slides</h1>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Sök i titel, text och anteckningar …"
            className="min-w-56 flex-1 rounded-lg border border-stone-300 bg-white px-3 py-2"
            aria-label="Sök"
          />
          <select
            value={presentation}
            onChange={(e) => setPresentation(e.target.value)}
            className="max-w-64 rounded-lg border border-stone-300 bg-white px-2 py-2 text-sm"
            aria-label="Presentation"
          >
            <option value="">Alla presentationer ({shown.length})</option>
            {shown.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {day(p.modified)}
              </option>
            ))}
          </select>
          <a
            href="#statistik"
            className="rounded-lg px-3 py-2 text-sm hover:bg-stone-200"
          >
            Statistik
          </a>
          <button
            onClick={() => setShowBasket(true)}
            className="rounded-lg bg-amber-400 px-3 py-2 text-sm font-medium hover:bg-amber-300"
          >
            Korg ({basket.items.length})
          </button>
          <button
            onClick={() => setShowSettings(true)}
            className="rounded-lg px-2 py-2 text-sm hover:bg-stone-200"
            aria-label="Inställningar"
          >
            ⚙︎
          </button>
        </div>
        <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-2 px-4 pb-3">
          <button className={chip(lang === "")} onClick={() => setLang("")}>
            Alla språk
          </button>
          {(Object.keys(LANG_NAMES) as Lang[]).map((l) => (
            <button
              key={l}
              className={chip(lang === l)}
              onClick={() => setLang(lang === l ? "" : l)}
            >
              {LANG_NAMES[l]}{" "}
              <span className="opacity-60">{languages[l] || 0}</span>
            </button>
          ))}
          <span className="ml-2 flex items-center gap-1 text-sm">
            <select
              value={fromYear}
              onChange={(e) => chooseYears(e.target.value, toYear)}
              className={`rounded-lg border px-2 py-1 ${fromYear ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 bg-white"}`}
              aria-label="Från år"
            >
              <option value="">Från år</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  Från {y}
                </option>
              ))}
            </select>
            –
            <select
              value={toYear}
              onChange={(e) => chooseYears(fromYear, e.target.value)}
              className={`rounded-lg border px-2 py-1 ${toYear ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 bg-white"}`}
              aria-label="Till år"
            >
              <option value="">Till år</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  Till {y}
                </option>
              ))}
            </select>
            {(fromYear || toYear) && (
              <button
                onClick={() => chooseYears("", "")}
                className="rounded-full px-2 text-stone-500 hover:bg-stone-200"
                aria-label="Alla år"
                title="Alla år"
              >
                ✕
              </button>
            )}
          </span>
          <label className="ml-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={grouped}
              onChange={(e) => setGrouped(e.target.checked)}
            />
            Gruppera nästan lika
          </label>
          <label className="ml-2 flex items-center gap-2 text-sm">
            Storlek
            <input
              type="range"
              min={0}
              max={SIZES.length - 1}
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
            />
          </label>
          <span className="ml-auto text-sm text-stone-500">
            {sync?.running
              ? `Synkar ${Math.min(sync.done + 1, sync.total || 1)}/${sync.total || "…"}`
              : sync?.lastSync
                ? `Synkad ${when(sync.lastSync)}`
                : sync?.connected === false
                  ? "Google är inte anslutet"
                  : "Inte synkad än"}
          </span>
          <button
            onClick={startSync}
            disabled={sync?.running}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1 text-sm hover:bg-stone-50 disabled:opacity-50"
          >
            Synka nu
          </button>
        </div>
        {sync?.running && <SyncPanel sync={sync} />}
        {sync?.error && !sync.running && (
          <p className="mx-auto max-w-screen-2xl px-4 pb-2 text-sm text-red-700">
            {sync.error}
          </p>
        )}
      </header>

      <main className="mx-auto max-w-screen-2xl px-4 py-4">
        <p className="mb-3 text-sm text-stone-500">
          {total}{" "}
          {grouped
            ? "slides (nästan lika visas en gång, nyaste först)"
            : "slides"}
          {(fromYear || toYear) &&
            ` från presentationer gjorda ${
              fromYear === toYear
                ? fromYear
                : fromYear && toYear
                  ? `${fromYear}–${toYear}`
                  : fromYear
                    ? `${fromYear} och senare`
                    : `${toYear} och tidigare`
            }`}
        </p>
        <ul
          className="grid gap-4"
          style={{
            gridTemplateColumns: `repeat(auto-fill, minmax(${SIZES[size]}px, 1fr))`,
          }}
        >
          {slides.map((s) => (
            <li key={s.id} className="group relative">
              <button
                onClick={() => setOpen(s.id)}
                className="block w-full text-left"
              >
                <img
                  src={imageUrl(s.id, "s")}
                  alt={s.title}
                  loading="lazy"
                  className="aspect-video w-full rounded-lg bg-white object-contain shadow-sm ring-1 ring-stone-200 transition group-hover:ring-2 group-hover:ring-stone-900"
                />
                <span className="mt-1 block truncate text-sm font-medium">
                  {s.title || "Utan titel"}
                </span>
                <span className="block truncate text-xs text-stone-500">
                  {s.presentation} · {day(s.modified)}
                </span>
              </button>
              {s.groupSize > 1 && (
                <span
                  className="absolute top-2 left-2 rounded-full bg-stone-900/80 px-2 py-0.5 text-xs text-white"
                  title="Antal nästan lika versioner"
                >
                  {s.groupSize} versioner
                </span>
              )}
              <button
                onClick={() => basket.toggle(s)}
                className={`absolute top-2 right-2 rounded-full px-2 py-0.5 text-xs font-medium shadow ${
                  basket.has(s.id)
                    ? "bg-amber-400"
                    : "bg-white/90 opacity-0 group-hover:opacity-100 focus:opacity-100"
                }`}
                aria-pressed={basket.has(s.id)}
              >
                {basket.has(s.id) ? "I korgen" : "+ Korg"}
              </button>
            </li>
          ))}
        </ul>
        <div ref={sentinel} className="h-16" />
        {!loading && !slides.length && (
          <p className="py-16 text-center text-stone-500">
            {sync?.running
              ? "Slides dyker upp här allt eftersom presentationerna blir klara."
              : sync?.lastSync
                ? "Inga slides matchar."
                : "Inga slides än. Tryck på Synka nu."}
          </p>
        )}
      </main>

      {index >= 0 && (
        <SlideDialog
          slide={slides[index]}
          onClose={() => setOpen(null)}
          onPrev={index > 0 ? () => setOpen(slides[index - 1].id) : undefined}
          onNext={
            index < slides.length - 1
              ? () => setOpen(slides[index + 1].id)
              : undefined
          }
          onOpen={setOpen}
          basket={basket}
          toast={setToast}
          onLanguage={(updated) =>
            setSlides((list) =>
              list.map((x) =>
                x.id === updated.id ? { ...x, lang: updated.lang } : x,
              ),
            )
          }
        />
      )}
      {showBasket && (
        <Basket
          basket={basket}
          onClose={() => setShowBasket(false)}
          toast={setToast}
        />
      )}
      {showSettings && (
        <Settings onClose={() => setShowSettings(false)} onLogout={onLogout} />
      )}
      {toast && (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-stone-900 px-4 py-2 text-sm text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

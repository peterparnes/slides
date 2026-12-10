import { useEffect, useState } from "react";
import {
  api,
  copyPicture,
  day,
  imageUrl,
  LANG_NAMES,
  type Lang,
  type Slide,
} from "./api";
import Modal from "./Modal";
import type { BasketState } from "./Basket";

interface Props {
  slide: Slide;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  onOpen: (id: number) => void;
  basket: BasketState;
  toast: (m: string) => void;
  onLanguage: (s: Slide) => void;
}

export default function SlideDialog({
  slide,
  onClose,
  onPrev,
  onNext,
  basket,
  toast,
  onLanguage,
}: Props) {
  const [current, setCurrent] = useState<Slide>(slide);
  const [versions, setVersions] = useState<Slide[]>([]);

  useEffect(() => {
    setCurrent(slide);
    api<Slide>(`slides/${slide.id}`).then(setCurrent);
    if (slide.groupSize > 1)
      api<{ versions: Slide[] }>(`slides/${slide.id}/versions`).then((r) =>
        setVersions(r.versions),
      );
    else setVersions([]);
  }, [slide]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("select, input, textarea")) return;
      if (e.key === "ArrowLeft" && onPrev) onPrev();
      if (e.key === "ArrowRight" && onNext) onNext();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onPrev, onNext]);

  async function copy() {
    try {
      await copyPicture(current.id);
      toast("Bilden är kopierad. Klistra in den i din presentation.");
    } catch {
      toast("Kunde inte kopiera. Högerklicka på bilden och välj Kopiera bild.");
    }
  }

  async function setLang(lang: string) {
    const updated = await api<Slide>(`slides/${current.id}/language`, "POST", {
      lang,
    });
    setCurrent(updated);
    onLanguage(updated);
  }

  const button =
    "rounded-lg border border-stone-300 px-3 py-2 text-sm hover:bg-stone-50";
  return (
    <Modal onClose={onClose} wide>
      <div className="grid gap-0 lg:grid-cols-[1fr_22rem]">
        <div className="relative flex items-center bg-stone-900 p-4">
          <img
            src={imageUrl(current.id, "l")}
            alt={current.title}
            className="mx-auto max-h-[78vh] w-full object-contain"
          />
          {onPrev && (
            <button
              onClick={onPrev}
              className="absolute top-1/2 left-2 rounded-full bg-white/80 px-3 py-2"
              aria-label="Föregående"
            >
              ‹
            </button>
          )}
          {onNext && (
            <button
              onClick={onNext}
              className="absolute top-1/2 right-2 rounded-full bg-white/80 px-3 py-2"
              aria-label="Nästa"
            >
              ›
            </button>
          )}
        </div>
        <aside className="space-y-4 p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">
                {current.title || "Utan titel"}
              </h2>
              <p className="text-sm text-stone-500">
                {current.presentation}, slide {current.position + 1} ·{" "}
                {day(current.modified)}
              </p>
            </div>
            <button
              onClick={onClose}
              className="px-2 text-xl"
              aria-label="Stäng"
            >
              ×
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={copy}
              className="rounded-lg bg-stone-900 px-3 py-2 text-sm text-white hover:bg-stone-700"
            >
              Kopiera bild
            </button>
            <a
              href={current.url}
              target="_blank"
              rel="noreferrer"
              className={button}
            >
              Öppna i Slides
            </a>
            <button onClick={() => basket.toggle(current)} className={button}>
              {basket.has(current.id) ? "Ta ur korgen" : "Lägg i korg"}
            </button>
          </div>
          <p className="text-xs text-stone-500">
            Redigerbar kopia: Öppna i Slides, markera sliden i listan till
            vänster, Ctrl+C, och klistra in i din presentation.
          </p>
          <label className="flex items-center gap-2 text-sm">
            Språk
            <select
              value={current.lang}
              onChange={(e) =>
                setLang(
                  e.target.value === current.detectedLang ? "" : e.target.value,
                )
              }
              className="rounded border border-stone-300 px-2 py-1"
            >
              {(Object.keys(LANG_NAMES) as Lang[]).map((l) => (
                <option key={l} value={l}>
                  {LANG_NAMES[l]}
                  {l === current.detectedLang ? " (gissat)" : ""}
                </option>
              ))}
            </select>
          </label>
          {current.body && (
            <section>
              <h3 className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
                Text
              </h3>
              <p className="text-sm whitespace-pre-line">{current.body}</p>
            </section>
          )}
          {current.notes && (
            <section>
              <h3 className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
                Anteckningar
              </h3>
              <p className="text-sm whitespace-pre-line">{current.notes}</p>
            </section>
          )}
          {versions.length > 1 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase">
                {versions.length} versioner, nyaste först
              </h3>
              <ul className="space-y-2">
                {versions.map((v) => (
                  <li key={v.id}>
                    <button
                      onClick={() => setCurrent(v)}
                      className={`flex w-full gap-2 rounded-lg p-1 text-left hover:bg-stone-100 ${v.id === current.id ? "bg-stone-100 ring-1 ring-stone-400" : ""}`}
                    >
                      <img
                        src={imageUrl(v.id, "s")}
                        alt=""
                        className="aspect-video w-24 rounded object-contain ring-1 ring-stone-200"
                      />
                      <span className="min-w-0 text-xs">
                        <span className="block truncate font-medium">
                          {v.presentation}
                        </span>
                        <span className="text-stone-500">
                          {day(v.modified)} · slide {v.position + 1}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </Modal>
  );
}

import { useEffect, useState } from "react";
import { api, imageUrl, type Slide } from "./api";
import Modal from "./Modal";

type Item = Pick<Slide, "id" | "title" | "presentation" | "position">;
export interface BasketState {
  items: Item[];
  has: (id: number) => boolean;
  toggle: (s: Item) => void;
  move: (id: number, step: number) => void;
  clear: () => void;
}

// The basket lives in the browser, so it survives a reload.
export function useBasket(): BasketState {
  const [items, setItems] = useState<Item[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("slides.basket") || "[]");
    } catch {
      return [];
    }
  });
  useEffect(
    () => localStorage.setItem("slides.basket", JSON.stringify(items)),
    [items],
  );
  return {
    items,
    has: (id) => items.some((i) => i.id === id),
    toggle: (s) =>
      setItems((list) =>
        list.some((i) => i.id === s.id)
          ? list.filter((i) => i.id !== s.id)
          : [
              ...list,
              {
                id: s.id,
                title: s.title,
                presentation: s.presentation,
                position: s.position,
              },
            ],
      ),
    move: (id, step) =>
      setItems((list) => {
        const i = list.findIndex((x) => x.id === id),
          j = i + step;
        if (i < 0 || j < 0 || j >= list.length) return list;
        const next = [...list];
        [next[i], next[j]] = [next[j], next[i]];
        return next;
      }),
    clear: () => setItems([]),
  };
}

export default function Basket({
  basket,
  onClose,
  toast,
}: {
  basket: BasketState;
  onClose: () => void;
  toast: (m: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ url: string; title: string } | null>(null);

  async function create() {
    setBusy(true);
    try {
      const r = await api<{ url: string; title: string }>("basket", "POST", {
        slideIds: basket.items.map((i) => i.id),
        title,
      });
      setMade(r);
      window.open(r.url, "_blank", "noreferrer");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose}>
      <div className="space-y-4 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">
            Korg ({basket.items.length})
          </h2>
          <button onClick={onClose} className="px-2 text-xl" aria-label="Stäng">
            ×
          </button>
        </div>
        {basket.items.length ? (
          <ol className="space-y-2">
            {basket.items.map((item, i) => (
              <li key={item.id} className="flex items-center gap-3">
                <img
                  src={imageUrl(item.id, "s")}
                  alt=""
                  className="aspect-video w-28 rounded object-contain ring-1 ring-stone-200"
                />
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block truncate font-medium">
                    {item.title || "Utan titel"}
                  </span>
                  <span className="block truncate text-stone-500">
                    {item.presentation}, slide {item.position + 1}
                  </span>
                </span>
                <button
                  disabled={i === 0}
                  onClick={() => basket.move(item.id, -1)}
                  className="px-1 disabled:opacity-30"
                  aria-label="Flytta upp"
                >
                  ↑
                </button>
                <button
                  disabled={i === basket.items.length - 1}
                  onClick={() => basket.move(item.id, 1)}
                  className="px-1 disabled:opacity-30"
                  aria-label="Flytta ner"
                >
                  ↓
                </button>
                <button
                  onClick={() => basket.toggle(item)}
                  className="px-1 text-stone-500"
                  aria-label="Ta bort"
                >
                  ×
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-stone-500">
            Korgen är tom. Lägg till slides med + Korg.
          </p>
        )}
        <label className="block text-sm">
          Namn på den nya presentationen
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={`Urval ${new Date().toISOString().slice(0, 10)}`}
            className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
          />
        </label>
        <p className="text-xs text-stone-500">
          Varje slide blir en helsidesbild i en ny Google Slides-presentation i
          din Drive, med en länk till källan i anteckningarna.
        </p>
        <div className="flex gap-2">
          <button
            onClick={create}
            disabled={busy || !basket.items.length}
            className="rounded-lg bg-stone-900 px-4 py-2 text-sm text-white disabled:opacity-50"
          >
            {busy ? "Skapar …" : "Skapa presentation"}
          </button>
          <button
            onClick={basket.clear}
            disabled={!basket.items.length}
            className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50"
          >
            Töm korgen
          </button>
        </div>
        {made && (
          <p className="text-sm">
            Klar:{" "}
            <a
              href={made.url}
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              {made.title}
            </a>
          </p>
        )}
      </div>
    </Modal>
  );
}

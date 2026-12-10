import { useEffect, useState } from "react";
import { when, type SyncStatus } from "./api";

const minutes = (s: number) =>
  s < 90
    ? "under 2 min"
    : s < 3600
      ? `ca ${Math.round(s / 60)} min`
      : `ca ${(s / 3600).toFixed(1).replace(".", ",")} h`;
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("sv-SE", {
    hour: "2-digit",
    minute: "2-digit",
  });

/** What the sync is doing right now, under the header, with the latest presentations it read. */
export default function SyncPanel({ sync }: { sync: SyncStatus }) {
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!sync.waiting) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [sync.waiting]);

  const overall = sync.total
    ? (sync.done + (sync.steps ? sync.step / sync.steps : 0)) / sync.total
    : 0;
  const left = sync.waiting
    ? Math.max(0, Math.ceil((Date.parse(sync.waiting.until) - now) / 1000))
    : 0;

  return (
    <div
      className="border-t border-stone-200 bg-white"
      role="status"
      aria-live="polite"
    >
      <div className="mx-auto max-w-screen-2xl space-y-2 px-4 py-3 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <strong>
            Synkar{" "}
            {sync.total
              ? `${Math.min(sync.done + 1, sync.total)} av ${sync.total}`
              : ""}
          </strong>
          {sync.current && (
            <span className="max-w-xl truncate">“{sync.current}”</span>
          )}
          {sync.phaseText && (
            <span className="text-stone-600">
              {sync.phaseText}
              {sync.steps > 0 && sync.step > 0 && ` ${sync.step}/${sync.steps}`}
            </span>
          )}
          <span className="ml-auto text-stone-500">
            {sync.succeeded} klara
            {sync.failed > 0 && (
              <span className="text-red-700">, {sync.failed} fel</span>
            )}
            {sync.slidesRead > 0 && ` · ${sync.slidesRead} slides`}
            {sync.remainingSeconds !== null &&
              sync.remainingSeconds > 0 &&
              ` · ${minutes(sync.remainingSeconds)} kvar`}
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-stone-200">
          <div
            className="h-full rounded-full bg-amber-400 transition-[width] duration-500"
            style={{ width: `${Math.round(overall * 100)}%` }}
          />
        </div>
        {sync.waiting && (
          <p className="text-amber-800">
            {sync.waiting.reason === "quota"
              ? `Google begränsar antalet anrop per minut. Väntar ${left} s och försöker igen (försök ${sync.waiting.attempt} av 5).`
              : `Google svarade med ett tillfälligt fel. Väntar ${left} s och försöker igen.`}
          </p>
        )}
        {sync.recent.length > 0 && (
          <div>
            <button
              onClick={() => setOpen(!open)}
              className="text-stone-600 underline"
              aria-expanded={open}
            >
              {open ? "Dölj senaste" : `Visa senaste (${sync.recent.length})`}
            </button>
            {open && (
              <ul className="mt-2 max-h-56 space-y-1 overflow-auto">
                {sync.recent.map((r, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="text-stone-400 tabular-nums">
                      {clock(r.time)}
                    </span>
                    <span className={r.ok ? "text-green-700" : "text-red-700"}>
                      {r.ok ? "✓" : "✕"}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    <span className="text-stone-500">
                      {r.ok ? `${r.slides} slides · ${r.seconds} s` : r.error}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {sync.started && (
          <p className="text-xs text-stone-400">
            Startade {when(sync.started)}
          </p>
        )}
      </div>
    </div>
  );
}

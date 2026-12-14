// Calls to the service. A session cookie is set at login; writes carry the CSRF token.
let csrf = "";
export const setCsrf = (token: string) => (csrf = token);

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    headers:
      method === "GET"
        ? {}
        : { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new ApiError(data.error || "Något gick fel.", response.status);
  return data as T;
}

export type Lang = "sv" | "en" | "other" | "unknown";
export const LANG_NAMES: Record<Lang, string> = {
  sv: "Svenska",
  en: "Engelska",
  other: "Övrigt",
  unknown: "Okänt",
};

export interface Slide {
  id: number;
  presentationId: string;
  presentation: string;
  created: string | null;
  modified: string;
  position: number;
  title: string;
  lang: Lang;
  groupId: number | null;
  groupSize: number;
  width: number;
  height: number;
  url: string;
  body?: string;
  notes?: string;
  detectedLang?: Lang;
}

export interface Presentation {
  id: string;
  name: string;
  created: string | null;
  modified: string;
  url: string;
  lang: Lang;
  slideCount: number;
  synced: string | null;
  error: string | null;
}

export interface SyncStatus {
  running: boolean;
  started: string | null;
  finished: string | null;
  done: number;
  total: number;
  current: string;
  error: string | null;
  lastSync: string | null;
  connected: boolean;
  phase: string;
  phaseText?: string;
  step: number;
  steps: number;
  waiting: {
    until: string;
    reason: "quota" | "server";
    attempt: number;
  } | null;
  succeeded: number;
  failed: number;
  slidesRead: number;
  remainingSeconds: number | null;
  recent: {
    time: string;
    name: string;
    ok: boolean;
    slides?: number;
    seconds?: number;
    error?: string;
  }[];
}

/** The year a presentation was made (the year it was changed, until the created date is known). */
export const yearOf = (p: { created: string | null; modified: string }) =>
  Number((p.created || p.modified).slice(0, 4));

export const imageUrl = (id: number, size: "s" | "l") =>
  `/api/images/${id}-${size}.webp`;
export const day = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");
export const when = (iso: string) =>
  new Date(iso).toLocaleString("sv-SE", {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Puts a slide's large picture on the clipboard as PNG, for pasting into any presentation. */
export async function copyPicture(id: number) {
  const png = (async () => {
    const blob = await (await fetch(imageUrl(id, "l"))).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) =>
          b ? resolve(b) : reject(new Error("Bilden kunde inte skapas.")),
        "image/png",
      ),
    );
  })();
  // Safari wants the promise itself, handed over while the click is still being handled.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

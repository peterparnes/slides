import { useEffect, useState } from "react";
import { api } from "./api";

// Claude or ChatGPT sent Peter here to approve the MCP connection.
export default function ConnectRequest({ id }: { id: string }) {
  const [request, setRequest] = useState<{
    client: string;
    app: string;
    redirect: string;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ client: string; app: string; redirect: string }>(
      "oauth/request?id=" + encodeURIComponent(id),
    )
      .then(setRequest)
      .catch((e) => setMessage(e.message));
  }, [id]);

  async function decide(allow: boolean) {
    setBusy(true);
    try {
      const { redirect } = await api<{ redirect: string }>(
        "oauth/decide",
        "POST",
        { id, allow },
      );
      setMessage(allow ? "Godkänt. Du skickas tillbaka …" : "Nekat.");
      location.assign(redirect);
    } catch (e) {
      setMessage((e as Error).message);
      setBusy(false);
    }
  }

  const app =
    request?.app === "program på datorn"
      ? "ett program på din dator"
      : request?.app;
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold">Koppla till Slides</h1>
        {request ? (
          <>
            <p>
              <strong>{app}</strong> ({request.client}) vill söka bland dina
              slides, visa dem och skapa nya presentationer av valda slides.
            </p>
            <p className="text-sm text-stone-500">
              Svaret skickas till {request.redirect}.
            </p>
            <div className="flex gap-3">
              <button
                disabled={busy}
                onClick={() => decide(true)}
                className="rounded-lg bg-stone-900 px-4 py-2 text-white disabled:opacity-50"
              >
                Godkänn
              </button>
              <button
                disabled={busy}
                onClick={() => decide(false)}
                className="rounded-lg border px-4 py-2"
              >
                Neka
              </button>
            </div>
          </>
        ) : null}
        {message && <p className="text-sm">{message}</p>}
        {!request && message && (
          <a href="/" className="text-sm underline">
            Till Slides
          </a>
        )}
      </div>
    </main>
  );
}

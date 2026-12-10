import { useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { api } from "./api";

export default function Login({
  onDone,
  intro,
}: {
  onDone: (csrf: string) => void;
  intro?: string;
}) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ csrf: string }>("login", "POST", {
        username,
        password,
        remember,
      });
      onDone(r.csrf);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function passkey() {
    setBusy(true);
    setError("");
    try {
      const { request, options } = await api<{
        request: string;
        options: never;
      }>("login/passkey/options", "POST");
      const credential = await startAuthentication({ optionsJSON: options });
      const r = await api<{ csrf: string }>("login/passkey", "POST", {
        request,
        credential,
        remember,
      });
      onDone(r.csrf);
    } catch (err) {
      setError(
        (err as Error).name === "NotAllowedError"
          ? "Avbrutet."
          : (err as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-8 shadow-sm"
      >
        <h1 className="text-2xl font-semibold">Slides</h1>
        <p className="text-sm text-stone-600">
          {intro || "Alla slides i dina presentationer."}
        </p>
        <button
          type="button"
          onClick={passkey}
          disabled={busy}
          className="w-full rounded-lg bg-stone-900 px-4 py-2.5 font-medium text-white hover:bg-stone-700 disabled:opacity-50"
        >
          Logga in med passkey
        </button>
        <div className="flex items-center gap-3 text-xs text-stone-400">
          <span className="h-px flex-1 bg-stone-200" />
          eller
          <span className="h-px flex-1 bg-stone-200" />
        </div>
        <label className="block text-sm">
          Användarnamn
          <input
            className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
        </label>
        <label className="block text-sm">
          Lösenord
          <input
            type="password"
            className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          Håll mig inloggad i 30 dagar
        </label>
        <button
          disabled={busy || !password}
          className="w-full rounded-lg border border-stone-300 px-4 py-2.5 font-medium hover:bg-stone-50 disabled:opacity-50"
        >
          Logga in
        </button>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}

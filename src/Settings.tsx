import { useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { api, when } from "./api";
import Modal from "./Modal";

interface Passkey {
  id: string;
  name: string;
  created: string;
  lastUsed: string | null;
}
interface Connection {
  id: string;
  client: string;
  created: string;
  lastUsed: string | null;
}

export default function Settings({
  onClose,
  onLogout,
}: {
  onClose: () => void;
  onLogout: () => void;
}) {
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ passkeys: Passkey[] }>("passkeys").then((r) =>
      setPasskeys(r.passkeys),
    );
    api<{ connections: Connection[] }>("oauth/connections").then((r) =>
      setConnections(r.connections),
    );
  }, []);

  async function addPasskey() {
    setMessage("");
    try {
      const options = await api<never>("passkeys/options", "POST");
      const credential = await startRegistration({ optionsJSON: options });
      const name = navigator.platform || "Passkey";
      setPasskeys(
        (
          await api<{ passkeys: Passkey[] }>("passkeys", "POST", {
            credential,
            name,
          })
        ).passkeys,
      );
      setMessage("Passkeyn är tillagd.");
    } catch (e) {
      setMessage(
        (e as Error).name === "NotAllowedError"
          ? "Avbrutet."
          : (e as Error).message,
      );
    }
  }

  async function logout() {
    await api("logout", "POST").catch(() => {});
    onLogout();
  }

  const mcp = `${location.origin}/api/mcp`;
  return (
    <Modal onClose={onClose}>
      <div className="space-y-6 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Inställningar</h2>
          <button onClick={onClose} className="px-2 text-xl" aria-label="Stäng">
            ×
          </button>
        </div>
        <section className="space-y-2">
          <h3 className="font-medium">Passkeys</h3>
          {passkeys.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between text-sm"
            >
              <span>
                {p.name}{" "}
                <span className="text-stone-500">
                  ·{" "}
                  {p.lastUsed ? "senast " + when(p.lastUsed) : "aldrig använd"}
                </span>
              </span>
              <button
                className="text-red-700 underline"
                onClick={async () =>
                  setPasskeys(
                    (
                      await api<{ passkeys: Passkey[] }>(
                        "passkeys/remove",
                        "POST",
                        { id: p.id },
                      )
                    ).passkeys,
                  )
                }
              >
                Ta bort
              </button>
            </div>
          ))}
          <button
            onClick={addPasskey}
            className="rounded-lg border px-3 py-1.5 text-sm"
          >
            Lägg till passkey på den här enheten
          </button>
          {message && <p className="text-sm">{message}</p>}
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">
            Koppling till Claude och ChatGPT (MCP)
          </h3>
          <p className="text-sm text-stone-600">
            Lägg till en anpassad koppling med adressen{" "}
            <code className="rounded bg-stone-100 px-1">{mcp}</code> och logga
            in här när du blir tillfrågad.
          </p>
          {connections.map((c) => (
            <div
              key={c.id}
              className="flex items-center justify-between text-sm"
            >
              <span>
                {c.client}{" "}
                <span className="text-stone-500">
                  ·{" "}
                  {c.lastUsed
                    ? "senast " + when(c.lastUsed)
                    : "kopplad " + when(c.created)}
                </span>
              </span>
              <button
                className="text-red-700 underline"
                onClick={async () =>
                  setConnections(
                    (
                      await api<{ connections: Connection[] }>(
                        "oauth/revoke",
                        "POST",
                        { id: c.id },
                      )
                    ).connections,
                  )
                }
              >
                Koppla från
              </button>
            </div>
          ))}
          {!connections.length && (
            <p className="text-sm text-stone-500">Inga kopplingar.</p>
          )}
        </section>
        <button
          onClick={logout}
          className="rounded-lg border px-3 py-1.5 text-sm"
        >
          Logga ut
        </button>
      </div>
    </Modal>
  );
}

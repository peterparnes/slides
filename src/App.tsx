import { useEffect, useState } from "react";
import { api, ApiError, setCsrf } from "./api";
import Login from "./Login";
import Browser from "./Browser";
import ConnectRequest from "./ConnectRequest";

export default function App() {
  const [state, setState] = useState<"loading" | "login" | "in">("loading");
  const pending = new URLSearchParams(location.search).get("koppla");

  useEffect(() => {
    api<{ csrf: string }>("session")
      .then((s) => {
        setCsrf(s.csrf);
        setState("in");
      })
      .catch((e) =>
        setState(e instanceof ApiError && e.status === 401 ? "login" : "login"),
      );
  }, []);

  if (state === "loading")
    return <p className="p-8 text-stone-500">Laddar …</p>;
  if (state === "login")
    return (
      <Login
        intro={
          pending
            ? "Logga in för att godkänna kopplingen till Slides."
            : undefined
        }
        onDone={(csrf) => {
          setCsrf(csrf);
          setState("in");
        }}
      />
    );
  if (pending) return <ConnectRequest id={pending} />;
  return <Browser onLogout={() => setState("login")} />;
}

import { useEffect, useState } from "react";
import { api, ApiError, setCsrf } from "./api";
import Login from "./Login";
import Browser from "./Browser";
import ConnectRequest from "./ConnectRequest";
import Stats from "./Stats";

export default function App() {
  const [state, setState] = useState<"loading" | "login" | "in">("loading");
  const pending = new URLSearchParams(location.search).get("koppla");
  const [page, setPage] = useState(location.hash);
  useEffect(() => {
    let behind = 0;
    const onHash = () => {
      const stats = location.hash === "#statistik";
      if (stats) behind = scrollY;
      setPage(location.hash);
      // The statistics open at the top; going back returns to the same place among the slides.
      const top = stats || location.hash.startsWith("#sok=");
      requestAnimationFrame(() => scrollTo(0, top ? 0 : behind));
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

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
  // The slides stay in place behind the statistics page, with their filters and scroll.
  const stats = page === "#statistik";
  return (
    <>
      {stats && <Stats onLogout={() => setState("login")} />}
      <div hidden={stats}>
        <Browser onLogout={() => setState("login")} />
      </div>
    </>
  );
}

import { lazy, Suspense, useState } from "react";
import { useSession } from "../lib/session";
import { GenieHead } from "./GenieAvatar";

const GeniePanel = lazy(() => import("./GeniePanel").then((m) => ({ default: m.GeniePanel })));

/** Floating lamp button, bottom right on every page. Rubbing it (clicking) summons Genie. */
export function GenieLauncher() {
  const { genieOpen, openGenie, closeGenie, genie } = useSession();
  const [rubbing, setRubbing] = useState(false);
  const summon = () => {
    setRubbing(true);
    setTimeout(() => {
      setRubbing(false);
      openGenie();
    }, 450);
  };
  return (
    <>
      {!genieOpen ? (
        <button
          type="button"
          onClick={summon}
          className="group fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-[#1d0f33] py-2 pl-2 pr-5 text-white shadow-[var(--shadow-pop)] transition hover:scale-105"
          aria-label="Ask Genie"
        >
          <span
            className={`relative grid h-12 w-12 place-items-center rounded-full bg-gradient-to-br from-genie to-pink ${rubbing ? "rub" : ""}`}
          >
            <GenieHead character={genie} size={44} />
            <span className="sparkle -right-1 -top-1" />
          </span>
          <span className="text-sm font-extrabold">Ask Genie</span>
        </button>
      ) : null}
      {genieOpen ? (
        <Suspense fallback={null}>
          <GeniePanel onClose={closeGenie} />
        </Suspense>
      ) : null}
    </>
  );
}

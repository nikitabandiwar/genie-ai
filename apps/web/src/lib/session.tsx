import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { CITIES, type City, type GenieCharacter } from "@twiggy/contracts";
import { useMe } from "../api/hooks";

const CITY_KEY = "twiggy.city";
const GENIE_KEY = "twiggy.genie";

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

interface SessionValue {
  city: City;
  setGuestCity(c: City): void;
  genie: GenieCharacter;
  setGuestGenie(g: GenieCharacter): void;
  genieOpen: boolean;
  openGenie(prompt?: string): void;
  closeGenie(): void;
  pendingPrompt: string | null;
  takePendingPrompt(): string | null;
}

const Ctx = createContext<SessionValue | null>(null);

/**
 * App-wide UI state. Signed-in users' city and genie come from their profile; guests' choices are
 * kept in localStorage (validated against allow-lists, never trusted blindly).
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const me = useMe();
  const [guestCity, setGuestCityState] = useState<City>(() => stored(CITY_KEY, CITIES, "Bengaluru"));
  const [guestGenie, setGuestGenieState] = useState<GenieCharacter>(() =>
    stored(GENIE_KEY, ["him", "her"] as const, "him"),
  );
  const [genieOpen, setGenieOpen] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);

  const setGuestCity = useCallback((c: City) => {
    setGuestCityState(c);
    try {
      localStorage.setItem(CITY_KEY, c);
    } catch {
      /* storage unavailable */
    }
  }, []);
  const setGuestGenie = useCallback((g: GenieCharacter) => {
    setGuestGenieState(g);
    try {
      localStorage.setItem(GENIE_KEY, g);
    } catch {
      /* storage unavailable */
    }
  }, []);

  // Stable callbacks: the Genie panel must not see a "new" close handler on every state change.
  const openGenie = useCallback((prompt?: string) => {
    if (prompt) setPendingPrompt(prompt);
    setGenieOpen(true);
  }, []);
  const closeGenie = useCallback(() => setGenieOpen(false), []);

  const value = useMemo<SessionValue>(
    () => ({
      city: me.data?.city ?? guestCity,
      setGuestCity,
      genie: me.data?.genie ?? guestGenie,
      setGuestGenie,
      genieOpen,
      openGenie,
      closeGenie,
      pendingPrompt,
      takePendingPrompt: () => {
        const p = pendingPrompt;
        setPendingPrompt(null);
        return p;
      },
    }),
    [me.data, guestCity, guestGenie, genieOpen, pendingPrompt, setGuestCity, setGuestGenie, openGenie, closeGenie],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

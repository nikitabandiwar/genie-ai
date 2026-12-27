import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useMe } from "../api/hooks";
import { useSession } from "../lib/session";

interface Nudge {
  id: string;
  emoji: string;
  title: string;
  body: string;
  prompt: string;
}

const SHOWN_KEY = "twiggy.nudge.shown";

/**
 * Witty, personal suggestions from your order history and the time of day. Tap one and Genie
 * starts the order. With notifications on, the top nudge also arrives as a browser notification
 * (once per visit), so the next order is one tap away.
 */
export function NudgeStrip() {
  const me = useMe();
  const { openGenie } = useSession();
  const q = useQuery({
    queryKey: ["nudges", me.data?.id ?? "guest"],
    queryFn: () => api<{ nudges: Nudge[] }>("/api/nudges"),
    staleTime: 5 * 60_000,
  });
  const supported = typeof window !== "undefined" && "Notification" in window;
  const [perm, setPerm] = useState<NotificationPermission>(supported ? Notification.permission : "denied");
  const nudges = q.data?.nudges ?? [];
  const top = nudges[0];

  // One notification per visit, only when the customer has switched them on.
  useEffect(() => {
    if (!supported || perm !== "granted" || !top || !me.data) return;
    try {
      if (sessionStorage.getItem(SHOWN_KEY) === top.id) return;
      sessionStorage.setItem(SHOWN_KEY, top.id);
    } catch {
      /* storage unavailable: still show it */
    }
    const n = new Notification(`${top.emoji} ${top.title}`, {
      body: top.body,
      icon: "/favicon.svg",
      tag: "twiggy-nudge",
    });
    n.onclick = () => {
      window.focus();
      openGenie(top.prompt);
      n.close();
    };
  }, [supported, perm, top, me.data, openGenie]);

  if (!nudges.length) return null;
  return (
    <section aria-label="Suggestions for you" className="mt-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-extrabold">Made for you, right now</h2>
        {supported && me.data && perm === "default" ? (
          <button
            type="button"
            className="btn-ghost !px-3 !py-1.5 text-sm"
            onClick={() => void Notification.requestPermission().then(setPerm)}
          >
            🔔 Turn on notifications
          </button>
        ) : perm === "granted" && me.data ? (
          <span className="text-xs font-semibold text-ok">🔔 Notifications on</span>
        ) : null}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {nudges.map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => openGenie(n.prompt)}
            className="group flex items-start gap-3 rounded-3xl border border-line bg-surface p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-genie/40"
          >
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-genie/10 text-2xl" aria-hidden>
              {n.emoji}
            </span>
            <span className="min-w-0">
              <span className="block font-extrabold leading-tight">{n.title}</span>
              <span className="mt-1 block text-sm text-muted">{n.body}</span>
              <span className="mt-2 inline-block text-xs font-bold text-genie group-hover:underline">
                Ask Genie to order →
              </span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

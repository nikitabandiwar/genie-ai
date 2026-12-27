import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { useMe } from "../api/hooks";
import { useSession } from "../lib/session";

interface Item {
  id: number;
  emoji: string;
  title: string;
  body: string;
  prompt: string;
  createdAt: string;
  readAt: string | null;
}

const SHOWN_KEY = "twiggy.inbox.shown";

function ago(iso: string): string {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/**
 * The 🔔 inbox. Scheduled jobs (Vercel Cron at 11:30 and 19:30 IST) write a personal nudge
 * here from each customer's order history; the newest unread one also pops up as a browser
 * notification when notifications are switched on.
 */
export function Inbox() {
  const me = useMe();
  const { openGenie } = useSession();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ["inbox", me.data?.id],
    queryFn: () => api<{ unread: number; items: Item[] }>("/api/notifications"),
    enabled: Boolean(me.data),
    refetchInterval: 5 * 60_000,
  });

  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);

  const newest = q.data?.items.find((i) => !i.readAt);
  useEffect(() => {
    if (!newest || !("Notification" in window) || Notification.permission !== "granted") return;
    try {
      if (localStorage.getItem(SHOWN_KEY) === String(newest.id)) return;
      localStorage.setItem(SHOWN_KEY, String(newest.id));
    } catch {
      /* storage unavailable */
    }
    const n = new Notification(`${newest.emoji} ${newest.title}`, {
      body: newest.body,
      icon: "/favicon.svg",
      tag: "twiggy-inbox",
    });
    n.onclick = () => {
      window.focus();
      openGenie(newest.prompt);
      n.close();
    };
  }, [newest, openGenie]);

  if (!me.data) return null;
  const unread = q.data?.unread ?? 0;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread) {
      void api("/api/notifications/read", { method: "POST" }).then(() => qc.invalidateQueries({ queryKey: ["inbox"] }));
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}
        className="relative grid h-11 w-11 place-items-center rounded-full border border-line bg-surface text-xl hover:bg-bg-2"
      >
        <span aria-hidden>🔔</span>
        {unread ? (
          <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-genie px-1 text-[11px] font-extrabold text-white">
            {unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="animate-slide-up absolute right-0 top-12 z-50 w-80 overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-pop)]">
          <div className="border-b border-line px-4 py-3">
            <div className="font-extrabold">Notifications</div>
            <div className="text-xs text-muted">
              Sent at lunch and dinner time by a scheduled job, from your order history.
            </div>
          </div>
          <ul className="max-h-96 overflow-y-auto p-1.5">
            {q.data?.items.length ? (
              q.data.items.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      openGenie(i.prompt);
                    }}
                    className="flex w-full gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-bg-2"
                  >
                    <span aria-hidden className="text-2xl">
                      {i.emoji}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-extrabold leading-tight">
                        {i.title}
                        {!i.readAt ? (
                          <span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-genie" aria-label="unread" />
                        ) : null}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted">{i.body}</span>
                      <span className="mt-1 block text-[11px] font-semibold text-muted">{ago(i.createdAt)}</span>
                    </span>
                  </button>
                </li>
              ))
            ) : (
              <li className="px-3 py-6 text-center text-sm text-muted">
                Nothing yet. Order once and Genie will send you a nudge at your next meal time.
              </li>
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

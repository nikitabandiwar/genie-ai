import { getPrefs } from "../lib/prefs";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatEvent, GenieCharacter, GeniePose, Order, OrderPreview, RestaurantSummary } from "@twiggy/contracts";
import { api, ApiRequestError, streamEvents } from "../api/client";
import { keys, useMe, useMeta } from "../api/hooks";
import { Rating, Spinner, VegMark } from "../components/ui";
import { cuisineStyle, rupees } from "../lib/format";
import { useSession } from "../lib/session";
import { OrderProgress, useOrderStream } from "../pages/Orders";
import { GenieAvatar, GenieHead, type Burst } from "./GenieAvatar";
import { defaultCaption, LINGERING, moodFor, reactionFor, type Mood } from "./director";
import { useSpeaker, useVoice } from "./voice";

interface ToolStep {
  id: string;
  name: string;
  summary: string;
  state: "running" | "ok" | "error";
  input?: Record<string, unknown>;
  output?: string;
  ms?: number;
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
type Item =
  | { kind: "user"; text: string }
  | {
      kind: "assistant";
      text: string;
      tools: ToolStep[];
      suggestions?: RestaurantSummary[];
      preview?: OrderPreview;
      order?: Order;
      error?: string;
      streaming: boolean;
    };

const STARTERS = ["Something spicy under ₹300", "Biryani for two", "A light lunch, no dairy", "Track my order"];

/** Minimal, safe text formatting for model output: paragraphs, "- " bullets and **bold**. No HTML injection. */
function RichText({ text }: { text: string }) {
  const inline = (s: string) =>
    s
      .split(/(\*\*[^*]+\*\*)/g)
      .map((part, i) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={i}>{part.slice(2, -2)}</strong>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      );
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length)
      blocks.push(
        <ul key={`u${blocks.length}`} className="my-1 list-disc space-y-0.5 pl-5">
          {bullets.map((b, i) => (
            <li key={i}>{inline(b)}</li>
          ))}
        </ul>,
      );
    bullets = [];
  };
  for (const line of text.split("\n")) {
    const m = /^\s*(?:[-*•]|\d+\.)\s+(.*)$/.exec(line);
    if (m) bullets.push(m[1]!);
    else {
      flush();
      if (line.trim()) blocks.push(<p key={`p${blocks.length}`}>{inline(line)}</p>);
    }
  }
  flush();
  return <div className="space-y-1.5">{blocks}</div>;
}

function ToolTrace({ steps }: { steps: ToolStep[] }) {
  const [open, setOpen] = useState(true);
  const [json, setJson] = useState(false);
  if (!steps.length) return null;
  return (
    <div className="mb-2 rounded-2xl border border-genie/15 bg-genie/5 px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex flex-1 items-center gap-1.5 font-bold text-genie"
          aria-expanded={open}
        >
          ✨ Genie's steps ({steps.length}) <span>{open ? "▾" : "▸"}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setJson((j) => !j);
            setOpen(true);
          }}
          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${json ? "border-genie bg-genie text-white" : "border-genie/30 text-genie"}`}
          aria-pressed={json}
          title="Show the exact tool calls as JSON"
        >
          {"{ } JSON"}
        </button>
      </div>
      {open ? (
        <ol className="mt-1.5 space-y-1">
          {steps.map((s) => (
            <li key={s.id}>
              <div className="flex items-start gap-2">
                <span className="mt-0.5 w-4 shrink-0 text-center">
                  {s.state === "running" ? <Spinner className="!h-3 !w-3 text-genie" /> : s.state === "ok" ? "✓" : "⚠️"}
                </span>
                <span className={s.state === "error" ? "text-bad" : "text-ink/80"}>{s.summary}</span>
              </div>
              {json ? (
                <pre className="ml-6 mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-[#1d0f33] p-2 font-mono text-[10.5px] leading-snug text-[#e9ddff]">
                  {JSON.stringify(
                    {
                      tool: s.name,
                      arguments: s.input ?? {},
                      status: s.state,
                      ...(s.ms !== undefined ? { ms: s.ms } : {}),
                    },
                    null,
                    2,
                  )}
                  {s.output ? `\n// result\n${prettyJson(s.output)}` : ""}
                </pre>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function Suggestions({ list, onPick }: { list: RestaurantSummary[]; onPick(): void }) {
  return (
    <div className="-mx-1 mt-2 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
      {list.map((r) => (
        <Link
          key={r.id}
          to={`/restaurant/${r.id}`}
          onClick={onPick}
          className="w-40 shrink-0 rounded-2xl border border-line bg-surface p-2 text-xs hover:border-brand/50"
        >
          <div
            className="grid h-14 place-items-center rounded-xl text-3xl"
            style={{
              background: `linear-gradient(135deg, ${cuisineStyle(r.cuisine).from}, ${cuisineStyle(r.cuisine).to})`,
            }}
          >
            {cuisineStyle(r.cuisine).emoji}
          </div>
          <p className="mt-1.5 truncate font-extrabold">{r.name}</p>
          <p className="flex items-center gap-1 text-muted">
            <Rating value={r.rating} /> {r.etaMinutes} min
          </p>
        </Link>
      ))}
    </div>
  );
}

function PreviewCard({
  p,
  live,
  onConfirm,
  onChange,
  busy,
  character,
}: {
  p: OrderPreview;
  live: boolean;
  onConfirm(): void;
  onChange(): void;
  busy: boolean;
  character: GenieCharacter;
}) {
  const c = p.cart;
  return (
    <div className="g-present mt-2 overflow-hidden rounded-2xl border-2 border-brand/40 bg-surface">
      {live ? (
        <div className="flex items-center gap-2 bg-gradient-to-r from-genie/15 to-pink/10 px-3 py-2">
          <GenieHead character={character} pose="waiting" size={30} />
          <p className="text-xs font-bold text-ink">
            <span className="g-wave" aria-hidden>
              🫴
            </span>{" "}
            Here's everything. Shall we?
          </p>
        </div>
      ) : null}
      <div className="bg-brand/8 px-4 py-2.5 text-sm font-extrabold">🧾 {c.restaurant?.name}</div>
      <ul className="space-y-1 px-4 py-3 text-sm">
        {c.lines.map((l) => (
          <li key={l.dishId} className="flex items-center gap-2">
            <VegMark type={l.vegType} size={13} />
            <span className="flex-1">
              {l.name} × {l.quantity}
            </span>
            <span className="tabular-nums">{rupees(l.lineTotal)}</span>
          </li>
        ))}
      </ul>
      <div className="space-y-0.5 border-t border-dashed border-line px-4 py-2.5 text-xs text-muted">
        {c.price.discount ? (
          <div className="flex justify-between font-bold text-ok">
            <span>Offer {c.price.offer?.code}</span>
            <span>−{rupees(c.price.discount)}</span>
          </div>
        ) : null}
        <div className="flex justify-between">
          <span>Delivery + platform fee</span>
          <span>{rupees(c.price.deliveryFee + c.price.platformFee)}</span>
        </div>
        <div className="flex justify-between pt-1 text-sm font-extrabold text-ink">
          <span>Total</span>
          <span>{rupees(c.price.total)}</span>
        </div>
        <p className="pt-1">
          🕒 ~{c.etaMinutes} min · {p.deliverTo}
        </p>
        {p.warnings.map((w) => (
          <p key={w} className="font-semibold text-[#9a5b00]">
            ⚠️ {w}
          </p>
        ))}
      </div>
      {live ? (
        <div className="flex gap-2 px-4 pb-4">
          <button type="button" className="btn-ghost flex-1 !py-2" onClick={onChange} disabled={busy}>
            Change
          </button>
          <button type="button" className="g-ask btn-primary flex-1 !py-2" onClick={onConfirm} disabled={busy}>
            {p.requiresHighValueAck ? `Confirm ${rupees(c.price.total)}` : "Place order"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function OrderCard({ order, onOpen }: { order: Order; onOpen(): void }) {
  const q = useQuery({
    queryKey: keys.order(order.id),
    queryFn: async () => (await api<{ order: Order }>(`/api/orders/${order.id}`)).order,
    initialData: order,
  });
  const o = q.data;
  useOrderStream(o.id, o.status !== "DELIVERED" && o.status !== "CANCELLED");
  return (
    <div className="g-present mt-2 rounded-2xl border border-ok/30 bg-ok/5 p-3">
      <div className="mb-3 flex items-center justify-between text-sm">
        <b>Order {o.id}</b>
        <Link to={`/orders/${o.id}`} onClick={onOpen} className="font-bold text-brand">
          Track →
        </Link>
      </div>
      <OrderProgress order={o} />
      {o.status !== "DELIVERED" && o.status !== "CANCELLED" ? (
        <p className="mt-2 text-center text-xs font-semibold">Arriving in about {o.etaMinutesRemaining} min</p>
      ) : null}
    </div>
  );
}

export function GeniePanel({ onClose }: { onClose(): void }) {
  const me = useMe();
  const meta = useMeta();
  const qc = useQueryClient();
  const { genie, takePendingPrompt } = useSession();
  const [items, setItems] = useState<Item[]>([]);
  const [mood, setMood] = useState<Mood>({ pose: "idle", caption: defaultCaption("idle") });
  const moodRef = useRef(mood);
  const [burst, setBurst] = useState<Burst>();
  const [reaction, setReaction] = useState<{ id: number; emoji: string } | null>(null);
  const pose = mood.pose;
  const applyMood = useCallback((m: Mood | null) => {
    if (!m) return;
    moodRef.current = m;
    setMood(m);
    if (m.celebrate) setBurst({ id: Date.now(), big: m.celebrate === "big" });
  }, []);
  const setPose = useCallback((p: GeniePose) => applyMood({ pose: p, caption: defaultCaption(p) }), [applyMood]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [emerged, setEmerged] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const signedIn = Boolean(me.data);
  const enabled = signedIn && meta.data?.genie === true;

  useEffect(() => {
    const t = setTimeout(() => setEmerged(true), 900);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  // Cancel a reply in progress only when the panel actually closes, never on a re-render.
  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [items]);

  const patchLast = useCallback(
    (fn: (a: Extract<Item, { kind: "assistant" }>) => Extract<Item, { kind: "assistant" }>) => {
      setItems((list) => {
        const i = list.length - 1;
        const last = list[i];
        if (!last || last.kind !== "assistant") return list;
        const next = [...list];
        next[i] = fn(last);
        return next;
      });
    },
    [],
  );

  const speaker = useSpeaker();
  const speakRef = useRef(speaker.speak);
  speakRef.current = speaker.speak;
  const turnText = useRef("");
  const handle = useCallback(
    (e: ChatEvent) => {
      applyMood(moodFor(e, moodRef.current));
      switch (e.type) {
        case "conversation":
          setConversationId(e.conversationId);
          break;
        case "text_delta":
          turnText.current += e.text;
          patchLast((a) => ({ ...a, text: a.text + e.text }));
          break;
        case "tool_started":
          patchLast((a) => ({
            ...a,
            tools: [...a.tools, { id: e.id, name: e.name, summary: e.summary, state: "running", input: e.input }],
          }));
          break;
        case "tool_finished":
          patchLast((a) => ({
            ...a,
            tools: a.tools.map((t) =>
              t.id === e.id
                ? { ...t, summary: e.summary, state: e.ok ? "ok" : "error", output: e.output, ms: e.ms }
                : t,
            ),
          }));
          break;
        case "cart":
          qc.setQueryData(keys.cart, e.cart);
          break;
        case "suggestions":
          patchLast((a) => ({ ...a, suggestions: e.restaurants }));
          break;
        case "preview":
          patchLast((a) => ({ ...a, preview: e.preview }));
          break;
        case "order":
          patchLast((a) => ({ ...a, order: e.order }));
          void qc.invalidateQueries({ queryKey: keys.orders });
          break;
        case "error":
          patchLast((a) => ({ ...a, error: e.message }));
          break;
        case "done":
          speakRef.current(turnText.current);
          turnText.current = "";
          patchLast((a) => ({ ...a, streaming: false }));
          break;
      }
    },
    [applyMood, patchLast, qc],
  );

  // Found / cart / success / error moments hold briefly, then the genie relaxes.
  useEffect(() => {
    if (busy || !LINGERING.includes(mood.pose)) return;
    const t = setTimeout(() => setPose("idle"), mood.pose === "success" ? 9000 : 6000);
    return () => clearTimeout(t);
  }, [busy, mood, setPose]);

  useEffect(() => {
    if (!reaction) return;
    const t = setTimeout(() => setReaction(null), 2200);
    return () => clearTimeout(t);
  }, [reaction]);

  const run = useCallback(
    async (path: string, body: unknown, userText: string | null) => {
      if (busy) return;
      setBusy(true);
      setPose("listening");
      setItems((l) => [
        ...l,
        ...(userText ? [{ kind: "user" as const, text: userText }] : []),
        { kind: "assistant", text: "", tools: [], streaming: true },
      ]);
      abort.current = new AbortController();
      try {
        await streamEvents(path, body, handle, abort.current.signal);
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          setPose("error");
          patchLast((a) => ({
            ...a,
            error: err instanceof ApiRequestError ? err.message : "Genie couldn't connect. Please try again.",
            streaming: false,
          }));
        }
      } finally {
        patchLast((a) => ({ ...a, streaming: false }));
        setBusy(false);
      }
    },
    [busy, handle, patchLast, setPose],
  );

  const send = useCallback(
    (text: string) => {
      const t = text.trim().slice(0, 2000);
      if (!t || !enabled) return;
      setInput("");
      const emoji = reactionFor(t);
      if (emoji) setReaction({ id: Date.now(), emoji });
      const { veg, healthy } = getPrefs();
      void run(
        "/api/genie/chat",
        {
          message: t,
          ...(conversationId ? { conversation_id: conversationId } : {}),
          ...(veg || healthy ? { prefs: { veg, healthy } } : {}),
        },
        t,
      );
    },
    [conversationId, enabled, run],
  );

  // Restore the latest conversation once, then send any prompt passed from the page.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (!enabled || restored) return;
    let cancelled = false;
    void api<{ conversationId: string | null; turns: { role: "user" | "assistant"; text: string }[] }>(
      "/api/genie/conversation",
    )
      .then((c) => {
        if (cancelled) return;
        if (c.conversationId) setConversationId(c.conversationId);
        setItems(
          c.turns
            .slice(-8)
            .map((t) =>
              t.role === "user"
                ? { kind: "user", text: t.text }
                : { kind: "assistant", text: t.text, tools: [], streaming: false },
            ),
        );
      })
      .catch(() => undefined)
      .finally(() => !cancelled && setRestored(true));
    return () => {
      cancelled = true;
    };
  }, [enabled, restored]);

  useEffect(() => {
    if (!restored || busy) return;
    const p = takePendingPrompt();
    if (p) send(p);
  }, [restored, busy, takePendingPrompt, send]);

  // Live captions: the words appear in the box as you speak, and send when you pause.
  const voice = useVoice({ onText: (t) => setInput(t) });
  // The genie turns to listen while the microphone is on.
  useEffect(() => {
    if (voice.listening) setPose("listening");
  }, [voice.listening, setPose]);
  const lastPreviewIndex = items
    .map((it, i) => (it.kind === "assistant" && it.preview ? i : -1))
    .reduce((a, b) => Math.max(a, b), -1);
  const confirm = (p: OrderPreview) =>
    conversationId &&
    void run(
      "/api/genie/confirm",
      { conversation_id: conversationId, confirmation_id: p.confirmationId },
      "Yes, place the order.",
    );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="Genie assistant"
    >
      <button
        type="button"
        className="absolute inset-0 bg-ink/30 backdrop-blur-[2px]"
        onClick={onClose}
        aria-label="Close Genie"
      />
      <div className="animate-panel-in relative flex h-full w-full flex-col overflow-hidden bg-bg shadow-[var(--shadow-pop)] sm:m-6 sm:h-[min(90vh,880px)] sm:max-w-[min(960px,94vw)] sm:rounded-[28px]">
        {/* Stage: the genie rises from the lamp, then reacts to what it is doing. */}
        <div
          className="relative h-52 shrink-0 overflow-hidden"
          style={{
            background:
              "radial-gradient(70% 90% at 70% 30%, rgba(176,124,255,.65), transparent 70%), radial-gradient(60% 80% at 10% 100%, rgba(255,107,26,.45), transparent 70%), #1d0f33",
          }}
        >
          <div className="lamp-img absolute bottom-[-18px] left-2 h-36 w-36" aria-hidden />
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="smoke"
              style={{
                left: 40 + i * 10,
                bottom: 60,
                width: 40,
                height: 40,
                animationDelay: `${i * 0.15}s`,
                ["--dx" as string]: `${90 + i * 20}px`,
                ["--dy" as string]: `${-80 - i * 10}px`,
              }}
            />
          ))}
          <div className="emerge absolute bottom-0 left-[34%] w-36">
            <GenieAvatar character={genie} pose={emerged ? pose : "success"} burst={burst} />
          </div>
          {reaction ? (
            <span key={reaction.id} className="g-reaction left-[62%] top-5" aria-hidden>
              {reaction.emoji}
            </span>
          ) : null}
          <div className="absolute right-4 top-4 flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="grid h-9 w-9 place-items-center rounded-full bg-white/15 text-white backdrop-blur hover:bg-white/25"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
          <div className="absolute bottom-4 right-4 max-w-[38%] text-right text-white">
            <p className="genie-text bg-gradient-to-r from-[#FFD27A] to-[#FF9AC6] text-xl font-extrabold">Genie</p>
            <p className="text-xs font-semibold text-white/80" aria-live="polite">
              {mood.caption}
            </p>
          </div>
        </div>

        <div ref={scroller} className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {!signedIn ? (
            <div className="rounded-3xl border border-line bg-surface p-5 text-center">
              <p className="font-extrabold">Sign in to chat with Genie</p>
              <p className="mt-1 text-sm text-muted">
                Genie uses your diet, allergies and address to order safely for you.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  className="btn-genie"
                  onClick={() =>
                    void api("/api/auth/demo", { method: "POST", body: {} })
                      .then(() => qc.invalidateQueries())
                      .catch(() => undefined)
                  }
                >
                  ▶ Try the demo as Reva
                </button>
                <Link to="/login" onClick={onClose} className="btn-ghost">
                  Sign in
                </Link>
              </div>
            </div>
          ) : meta.data && !meta.data.genie ? (
            <div className="rounded-3xl border border-line bg-surface p-5 text-center">
              <p className="font-extrabold">Genie is resting in the lamp</p>
              <p className="mt-1 text-sm text-muted">
                The assistant isn't switched on for this server yet. You can still browse and order normally.
              </p>
            </div>
          ) : !items.length ? (
            <div className="animate-slide-up">
              <div className="flex gap-2">
                <GenieHead character={genie} size={32} />
                <div className="rounded-3xl rounded-tl-md bg-surface px-4 py-3 text-[15px] shadow-sm">
                  Hi {me.data?.name.split(" ")[0]}! What are you craving? I'll stick to your diet, allergies and budget,
                  and I'll always ask before ordering.
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 pl-10">
                {STARTERS.map((s) => (
                  <button key={s} type="button" className="chip !text-xs" onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {items.map((it, i) =>
            it.kind === "user" ? (
              <div key={i} className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-3xl rounded-br-md bg-gradient-to-br from-brand to-brand-2 px-4 py-2.5 text-[15px] font-medium text-white">
                  {it.text}
                </div>
              </div>
            ) : (
              <div key={i} className="flex gap-2">
                <GenieHead
                  character={genie}
                  size={32}
                  pose={
                    it.error
                      ? "error"
                      : it.order
                        ? "success"
                        : it.preview
                          ? "waiting"
                          : i === items.length - 1
                            ? pose
                            : "idle"
                  }
                  className="mt-1"
                />
                <div className="min-w-0 flex-1">
                  <ToolTrace steps={it.tools} />
                  {it.text || it.streaming ? (
                    <div className="rounded-3xl rounded-tl-md bg-surface px-4 py-3 text-[15px] leading-relaxed shadow-sm">
                      {it.text ? (
                        <RichText text={it.text} />
                      ) : (
                        <span className="inline-flex gap-1 py-1" aria-label="Genie is typing">
                          <Spinner className="!h-3 !w-3 text-genie" />
                        </span>
                      )}
                    </div>
                  ) : null}
                  {it.suggestions?.length ? <Suggestions list={it.suggestions} onPick={onClose} /> : null}
                  {it.preview ? (
                    <PreviewCard
                      p={it.preview}
                      live={
                        i === lastPreviewIndex &&
                        !it.order &&
                        !busy &&
                        !items.slice(i + 1).some((x) => x.kind === "assistant" && x.order)
                      }
                      onConfirm={() => confirm(it.preview!)}
                      onChange={() => inputRef.current?.focus()}
                      busy={busy}
                      character={genie}
                    />
                  ) : null}
                  {it.order ? <OrderCard order={it.order} onOpen={onClose} /> : null}
                  {it.error ? (
                    <p className="mt-2 rounded-2xl bg-bad/10 px-3 py-2 text-sm font-semibold text-bad">{it.error}</p>
                  ) : null}
                </div>
              </div>
            ),
          )}
        </div>

        <form
          className="shrink-0 border-t border-line bg-surface p-3"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <div className="flex items-end gap-2 rounded-3xl border border-line bg-bg px-3 py-2 focus-within:border-genie focus-within:ring-4 focus-within:ring-genie/10">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              maxLength={2000}
              disabled={!enabled}
              onChange={(e) => setInput(e.target.value)}
              onFocus={() => !busy && pose === "idle" && setPose("listening")}
              onBlur={() => !busy && pose === "listening" && setPose("idle")}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(input);
                }
              }}
              placeholder={enabled ? "Tell Genie your wish…" : "Genie is unavailable"}
              aria-label="Message Genie"
              className="max-h-32 min-h-[24px] flex-1 resize-none bg-transparent py-1 text-[15px] outline-none"
            />
            {voice.supported ? (
              <>
                <button
                  type="button"
                  onClick={() => voice.setLang(voice.lang === "en-IN" ? "hi-IN" : "en-IN")}
                  disabled={voice.listening}
                  className="h-9 shrink-0 rounded-full border border-line px-2 text-xs font-bold text-muted hover:bg-bg-2"
                  aria-label={`Listening language: ${voice.lang === "hi-IN" ? "Hindi" : "English"}. Switch`}
                  title="Switch listening language"
                >
                  {voice.lang === "hi-IN" ? "हिं" : "EN"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    speaker.stop();
                    voice.toggle(voice.listening ? "" : input);
                  }}
                  disabled={!enabled}
                  className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${voice.listening ? "g-mic-live bg-bad text-white" : "hover:bg-bg-2"}`}
                  aria-label={voice.listening ? "Stop listening" : "Speak"}
                  aria-pressed={voice.listening}
                >
                  🎙️
                </button>
              </>
            ) : null}
            {speaker.supported ? (
              <button
                type="button"
                onClick={() => speaker.setEnabled(!speaker.enabled)}
                className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${speaker.enabled ? "bg-genie/15" : "hover:bg-bg-2"}`}
                aria-label={speaker.enabled ? "Stop reading replies aloud" : "Read replies aloud"}
                aria-pressed={speaker.enabled}
                title={speaker.enabled ? "Replies are read aloud" : "Read replies aloud"}
              >
                {speaker.enabled ? (speaker.speaking ? "🔊" : "🔉") : "🔈"}
              </button>
            ) : null}
            <button
              type="submit"
              disabled={!enabled || busy || !input.trim()}
              className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-genie to-pink text-white disabled:opacity-40"
              aria-label="Send"
            >
              {busy ? <Spinner className="!h-3.5 !w-3.5" /> : "↑"}
            </button>
          </div>
          {voice.listening ? (
            <p className="mt-1.5 text-center text-[11px] font-semibold text-bad" role="status">
              Listening in {voice.lang === "hi-IN" ? "Hindi" : "English"}… tap 🎙️ to stop, then press Send
            </p>
          ) : voice.error ? (
            <p className="mt-1.5 text-center text-[11px] font-semibold text-bad" role="alert">
              {voice.error}
            </p>
          ) : speaker.enabled && speaker.missingHindi ? (
            <p className="mt-1.5 text-center text-[11px] font-semibold text-warn" role="status">
              No Hindi voice on this device, so Hindi parts can't be read aloud. Use Chrome or Edge, or add Hindi in
              your system's speech settings.
            </p>
          ) : null}
          <p className="mt-1.5 text-center text-[11px] text-muted">
            Genie never orders without your yes. Orders above ₹2,000 need two.
          </p>
        </form>
      </div>
    </div>
  );
}

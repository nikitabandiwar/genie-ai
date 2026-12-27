import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiRequestError } from "../api/client";
import { useMe, useMeta, useRestaurants } from "../api/hooks";
import { RestaurantCard, RestaurantCardSkeleton } from "../components/RestaurantCard";
import { EmptyState } from "../components/ui";
import { GenieAvatar, GenieHead } from "../genie/GenieAvatar";
import { NudgeStrip } from "../components/Nudges";
import { setPrefs, usePrefs } from "../lib/prefs";
import { CUISINE_STYLE, cuisineStyle, greeting, rupees } from "../lib/format";
import { useSession } from "../lib/session";

/** Signs the visitor in as a private, 24-hour copy of the demo customer Reva. */
function DemoButton() {
  const qc = useQueryClient();
  const { openGenie } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/demo", { method: "POST", body: {} });
      await qc.invalidateQueries();
      openGenie("Something spicy under ₹300");
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Couldn't start the demo. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-5 rounded-2xl border border-white/20 bg-white/10 p-3 backdrop-blur sm:max-w-xl">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary !py-2.5" onClick={() => void start()} disabled={busy}>
          {busy ? "Starting…" : "▶ Try the demo as Reva"}
        </button>
        <p className="min-w-0 flex-1 text-xs text-white/80">
          A private demo account: vegetarian, allergic to peanuts, ₹500 budget. Order for real, risk free. Gone in 24
          hours.
        </p>
      </div>
      {error ? <p className="mt-2 text-xs font-bold text-[#FFB4B4]">{error}</p> : null}
    </div>
  );
}

const FEATURES: [string, string, string][] = [
  ["🧞", "Genie", "Say what you crave. Genie finds it and waits for your yes."],
  ["🥦", "Veg & Jain mode", "Veg, egg and Jain rules checked on every dish."],
  ["🥜", "Allergy safe", "Unsafe food never reaches your cart."],
  ["🏷️", "Best offer", "WELCOME40, FLAT20, TREAT15 apply themselves."],
  ["🎙️", "Hindi & English voice", "Speak in Hindi or English, see words live."],
  ["🛵", "Live tracking", "From kitchen to your door, updated live."],
  ["💸", "Budget guard", "Tell Genie your limit once."],
  ["🤖", "Claude & ChatGPT", "Order from your AI assistant with Sign in with Twiggy."],
];

function FeatureTile({ emoji, title, text, offset }: { emoji: string; title: string; text: string; offset?: boolean }) {
  return (
    <div
      className={`group flex flex-col items-center rounded-3xl border border-white bg-white p-4 text-center shadow-[0_10px_30px_-12px_rgba(91,33,182,.35)] transition hover:-translate-y-1 ${offset ? "lg:translate-y-8 lg:hover:translate-y-7" : ""}`}
    >
      <span className="text-4xl drop-shadow-sm transition group-hover:scale-110 sm:text-5xl" aria-hidden>
        {emoji}
      </span>
      <h3 className="mt-2 text-sm font-extrabold">{title}</h3>
      <p className="mt-1 text-xs leading-snug text-muted">{text}</p>
    </div>
  );
}

/** A phone showing a real-looking Genie exchange, so visitors see the product before signing in. */
function PhoneMock() {
  const { genie } = useSession();
  return (
    <div className="relative mx-auto w-[260px] rounded-[2.6rem] border-[10px] border-[#171124] bg-[#171124] shadow-2xl">
      <div className="absolute left-1/2 top-0 z-10 h-5 w-24 -translate-x-1/2 rounded-b-2xl bg-[#171124]" />
      <div className="overflow-hidden rounded-[2rem] bg-bg">
        <div className="flex items-center gap-2 bg-gradient-to-r from-[#2a1550] to-[#5b21b6] px-4 pb-3 pt-7 text-white">
          <GenieHead character={genie} size={32} />
          <div className="text-left leading-tight">
            <p className="text-sm font-extrabold">Genie</p>
            <p className="text-[10px] text-white/75">Your wish, delivered</p>
          </div>
        </div>
        <div className="space-y-2 p-3 text-left text-[11px]">
          <p className="ml-auto w-fit max-w-[80%] rounded-2xl rounded-br-sm bg-brand px-3 py-1.5 text-white">
            कुछ spicy veg, ₹300 के अंदर
          </p>
          <p className="w-fit rounded-xl bg-bg-2 px-2 py-1 text-[10px] text-muted">🔎 Searching restaurants…</p>
          <p className="w-fit max-w-[88%] rounded-2xl rounded-bl-sm bg-white px-3 py-1.5 shadow-sm">
            Pav Bhaji ₹138, 30 min mein. Peanut-free ✅ Cart mein daal doon?
          </p>
          <p className="ml-auto w-fit rounded-2xl rounded-br-sm bg-brand px-3 py-1.5 text-white">Haan!</p>
          <div className="rounded-2xl border border-line bg-white p-2.5 shadow-sm">
            <p className="font-extrabold">Ready to order</p>
            <p className="text-muted">Pav Bhaji · ₹138 + ₹34 fees</p>
            <span className="mt-1.5 block rounded-full bg-gradient-to-r from-genie to-pink py-1 text-center font-bold text-white">
              Confirm ₹172
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** What a first-time visitor sees before signing in: what Twiggy does, around a phone showing Genie. */
function Features() {
  const left = FEATURES.slice(0, 4);
  const right = FEATURES.slice(4);
  return (
    <section
      aria-labelledby="features"
      className="soft-band relative overflow-hidden bg-gradient-to-b from-[#f6efff] via-[#fff3ea] to-bg px-4 py-16 sm:py-20"
    >
      <h2
        id="features"
        className="mx-auto max-w-3xl bg-gradient-to-r from-[#6d28d9] via-[#c026d3] to-[#f97316] bg-clip-text text-center text-4xl font-extrabold leading-tight tracking-tight text-transparent sm:text-6xl"
      >
        What's waiting for you on Twiggy?
      </h2>
      <p className="mx-auto mt-4 max-w-xl text-center text-lg text-muted">
        120 restaurants and 3,000 dishes across 6 cities, and a Genie that never orders without you.
      </p>
      <div className="mx-auto mt-12 grid max-w-6xl items-center gap-6 lg:grid-cols-[1fr_auto_1fr]">
        <div className="grid grid-cols-2 gap-4">
          {left.map(([e, t, x], i) => (
            <FeatureTile key={t} emoji={e} title={t} text={x} offset={i % 2 === 1} />
          ))}
        </div>
        <div className="order-first lg:order-none">
          <PhoneMock />
        </div>
        <div className="grid grid-cols-2 gap-4">
          {right.map(([e, t, x], i) => (
            <FeatureTile key={t} emoji={e} title={t} text={x} offset={i % 2 === 0} />
          ))}
        </div>
      </div>
    </section>
  );
}

/** Large food that drifts around the hero (decorative). */
const FLOATERS: { e: string; cls: string; d: string }[] = [
  { e: "🍔", cls: "left-[4%] top-[18%] text-6xl lg:text-8xl", d: "0s" },
  { e: "🍕", cls: "right-[5%] top-[52%] text-6xl lg:text-8xl", d: "-2s" },
  { e: "🥟", cls: "right-[18%] top-[6%] text-5xl lg:text-7xl", d: "-4s" },
  { e: "🍅", cls: "left-[10%] bottom-[24%] text-3xl lg:text-4xl", d: "-1s" },
  { e: "🌶️", cls: "right-[30%] bottom-[22%] text-3xl lg:text-4xl", d: "-3s" },
  { e: "🍩", cls: "left-[42%] top-[8%] text-3xl lg:text-4xl", d: "-5s" },
];

const STATS: [string, string, string][] = [
  ["120", "restaurants", "🏪"],
  ["6", "cities", "📍"],
  ["3,000", "dishes", "🍽️"],
];

const SUGGESTIONS = ["Something spicy under ₹300", "A light Jain lunch", "Biryani for two", "Dessert in 30 minutes"];

function GenieHero() {
  const me = useMe();
  const { genie, openGenie } = useSession();
  const [text, setText] = useState("");
  // An empty box still opens Genie; typed text is sent as the first message.
  const send = (t: string) => (t.trim() ? openGenie(t.trim()) : openGenie());
  return (
    <section className="relative flex min-h-[calc(100svh-4rem)] flex-col overflow-hidden bg-[#1d0f33] text-white">
      <div
        className="absolute inset-0 opacity-90"
        style={{
          background:
            "radial-gradient(60% 80% at 85% 30%, rgba(176,124,255,.55), transparent 70%), radial-gradient(50% 70% at 10% 100%, rgba(255,107,26,.45), transparent 70%), radial-gradient(40% 50% at 50% 0%, rgba(255,95,162,.35), transparent 70%)",
        }}
      />
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full opacity-25"
        aria-hidden
        preserveAspectRatio="none"
        viewBox="0 0 100 100"
      >
        <path d="M-5 70 C 20 40, 10 10, 30 -5" fill="none" stroke="#FF9ACB" strokeWidth=".15" />
        <path d="M105 30 C 80 45, 95 80, 70 105" fill="none" stroke="#C9A7FF" strokeWidth=".15" />
        <path d="M60 -5 C 75 20, 95 25, 105 60" fill="none" stroke="#FFD27A" strokeWidth=".12" />
      </svg>
      {FLOATERS.map((f) => (
        <span
          key={f.e}
          aria-hidden
          className={`hero-float pointer-events-none absolute hidden select-none drop-shadow-[0_12px_18px_rgba(0,0,0,.35)] md:block ${f.cls}`}
          style={{ animationDelay: f.d }}
        >
          {f.e}
        </span>
      ))}
      <div className="relative mx-auto grid w-full max-w-6xl flex-1 items-center gap-4 px-4 py-10 sm:py-14 md:grid-cols-[1.3fr_1fr]">
        <div>
          <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#FFD27A]">
            {greeting()}
            {me.data ? `, ${me.data.name.split(" ")[0]}` : ""}
          </p>
          <h1 className="mt-2 text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl">
            Your wish,{" "}
            <span className="bg-gradient-to-r from-[#FFD27A] via-[#FF9A3D] to-[#FF5FA2] bg-clip-text text-transparent">
              delivered.
            </span>
          </h1>
          <p className="mt-3 max-w-lg text-white/80">
            Tell Genie what you're craving. It checks your diet, allergies and budget, finds the food, and orders only
            when you say yes.
          </p>
          <form
            className="mt-5 flex max-w-xl items-center gap-2 rounded-full bg-white p-1.5 shadow-lg"
            onSubmit={(e) => {
              e.preventDefault();
              send(text);
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Ask Genie: “spicy veg under ₹300, no peanuts”"
              aria-label="Ask Genie"
              maxLength={300}
              className="min-w-0 flex-1 bg-transparent px-4 text-[15px] text-ink outline-none placeholder:text-muted/70"
            />
            <button className="btn-genie !py-2.5" type="submit">
              ✨ Ask Genie
            </button>
          </form>
          <div className="mt-3 flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => send(s)}
                className="rounded-full border border-white/25 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white/90 backdrop-blur hover:bg-white/20"
              >
                {s}
              </button>
            ))}
          </div>
          {me.data || me.isLoading ? null : <DemoButton />}
        </div>
        <button
          type="button"
          onClick={() => openGenie()}
          className="relative mx-auto hidden w-60 md:block lg:w-80"
          aria-label="Open Genie"
        >
          <GenieAvatar character={genie} pose="idle" />
        </button>
      </div>
      <div className="relative mx-auto w-full max-w-4xl px-4 pb-8">
        <dl className="grid grid-cols-3 divide-x divide-white/15 rounded-3xl border border-white/15 bg-white/10 px-2 py-4 backdrop-blur-md sm:py-5">
          {STATS.map(([n, label, icon]) => (
            <div key={label} className="flex items-center justify-center gap-3 px-2">
              <div>
                <dt className="sr-only">{label}</dt>
                <dd className="text-2xl font-extrabold sm:text-4xl">{n}</dd>
                <p className="text-xs text-white/75 sm:text-sm">{label}</p>
              </div>
              <span className="hidden text-3xl sm:inline sm:text-4xl" aria-hidden>
                {icon}
              </span>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function Offers() {
  const meta = useMeta();
  const w = meta.data?.welcomeOffer;
  const cards = [
    {
      title: w ? `${w.percent}% OFF` : "40% OFF",
      sub: w ? `Up to ${rupees(w.maxDiscount)} on your first order` : "On your first order",
      tag: "WELCOME40",
      bg: "linear-gradient(135deg,#FF6B1A,#FF9A3D)",
    },
    {
      title: "FREE DELIVERY",
      sub: "On every order above ₹249",
      tag: "Applied automatically",
      bg: "linear-gradient(135deg,#6C3BFF,#B07CFF)",
    },
    {
      title: "20% OFF",
      sub: "Up to ₹80 at selected restaurants",
      tag: "FLAT20",
      bg: "linear-gradient(135deg,#0E9F6E,#5ED6A6)",
    },
    {
      title: "15% OFF",
      sub: "Up to ₹60 on treats above ₹199",
      tag: "TREAT15",
      bg: "linear-gradient(135deg,#FF5FA2,#FF9AC6)",
    },
  ];
  // Auto-scroll every 4 s, one card at a time; pauses on hover, touch or focus, and stays still
  // for people who prefer reduced motion.
  const strip = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => {
      const el = strip.current;
      if (!el) return;
      const card = el.firstElementChild as HTMLElement | null;
      const step = (card?.offsetWidth ?? 288) + 16;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 8;
      el.scrollTo({ left: atEnd ? 0 : el.scrollLeft + step, behavior: "smooth" });
    }, 4000);
    return () => clearInterval(t);
  }, [paused]);
  return (
    <section aria-labelledby="offers" className="mt-10">
      <h2 id="offers" className="text-xl font-extrabold sm:text-2xl">
        Offers for you
      </h2>
      <p className="text-sm text-muted">The best offer is applied to your cart automatically.</p>
      <div
        ref={strip}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onTouchStart={() => setPaused(true)}
        onTouchEnd={() => setTimeout(() => setPaused(false), 4000)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
        className="-mx-4 mt-4 flex snap-x gap-4 overflow-x-auto scroll-smooth px-4 pb-2 [scrollbar-width:none]"
      >
        {cards.map((c) => (
          <div
            key={c.tag}
            className="relative w-72 shrink-0 snap-start overflow-hidden rounded-3xl p-5 text-white shadow-[var(--shadow-card)]"
            style={{ background: c.bg }}
          >
            <div className="absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/15" />
            <div className="text-2xl font-extrabold tracking-tight">{c.title}</div>
            <div className="mt-1 text-sm font-medium text-white/90">{c.sub}</div>
            <div className="mt-4 inline-block rounded-full border border-dashed border-white/70 px-3 py-1 text-xs font-bold">
              {c.tag}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const FILTERS = [
  { id: "veg_only", label: "Pure veg" },
  { id: "fast", label: "Under 30 mins" },
  { id: "rated", label: "Rated 4.0+" },
  { id: "offers", label: "Offers" },
] as const;

export function HomePage() {
  const me = useMe();
  const { city } = useSession();
  const [cuisine, setCuisine] = useState<string | undefined>();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<Set<string>>(new Set());
  const prefs = usePrefs();
  const toggle = (id: string) =>
    setActive((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const list = useRestaurants({
    city: me.data ? undefined : city,
    cuisine,
    query: query.trim() || undefined,
    veg_only: active.has("veg_only") || prefs.veg,
    healthy_only: prefs.healthy,
    max_eta_minutes: active.has("fast") ? 30 : undefined,
    min_rating: active.has("rated") ? 4 : undefined,
  });
  const restaurants = (list.data?.restaurants ?? []).filter((r) => !active.has("offers") || r.offer);
  const cuisines = list.data?.cuisines ?? Object.keys(CUISINE_STYLE);

  return (
    <>
      <GenieHero />
      {me.data || me.isLoading ? null : <Features />}
      <div className="mx-auto max-w-6xl px-4 pt-2">
        <NudgeStrip />
        <Offers />

        <section aria-labelledby="mind" className="mt-10">
          <h2 id="mind" className="text-xl font-extrabold sm:text-2xl">
            What's on your mind?
          </h2>
          <div className="-mx-4 mt-4 flex gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
            {cuisines.map((c) => {
              const s = cuisineStyle(c);
              const on = cuisine === c;
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCuisine(on ? undefined : c)}
                  aria-pressed={on}
                  className="group flex w-24 shrink-0 flex-col items-center gap-2"
                >
                  <span
                    className={`grid h-20 w-20 place-items-center rounded-full text-4xl shadow-[var(--shadow-card)] transition group-hover:scale-105 ${on ? "ring-4 ring-brand/60" : ""}`}
                    style={{ background: `linear-gradient(135deg, ${s.from}, ${s.to})` }}
                  >
                    {s.emoji}
                  </span>
                  <span className={`text-center text-xs font-bold ${on ? "text-brand" : ""}`}>{c}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section aria-labelledby="near" className="mt-8">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="near" className="text-xl font-extrabold sm:text-2xl">
                {cuisine ? `${cuisine} in ${city}` : `Restaurants in ${city}`}
              </h2>
              {prefs.healthy ? (
                <p className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-ok/10 px-3 py-1 text-sm font-semibold text-ok">
                  🥗 Healthy mode is on: only places with healthier dishes, no junk food.{" "}
                  <button type="button" className="underline" onClick={() => setPrefs({ healthy: false })}>
                    Turn off
                  </button>
                </p>
              ) : null}
              {me.data && (me.data.diet !== "nonveg" || me.data.allergens.length) ? (
                <p className="text-sm text-muted">Showing places with dishes that fit your diet and allergies.</p>
              ) : null}
            </div>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search dishes or restaurants"
              aria-label="Search"
              className="input !w-full !rounded-full !py-2.5 sm:!w-72"
            />
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className="chip"
                aria-pressed={active.has(f.id)}
                onClick={() => toggle(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="mt-6 grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {list.isLoading
              ? Array.from({ length: 6 }, (_, i) => <RestaurantCardSkeleton key={i} />)
              : restaurants.map((r) => <RestaurantCard key={r.id} r={r} />)}
          </div>
          {!list.isLoading && !restaurants.length ? (
            <EmptyState emoji="🔍" title="Nothing matches yet">
              Try removing a filter, or ask Genie to find something close.
            </EmptyState>
          ) : null}
        </section>
      </div>
    </>
  );
}

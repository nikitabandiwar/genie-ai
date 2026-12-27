import { useState } from "react";
import { useMe, useMeta, useRestaurants } from "../api/hooks";
import { RestaurantCard, RestaurantCardSkeleton } from "../components/RestaurantCard";
import { EmptyState } from "../components/ui";
import { GenieAvatar } from "../genie/GenieAvatar";
import { CUISINE_STYLE, cuisineStyle, greeting, rupees } from "../lib/format";
import { useSession } from "../lib/session";

const SUGGESTIONS = ["Something spicy under ₹300", "A light Jain lunch", "Biryani for two", "Dessert in 30 minutes"];

function GenieHero() {
  const me = useMe();
  const { genie, openGenie } = useSession();
  const [text, setText] = useState("");
  const send = (t: string) => t.trim() && openGenie(t.trim());
  return (
    <section className="relative overflow-hidden rounded-[2rem] bg-[#1d0f33] text-white shadow-[var(--shadow-pop)]">
      <div
        className="absolute inset-0 opacity-90"
        style={{
          background:
            "radial-gradient(60% 80% at 85% 30%, rgba(176,124,255,.55), transparent 70%), radial-gradient(50% 70% at 10% 100%, rgba(255,107,26,.45), transparent 70%), radial-gradient(40% 50% at 50% 0%, rgba(255,95,162,.35), transparent 70%)",
        }}
      />
      <div className="relative grid items-center gap-4 p-6 sm:p-10 md:grid-cols-[1.3fr_1fr]">
        <div>
          <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#FFD27A]">
            {greeting()}
            {me.data ? `, ${me.data.name.split(" ")[0]}` : ""}
          </p>
          <h1 className="mt-2 text-3xl font-extrabold leading-tight tracking-tight sm:text-5xl">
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
        </div>
        <button
          type="button"
          onClick={() => openGenie()}
          className="relative mx-auto hidden w-56 md:block lg:w-64"
          aria-label="Open Genie"
        >
          <GenieAvatar character={genie} pose="idle" />
        </button>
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
  return (
    <section aria-labelledby="offers" className="mt-10">
      <h2 id="offers" className="text-xl font-extrabold sm:text-2xl">
        Offers for you
      </h2>
      <p className="text-sm text-muted">The best offer is applied to your cart automatically.</p>
      <div className="-mx-4 mt-4 flex snap-x gap-4 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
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
    veg_only: active.has("veg_only"),
    max_eta_minutes: active.has("fast") ? 30 : undefined,
    min_rating: active.has("rated") ? 4 : undefined,
  });
  const restaurants = (list.data?.restaurants ?? []).filter((r) => !active.has("offers") || r.offer);
  const cuisines = list.data?.cuisines ?? Object.keys(CUISINE_STYLE);

  return (
    <div className="mx-auto max-w-6xl px-4 pt-6">
      <GenieHero />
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
  );
}

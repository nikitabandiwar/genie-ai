import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { HEALTHY_MIN, healthLabel, healthScore, type Dish } from "@twiggy/contracts";
import { ApiRequestError } from "../api/client";
import { useCart, useCartMutations, useMe, useMenu } from "../api/hooks";
import {
  BackLink,
  CuisineArt,
  EmptyState,
  Notice,
  QtyStepper,
  Rating,
  Spice,
  Spinner,
  VegMark,
} from "../components/ui";
import { ALLERGEN_LABEL, dishIcon, rupees } from "../lib/format";
import { setPrefs, usePrefs } from "../lib/prefs";
import { useSession } from "../lib/session";

export function RestaurantPage() {
  const { id = "" } = useParams();
  const me = useMe();
  const signedIn = Boolean(me.data);
  const { city, openGenie } = useSession();
  const menu = useMenu(id, signedIn, city);
  const cart = useCart(signedIn);
  const { add, update } = useCartMutations();
  const nav = useNavigate();
  const loc = useLocation();
  const prefs = usePrefs();
  const vegOnly = prefs.veg;
  const setVegOnly = (f: (v: boolean) => boolean) => setPrefs({ veg: f(prefs.veg) });
  const [showUnsafe, setShowUnsafe] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ dishId: string; current: string } | null>(null);

  const qtyOf = (dishId: string) => cart.data?.lines.find((l) => l.dishId === dishId)?.quantity ?? 0;

  const { safe, unsafe, treats } = useMemo(() => {
    const veg = (menu.data?.dishes ?? []).filter((d) => !vegOnly || d.vegType === "veg");
    const ds = veg.filter((d) => !prefs.healthy || healthScore(d.name) >= HEALTHY_MIN);
    return {
      safe: ds.filter((d) => d.safeForYou),
      unsafe: ds.filter((d) => !d.safeForYou),
      treats: veg.length - ds.length,
    };
  }, [menu.data, vegOnly, prefs.healthy]);

  if (menu.isLoading) {
    return (
      <div className="mx-auto max-w-4xl px-4 pt-6">
        <div className="skeleton h-48" />
        <div className="skeleton mt-6 h-24" />
        <div className="skeleton mt-3 h-24" />
      </div>
    );
  }
  if (menu.isError || !menu.data) {
    return (
      <EmptyState
        emoji="🍽️"
        title="Restaurant not found"
        action={
          <Link to="/" className="btn-primary">
            Back to home
          </Link>
        }
      />
    );
  }
  const r = menu.data.restaurant;
  const wrongCity = r.city !== city;

  const onAdd = (d: Dish, replace = false) => {
    setError(null);
    if (!signedIn) return nav(`/login?next=${encodeURIComponent(loc.pathname)}`);
    add.mutate(
      { dish_id: d.id, replace_cart: replace || undefined },
      {
        onSuccess: () => setConflict(null),
        onError: (e) => {
          if (e instanceof ApiRequestError && e.code === "CART_RESTAURANT_CONFLICT") {
            setConflict({ dishId: d.id, current: cart.data?.restaurant?.name ?? "another restaurant" });
          } else setError(e.message);
        },
      },
    );
  };

  const DishRow = ({ d }: { d: Dish }) => {
    const q = qtyOf(d.id);
    return (
      <li className={`flex gap-4 border-b border-line/70 py-5 last:border-0 ${d.safeForYou ? "" : "opacity-60"}`}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <VegMark type={d.vegType} />
            <Spice level={d.spiceLevel} />
            <HealthBadge name={d.name} />
            {d.rating >= 4.5 ? (
              <span className="rounded-md bg-warn/15 px-1.5 py-0.5 text-[11px] font-bold text-[#9a5b00]">
                Bestseller
              </span>
            ) : null}
          </div>
          <h3 className="mt-1 text-[16px] font-extrabold">{d.name}</h3>
          <div className="mt-0.5 font-bold">{rupees(d.price)}</div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
            <span>★ {d.rating.toFixed(1)}</span>
            <span>Ready in ~{d.prepMinutes} min</span>
            {d.allergens.length ? (
              <span>Contains: {d.allergens.map((a) => ALLERGEN_LABEL[a]).join(", ")}</span>
            ) : (
              <span>No listed allergens</span>
            )}
          </div>
          {!d.safeForYou && d.unsafeReason ? (
            <p className="mt-2 text-xs font-bold text-bad">Not for you: {d.unsafeReason}</p>
          ) : null}
        </div>
        <div className="relative w-28 shrink-0">
          <CuisineArt cuisine={r.cuisine} icon={dishIcon(d.name, r.cuisine)} className="aspect-square rounded-2xl" />
          <div className="absolute inset-x-0 -bottom-3 flex justify-center">
            {!d.safeForYou ? null : q > 0 ? (
              <QtyStepper
                qty={q}
                compact
                disabled={update.isPending}
                onChange={(n) => update.mutate({ dish_id: d.id, quantity: n })}
              />
            ) : (
              <button
                type="button"
                className="rounded-xl border border-brand/40 bg-surface px-6 py-1.5 text-sm font-extrabold text-brand shadow-sm hover:bg-brand/10 disabled:opacity-40"
                disabled={!r.isOpen || wrongCity || add.isPending}
                onClick={() => onAdd(d)}
                aria-label={`Add ${d.name}, ${rupees(d.price)}`}
              >
                ADD
              </button>
            )}
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className="mx-auto max-w-4xl px-4 pb-28 pt-5">
      <BackLink to="/">All restaurants</BackLink>
      <section className="card mt-4 overflow-hidden">
        <div className="grid sm:grid-cols-[1fr_220px]">
          <div className="p-6">
            <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{r.name}</h1>
            <p className="mt-1 text-muted">
              {r.cuisine} · {r.city}
            </p>
            {r.description ? <p className="mt-2 text-sm text-muted">{r.description}</p> : null}
            <div className="mt-4 flex flex-wrap items-center gap-3 text-sm font-bold">
              <Rating value={r.rating} />
              <span>
                🕒 {r.etaMinutes}–{r.etaMinutes + 5} mins
              </span>
              <span>📍 {r.distanceKm} km</span>
              <span>{rupees(r.costForTwo)} for two</span>
              <span className="text-muted">Open {r.openHours}</span>
            </div>
            {r.offer ? (
              <div className="mt-4 inline-flex items-center gap-2 rounded-2xl border border-dashed border-brand/50 bg-brand/5 px-3 py-2 text-sm">
                <span aria-hidden>🏷️</span>
                <b>{r.offer.title}</b> <span className="text-muted">{r.offer.description}</span>
              </div>
            ) : null}
          </div>
          <CuisineArt cuisine={r.cuisine} big className="hidden min-h-full sm:block" />
        </div>
      </section>

      <div className="mt-4 space-y-3">
        {!r.isOpen ? <Notice tone="bad">This restaurant is closed right now and is not taking orders.</Notice> : null}
        {wrongCity ? (
          <Notice tone="warn">This restaurant is in {r.city}. Switch your city to order from it.</Notice>
        ) : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}
        {conflict ? (
          <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
            <p className="flex-1 text-sm">
              Your cart has items from <b>{conflict.current}</b>. Start a new cart with this restaurant?
            </p>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost" onClick={() => setConflict(null)}>
                Keep cart
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() =>
                  onAdd(
                    menu.data!.dishes.find((d) => d.id === conflict.dishId)!,
                    true,
                  )
                }
              >
                Start new cart
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-extrabold">Menu</h2>
        <div className="flex gap-2">
          <button type="button" className="chip" aria-pressed={vegOnly} onClick={() => setVegOnly((v) => !v)}>
            <VegMark type="veg" size={14} /> Veg only
          </button>
          <button type="button" className="chip" onClick={() => openGenie(`What do you recommend at ${r.name}?`)}>
            ✨ Ask Genie
          </button>
        </div>
      </div>
      {treats ? (
        <p className="mt-2 text-sm text-muted">
          🥗 Healthy mode is hiding {treats} treat{treats === 1 ? "" : "s"} (health score under {HEALTHY_MIN}).{" "}
          <button
            type="button"
            className="font-bold text-brand underline-offset-2 hover:underline"
            onClick={() => setPrefs({ healthy: false })}
          >
            Show everything
          </button>
        </p>
      ) : null}
      {signedIn && unsafe.length ? (
        <p className="mt-2 text-sm text-muted">
          {unsafe.length} dish{unsafe.length === 1 ? "" : "es"} hidden because they don't fit your diet or allergies.{" "}
          <button
            type="button"
            className="font-bold text-brand underline-offset-2 hover:underline"
            onClick={() => setShowUnsafe((s) => !s)}
          >
            {showUnsafe ? "Hide" : "Show"}
          </button>
        </p>
      ) : null}
      <ul className="card mt-4 px-5">
        {safe.map((d) => (
          <DishRow key={d.id} d={d} />
        ))}
        {showUnsafe ? unsafe.map((d) => <DishRow key={d.id} d={d} />) : null}
        {!safe.length && !showUnsafe ? (
          <li className="py-8 text-center text-muted">No dishes here fit your filters.</li>
        ) : null}
      </ul>

      {cart.data && cart.data.itemCount > 0 ? (
        <div className="fixed inset-x-0 bottom-4 z-30 px-4">
          <Link
            to="/checkout"
            className="animate-slide-up mx-auto flex max-w-4xl items-center justify-between rounded-2xl bg-ok px-5 py-3.5 font-bold text-white shadow-[var(--shadow-pop)] hover:brightness-105"
          >
            <span>
              {cart.data.itemCount} item{cart.data.itemCount === 1 ? "" : "s"} · {rupees(cart.data.price.total)}
              {cart.data.price.discount ? (
                <span className="ml-2 text-sm font-semibold text-white/85">
                  You save {rupees(cart.data.price.discount)}
                </span>
              ) : null}
            </span>
            <span className="flex items-center gap-2">
              View cart {add.isPending || update.isPending ? <Spinner /> : "→"}
            </span>
          </Link>
        </div>
      ) : null}
    </div>
  );
}

/** Estimated health score (0-100) from the kind of dish, with a word so colour is not the only cue. */
function HealthBadge({ name }: { name: string }) {
  const score = healthScore(name);
  const label = healthLabel(score);
  return (
    <span
      className="health-badge"
      data-label={label}
      title="Health score, estimated from how the dish is cooked and what is in it"
    >
      {label === "Healthy" ? "🥗" : label === "Balanced" ? "⚖️" : "🍩"} {score} · {label}
    </span>
  );
}

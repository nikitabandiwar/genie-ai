import { Link } from "react-router";
import type { RestaurantSummary } from "@twiggy/contracts";
import { rupees } from "../lib/format";
import { CuisineArt, Rating } from "./ui";

export function RestaurantCard({ r }: { r: RestaurantSummary }) {
  return (
    <Link
      to={`/restaurant/${r.id}`}
      className="group block rounded-3xl transition hover:-translate-y-1 focus-visible:-translate-y-1"
      aria-label={`${r.name}, ${r.cuisine}, rated ${r.rating}, ${r.etaMinutes} minutes`}
    >
      <div className="relative">
        <CuisineArt
          cuisine={r.cuisine}
          className={`aspect-[16/10] rounded-3xl shadow-[var(--shadow-card)] ${r.isOpen ? "" : "grayscale"}`}
        />
        {r.offer ? (
          <div className="absolute inset-x-0 bottom-0 rounded-b-3xl bg-gradient-to-t from-black/70 to-transparent px-4 pb-3 pt-10">
            <span className="text-lg font-extrabold uppercase tracking-tight text-white">{r.offer.title}</span>
            <span className="ml-2 text-xs font-semibold text-white/85">above {rupees(r.offer.minSubtotal)}</span>
          </div>
        ) : null}
        {!r.isOpen ? (
          <span className="absolute left-3 top-3 rounded-full bg-ink/85 px-3 py-1 text-xs font-bold text-white">
            Closed now
          </span>
        ) : null}
      </div>
      <div className="px-1 pt-3">
        <h3 className="truncate text-[17px] font-extrabold group-hover:text-brand">{r.name}</h3>
        <div className="mt-1 flex items-center gap-2 text-sm font-semibold">
          <Rating value={r.rating} />
          <span aria-hidden>·</span>
          <span>
            {r.etaMinutes}–{r.etaMinutes + 5} mins
          </span>
        </div>
        <p className="mt-0.5 truncate text-sm text-muted">
          {r.cuisine} · {rupees(r.costForTwo)} for two · {r.distanceKm} km
        </p>
      </div>
    </Link>
  );
}

export function RestaurantCardSkeleton() {
  return (
    <div>
      <div className="skeleton aspect-[16/10] rounded-3xl" />
      <div className="skeleton mt-3 h-5 w-2/3" />
      <div className="skeleton mt-2 h-4 w-1/2" />
    </div>
  );
}

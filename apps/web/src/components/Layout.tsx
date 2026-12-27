import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CITIES, type City } from "@twiggy/contracts";
import { api } from "../api/client";
import { useCart, useMe, useUpdateProfile } from "../api/hooks";
import { GenieHead } from "../genie/GenieAvatar";
import { GenieLauncher } from "../genie/GenieLauncher";
import { HeaderToggles } from "./HeaderToggles";
import { Inbox } from "./Inbox";
import { useSession } from "../lib/session";

function CityPicker() {
  const me = useMe();
  const { city, setGuestCity } = useSession();
  const update = useUpdateProfile();
  const onChange = (c: City) => (me.data ? update.mutate({ city: c }) : setGuestCity(c));
  return (
    <label className="group flex min-w-0 items-center gap-2 rounded-2xl px-2 py-1 hover:bg-bg-2">
      <span aria-hidden className="text-lg">
        📍
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-bold uppercase tracking-wider text-muted">Deliver to</span>
        <select
          aria-label="City"
          value={city}
          onChange={(e) => onChange(e.target.value as City)}
          className="-ml-1 max-w-36 cursor-pointer truncate bg-transparent pr-1 text-sm font-extrabold outline-none"
        >
          {CITIES.map((c) => (
            <option key={c} value={c}>
              {me.data?.address && me.data.address.city === c ? `${me.data.address.label}, ${c}` : c}
            </option>
          ))}
        </select>
      </span>
    </label>
  );
}

function AccountMenu() {
  const me = useMe();
  const { genie } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const nav = useNavigate();
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  if (!me.data) {
    return (
      <Link to="/login" className="btn-ghost !px-4 !py-2">
        Sign in
      </Link>
    );
  }
  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" });
    qc.clear();
    nav("/");
  };
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-full border border-line bg-surface py-1 pl-1 pr-3 text-sm font-bold hover:bg-bg-2"
        aria-expanded={open}
      >
        <GenieHead character={genie} size={30} />
        <span className="hidden max-w-24 truncate sm:inline">{me.data.name.split(" ")[0]}</span>
      </button>
      {open ? (
        <div className="animate-slide-up absolute right-0 top-12 z-50 w-56 overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-[var(--shadow-pop)]">
          {[
            ["/orders", "📦  Your orders"],
            ["/account", "⚙️  Account & preferences"],
            ...(me.data.isAdmin ? [["/admin", "📊  Owner dashboard"]] : []),
          ].map(([to, label]) => (
            <Link
              key={to}
              to={to!}
              onClick={() => setOpen(false)}
              className="block rounded-xl px-3 py-2.5 text-sm font-semibold hover:bg-bg-2"
            >
              {label}
            </Link>
          ))}
          <button
            type="button"
            onClick={() => void logout()}
            className="block w-full rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-bad hover:bg-bad/10"
          >
            ↪ Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}

function CartButton() {
  const me = useMe();
  const cart = useCart(Boolean(me.data));
  const n = cart.data?.itemCount ?? 0;
  return (
    <NavLink
      to="/checkout"
      className="relative grid h-11 w-11 place-items-center rounded-full border border-line bg-surface text-xl hover:bg-bg-2"
      aria-label={`Cart, ${n} item${n === 1 ? "" : "s"}`}
    >
      🛍️
      {n > 0 ? (
        <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1 text-[11px] font-extrabold text-white">
          {n}
        </span>
      ) : null}
    </NavLink>
  );
}

export function Layout() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b border-line/70 bg-bg/85 backdrop-blur-lg">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4">
          <Link to="/" className="flex items-baseline gap-1.5" aria-label="Twiggy home">
            <span className="wordmark text-[26px]">twiggy</span>
          </Link>
          <div className="mx-1 hidden h-8 w-px bg-line sm:block" />
          <CityPicker />
          <div className="ml-auto flex items-center gap-2">
            <div className="hidden md:block">
              <HeaderToggles />
            </div>
            <Inbox />
            <CartButton />
            <AccountMenu />
          </div>
        </div>
        <div className="flex justify-end border-t border-line/50 px-4 py-1.5 md:hidden">
          <HeaderToggles />
        </div>
      </header>
      <main className="flex-1">
        <Outlet />
      </main>
      <footer className="mt-16 border-t border-line/70 bg-surface/60">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-8 pb-24 text-sm text-muted sm:flex-row sm:items-center sm:justify-between sm:pr-48">
          <span>
            <span className="wordmark text-base">twiggy</span> · Food delivery in Bengaluru, Mumbai, Delhi, Hyderabad,
            Chennai and Pune
          </span>
          <span>Genie checks your diet and allergies on every order, and never orders without your yes.</span>
        </div>
      </footer>
      <GenieLauncher />
    </div>
  );
}

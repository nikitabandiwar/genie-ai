import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ALLERGENS, CITIES, DIETS, type City, type Diet, type GenieCharacter } from "@twiggy/contracts";
import { api } from "../api/client";
import { keys, useMe, useUpdateProfile } from "../api/hooks";
import { Notice, Spinner } from "../components/ui";
import { GenieAvatar, GenieHead } from "../genie/GenieAvatar";
import { ALLERGEN_LABEL, DIET_LABEL } from "../lib/format";
import type { LatLng } from "../lib/route";

// Leaflet loads only when the address map is shown.
const AddressMap = lazy(() => import("../components/AddressMap"));

interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}

function McpTokens() {
  const qc = useQueryClient();
  const tokens = useQuery({
    queryKey: keys.tokens,
    queryFn: async () => (await api<{ tokens: TokenRow[] }>("/api/tokens")).tokens,
  });
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const create = async () => {
    const res = await api<{ token: string }>("/api/tokens", { body: { name: "My assistant" } });
    setFresh(res.token);
    void qc.invalidateQueries({ queryKey: keys.tokens });
  };
  const revoke = async (id: string) => {
    await api(`/api/tokens/${id}`, { method: "DELETE" });
    void qc.invalidateQueries({ queryKey: keys.tokens });
  };
  return (
    <section className="card p-6">
      <h2 className="text-lg font-extrabold">Personal tokens (Claude Code, Cursor, MCP Inspector)</h2>
      <p className="mt-1 text-sm text-muted">
        Create a personal token and add the Twiggy MCP server (
        <code className="rounded bg-bg-2 px-1">{location.origin}/mcp</code>) to your assistant. It gets the same safety
        rules as Genie.
      </p>
      {fresh ? (
        <div className="mt-4 rounded-2xl border border-ok/30 bg-ok/5 p-4">
          <p className="text-sm font-bold text-ok">Copy this token now. You won't see it again.</p>
          <div className="mt-2 flex gap-2">
            <code className="min-w-0 flex-1 truncate rounded-xl bg-surface px-3 py-2 text-sm">{fresh}</code>
            <button
              type="button"
              className="btn-ghost !py-2"
              onClick={() => {
                void navigator.clipboard.writeText(fresh);
                setCopied(true);
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      ) : null}
      <ul className="mt-4 divide-y divide-line/70">
        {tokens.data?.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-3 text-sm">
            <code className="rounded bg-bg-2 px-2 py-0.5">{t.prefix}…</code>
            <span className="flex-1 text-muted">
              {t.lastUsedAt ? `Last used ${new Date(t.lastUsedAt).toLocaleDateString("en-IN")}` : "Never used"}
              {t.expiresAt ? ` · expires ${new Date(t.expiresAt).toLocaleDateString("en-IN")}` : ""}
            </span>
            <button type="button" className="font-bold text-bad hover:underline" onClick={() => void revoke(t.id)}>
              Revoke
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="btn-ghost mt-3" onClick={() => void create()}>
        + New token
      </button>
    </section>
  );
}

interface GrantRow {
  id: string;
  client: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Apps connected through "Sign in with Twiggy" (OAuth), e.g. claude.ai or ChatGPT. */
function ConnectedApps() {
  const qc = useQueryClient();
  const grants = useQuery({
    queryKey: ["oauth-grants"],
    queryFn: async () => (await api<{ grants: GrantRow[] }>("/api/oauth/grants")).grants,
  });
  const disconnect = async (id: string) => {
    await api(`/api/oauth/grants/${id}`, { method: "DELETE" });
    void qc.invalidateQueries({ queryKey: ["oauth-grants"] });
  };
  return (
    <section className="card p-6">
      <h2 className="text-lg font-extrabold">Connected apps</h2>
      <p className="mt-1 text-sm text-muted">
        In claude.ai or ChatGPT, add a custom connector with{" "}
        <code className="rounded bg-bg-2 px-1">{location.origin}/mcp</code> and choose “Sign in with Twiggy”. No token
        to copy.
      </p>
      {grants.data?.length ? (
        <ul className="mt-4 divide-y divide-line/70">
          {grants.data.map((g) => (
            <li key={g.id} className="flex items-center gap-3 py-3 text-sm">
              <span className="font-bold">{g.client}</span>
              <span className="flex-1 text-muted">
                Connected {new Date(g.createdAt).toLocaleDateString("en-IN")}
                {g.lastUsedAt ? ` · last used ${new Date(g.lastUsedAt).toLocaleDateString("en-IN")}` : ""}
              </span>
              <button
                type="button"
                className="font-bold text-bad hover:underline"
                onClick={() => void disconnect(g.id)}
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm text-muted">No apps connected yet.</p>
      )}
    </section>
  );
}

export function AccountPage() {
  const me = useMe();
  const update = useUpdateProfile();
  const [params] = useSearchParams();
  const welcome = params.get("welcome") === "1";
  const navigate = useNavigate();
  const [saved, setSaved] = useState(false);
  const [form, setForm] = useState({
    name: "",
    city: "Bengaluru" as City,
    diet: "veg" as Diet,
    allergens: [] as string[],
    budget: "",
    label: "Home",
    line1: "",
    pin: null as LatLng | null,
    genie: "him" as GenieCharacter,
  });

  useEffect(() => {
    const p = me.data;
    if (!p) return;
    setForm({
      name: p.name,
      city: p.city,
      diet: p.diet,
      allergens: p.allergens,
      budget: p.budget ? String(p.budget) : "",
      label: p.address?.label ?? "Home",
      line1: p.address?.line1 ?? "",
      pin:
        p.address?.lat !== undefined && p.address?.lng !== undefined
          ? { lat: p.address.lat, lng: p.address.lng }
          : null,
      genie: p.genie,
    });
  }, [me.data]);

  if (me.isLoading) return null;
  if (!me.data) return <Navigate to="/login?next=/account" replace />;

  const toggleAllergen = (a: string) =>
    setForm((f) => ({
      ...f,
      allergens: f.allergens.includes(a) ? f.allergens.filter((x) => x !== a) : [...f.allergens, a],
    }));

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const budget = form.budget.trim() ? Number(form.budget) : null;
    update.mutate(
      {
        name: form.name,
        city: form.city,
        diet: form.diet,
        allergens: form.allergens,
        budget: budget && Number.isFinite(budget) ? Math.round(budget) : null,
        address: form.line1.trim()
          ? {
              label: form.label || "Home",
              line1: form.line1.trim(),
              city: form.city,
              ...(form.pin ? { lat: form.pin.lat, lng: form.pin.lng } : {}),
            }
          : null,
        genie: form.genie,
      },
      {
        onSuccess: () => {
          setSaved(true);
          // First-time setup after sign-up: preferences saved, go straight to the food.
          if (welcome) navigate("/", { replace: true });
        },
      },
    );
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 pt-6">
      <h1 className="text-2xl font-extrabold">Account & preferences</h1>
      {welcome ? (
        <Notice tone="info">
          Welcome to Twiggy! Set your diet and allergies so every menu, search and Genie suggestion fits you.
        </Notice>
      ) : null}

      <form onSubmit={save} className="space-y-6">
        <section className="card p-6">
          <h2 className="text-lg font-extrabold">Food preferences</h2>
          <p className="text-sm text-muted">
            Applied everywhere: menus, search, your cart and Genie. Orders are always re-checked.
          </p>
          <fieldset className="mt-4">
            <legend className="label">Diet</legend>
            <div className="flex flex-wrap gap-2">
              {DIETS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className="chip"
                  aria-pressed={form.diet === d}
                  onClick={() => setForm((f) => ({ ...f, diet: d }))}
                >
                  {DIET_LABEL[d]}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="mt-5">
            <legend className="label">Allergies</legend>
            <div className="flex flex-wrap gap-2">
              {ALLERGENS.map((a) => (
                <button
                  key={a}
                  type="button"
                  className="chip"
                  aria-pressed={form.allergens.includes(a)}
                  onClick={() => toggleAllergen(a)}
                >
                  {form.allergens.includes(a) ? "✓ " : ""}
                  {ALLERGEN_LABEL[a]}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="mt-5 max-w-xs">
            <label className="label" htmlFor="budget">
              Usual budget per order (₹)
            </label>
            <input
              id="budget"
              inputMode="numeric"
              className="input"
              placeholder="e.g. 500"
              value={form.budget}
              onChange={(e) => setForm((f) => ({ ...f, budget: e.target.value.replace(/\D/g, "").slice(0, 6) }))}
            />
            <p className="mt-1 text-xs text-muted">Genie checks with you before going over it.</p>
          </div>
        </section>

        <section className="card p-6">
          <h2 className="text-lg font-extrabold">Delivery address</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-[140px_1fr]">
            <div>
              <label className="label" htmlFor="label">
                Label
              </label>
              <input
                id="label"
                className="input"
                maxLength={30}
                value={form.label}
                onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
              />
            </div>
            <div>
              <label className="label" htmlFor="line1">
                Address
              </label>
              <input
                id="line1"
                className="input"
                maxLength={160}
                placeholder="Flat, building, street, area"
                value={form.line1}
                onChange={(e) => setForm((f) => ({ ...f, line1: e.target.value }))}
              />
            </div>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="city">
                City
              </label>
              <select
                id="city"
                className="input"
                value={form.city}
                // A new city starts the pin at that city's centre.
                onChange={(e) => setForm((f) => ({ ...f, city: e.target.value as City, pin: null }))}
              >
                {CITIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="name">
                Your name
              </label>
              <input
                id="name"
                className="input"
                maxLength={80}
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
          </div>
          <div className="mt-4">
            <Suspense fallback={<div className="skeleton h-64" />}>
              <AddressMap city={form.city} value={form.pin} onChange={(pin) => setForm((f) => ({ ...f, pin }))} />
            </Suspense>
          </div>
        </section>

        <section className="card p-6">
          <h2 className="text-lg font-extrabold">Your Genie</h2>
          <p className="text-sm text-muted">Pick the assistant who helps you order.</p>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:max-w-md">
            {(["him", "her"] as const).map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={form.genie === g}
                onClick={() => setForm((f) => ({ ...f, genie: g }))}
                className={`rounded-3xl border-2 p-3 transition ${form.genie === g ? "border-genie bg-genie/5" : "border-line hover:border-genie/40"}`}
              >
                <div className="mx-auto w-32">
                  <GenieAvatar character={g} pose={form.genie === g ? "success" : "idle"} orbit={false} />
                </div>
                <span className="mt-2 flex items-center justify-center gap-2 font-bold">
                  <GenieHead character={g} size={24} /> {g === "him" ? "Genie (him)" : "Genie (her)"}
                </span>
              </button>
            ))}
          </div>
        </section>

        <div className="sticky bottom-4 z-10 flex items-center gap-3 rounded-2xl border border-line bg-surface/95 p-3 shadow-[var(--shadow-pop)] backdrop-blur">
          <button className="btn-primary" disabled={update.isPending}>
            {update.isPending ? <Spinner /> : null} Save changes
          </button>
          {saved ? <span className="text-sm font-bold text-ok">Saved ✓</span> : null}
          {update.error ? <span className="text-sm font-bold text-bad">{update.error.message}</span> : null}
        </div>
      </form>

      <ConnectedApps />
      <McpTokens />
    </div>
  );
}

import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CITIES, type City, type Profile } from "@twiggy/contracts";
import { api } from "../api/client";
import { keys } from "../api/hooks";
import { Notice, Spinner } from "../components/ui";
import { GenieAvatar } from "../genie/GenieAvatar";
import { useSession } from "../lib/session";

/** Only allow in-app redirect targets (prevents open redirects). */
function safeNext(next: string | null): string {
  // Same-site paths only: no "//host", and no backslashes (browsers read "/\\host" as "//host").
  return next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/";
}

export function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const nav = useNavigate();
  const qc = useQueryClient();
  const { city: guestCity, genie } = useSession();
  const [form, setForm] = useState({ name: "", email: "", password: "", city: guestCity as City });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === "login" ? { email: form.email, password: form.password } : form;
      const res = await api<{ profile: Profile }>(`/api/auth/${mode}`, { body });
      qc.clear();
      qc.setQueryData(keys.me, res.profile);
      // A new account goes to its profile, unless it was created on the way somewhere (e.g. connecting an app).
      nav(mode === "signup" && next === "/" ? "/account?welcome=1" : next, { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto grid max-w-5xl items-center gap-8 px-4 py-10 md:grid-cols-2">
      <div className="hidden md:block">
        <div className="mx-auto w-72">
          <GenieAvatar character={genie} pose={mode === "login" ? "idle" : "found"} />
        </div>
        <p className="mt-4 text-center text-lg font-bold">
          {mode === "login"
            ? "Welcome back! Your usual is a wish away."
            : "Tell me your diet and allergies once. I'll remember every time."}
        </p>
      </div>
      <form onSubmit={(e) => void submit(e)} className="card mx-auto w-full max-w-md p-7" noValidate>
        <h1 className="text-2xl font-extrabold">{mode === "login" ? "Sign in" : "Create your account"}</h1>
        <p className="mt-1 text-sm text-muted">
          {mode === "login" ? (
            <>
              New to Twiggy?{" "}
              <Link to={`/signup?next=${encodeURIComponent(next)}`} className="font-bold text-brand">
                Create an account
              </Link>
            </>
          ) : (
            <>
              Already have an account?{" "}
              <Link to={`/login?next=${encodeURIComponent(next)}`} className="font-bold text-brand">
                Sign in
              </Link>
            </>
          )}
        </p>
        <div className="mt-6 space-y-4">
          {mode === "signup" ? (
            <div>
              <label className="label" htmlFor="name">
                Name
              </label>
              <input
                id="name"
                className="input"
                autoComplete="name"
                required
                maxLength={80}
                value={form.name}
                onChange={set("name")}
              />
            </div>
          ) : null}
          <div>
            <label className="label" htmlFor="email">
              Email
            </label>
            <input
              id="email"
              type="email"
              className="input"
              autoComplete="email"
              required
              value={form.email}
              onChange={set("email")}
            />
          </div>
          <div>
            <label className="label" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              type="password"
              className="input"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={mode === "signup" ? 10 : 1}
              value={form.password}
              onChange={set("password")}
            />
            {mode === "signup" ? (
              <p className="mt-1 text-xs text-muted">At least 10 characters, with letters and a number.</p>
            ) : null}
          </div>
          {mode === "signup" ? (
            <div>
              <label className="label" htmlFor="city">
                City
              </label>
              <select id="city" className="input" value={form.city} onChange={set("city")}>
                {CITIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
          ) : null}
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <button className="btn-primary w-full !py-3" disabled={busy}>
            {busy ? <Spinner /> : null} {mode === "login" ? "Sign in" : "Create account"}
          </button>
        </div>
      </form>
    </div>
  );
}

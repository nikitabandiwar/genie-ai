import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, ApiRequestError } from "../api/client";
import { useMe } from "../api/hooks";
import { Notice, Spinner } from "../components/ui";
import { GenieHead } from "../genie/GenieAvatar";
import { useSession } from "../lib/session";

const KEYS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
];

/**
 * Consent screen for apps connecting through OAuth (claude.ai, ChatGPT, ...). It shows who is
 * asking and exactly where you will be sent back, then the server re-checks everything on submit.
 */
export function ConnectAuthorizePage() {
  const [params] = useSearchParams();
  const me = useMe();
  const { genie } = useSession();
  const [info, setInfo] = useState<{ client: { name: string; redirectHost: string } } | { error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const request: Record<string, string> = {};
  for (const k of KEYS) {
    const v = params.get(k);
    if (v) request[k] = v;
  }
  const fixedError = params.get("error");
  const requestKey = JSON.stringify(request);

  useEffect(() => {
    if (fixedError) return;
    void api<{ client: { name: string; redirectHost: string } } | { error: string }>("/api/oauth/authorize/info", {
      body: JSON.parse(requestKey) as Record<string, string>,
    })
      .then(setInfo)
      .catch(() => setInfo({ error: "This sign-in link could not be checked. Please start again from the app." }));
  }, [requestKey, fixedError]);

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ redirect: string }>("/api/oauth/authorize", { body: { ...request, approve } });
      window.location.assign(res.redirect);
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  };

  const here = `${location.pathname}${location.search}`;
  const problem = fixedError ?? (info && "error" in info ? info.error : null);

  return (
    <div className="mx-auto max-w-md py-10">
      <div className="card p-7 text-center">
        <GenieHead character={genie} pose={problem ? "error" : "waiting"} size={72} className="mx-auto" />
        {problem ? (
          <>
            <h1 className="mt-4 text-xl font-extrabold">This link can't be used</h1>
            <p className="mt-2 text-sm text-muted">{problem}</p>
            <Link to="/" className="btn-ghost mt-6">
              Go to Twiggy
            </Link>
          </>
        ) : !info || me.isLoading ? (
          <Spinner className="mx-auto mt-6" />
        ) : !me.data ? (
          <>
            <h1 className="mt-4 text-xl font-extrabold">
              Sign in to connect <span className="text-genie">{"client" in info ? info.client.name : ""}</span>
            </h1>
            <p className="mt-2 text-sm text-muted">Use your Twiggy account to continue.</p>
            <div className="mt-6 flex justify-center gap-2">
              <Link to={`/login?next=${encodeURIComponent(here)}`} className="btn-primary">
                Sign in
              </Link>
              <Link to={`/signup?next=${encodeURIComponent(here)}`} className="btn-ghost">
                Create account
              </Link>
            </div>
          </>
        ) : "client" in info ? (
          <>
            <h1 className="mt-4 text-xl font-extrabold">
              Allow <span className="text-genie">{info.client.name}</span> to order on Twiggy for you?
            </h1>
            <p className="mt-2 text-sm text-muted">
              Signed in as <b className="text-ink">{me.data.email ?? me.data.name}</b>
            </p>
            <ul className="mt-5 space-y-2 rounded-2xl bg-bg-2 p-4 text-left text-sm">
              <li>✅ Search restaurants and menus that fit your diet and allergies</li>
              <li>✅ Manage your cart and preview orders</li>
              <li>✅ Place an order only after you confirm it in that app</li>
              <li>✅ Track and cancel your orders</li>
              <li>🚫 It can't see your password or change your profile</li>
            </ul>
            <Notice tone="info" className="mt-4 text-left">
              After you choose, you'll go back to <b>{info.client.redirectHost}</b>. If that's not the app you started
              from, choose Deny.
            </Notice>
            {error ? (
              <Notice tone="bad" className="mt-3 text-left">
                {error}
              </Notice>
            ) : null}
            <div className="mt-6 flex gap-2">
              <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => void decide(false)}>
                Deny
              </button>
              <button type="button" className="btn-primary flex-1" disabled={busy} onClick={() => void decide(true)}>
                {busy ? <Spinner className="!h-4 !w-4" /> : "Allow"}
              </button>
            </div>
            <p className="mt-4 text-xs text-muted">You can disconnect it any time from Account → Connected apps.</p>
          </>
        ) : null}
      </div>
    </div>
  );
}

import { useQuery } from "@tanstack/react-query";
import { api, ApiRequestError } from "../api/client";
import { useMe } from "../api/hooks";
import { EmptyState, Spinner } from "../components/ui";
import { rupees } from "../lib/format";

/** Shape of GET /api/admin/overview (server: services/admin.ts). */
interface Overview {
  generatedAt: string;
  users: { total: number; new24h: number; new7d: number; evalAndDemo: number };
  orders: {
    total: number;
    last24h: number;
    cancelled24h: number;
    gmv24h: number;
    gmvAll: number;
    discountsAll: number;
    avgOrderValue24h: number;
    byHour: { hour: string; count: number }[];
    byCity: { city: string; orders: number; gmv: number }[];
    topRestaurants: { name: string; city: string; orders: number; gmv: number }[];
  };
  genie: {
    day: string;
    turns: number;
    modelCalls: number;
    modelCallCap: number;
    tokens: number;
    costUsd: number;
    people: number;
    models: string[];
    topUsers: {
      name: string;
      email: string | null;
      kind: string;
      turns: number;
      modelCalls: number;
      tokens: number;
      costUsd: number;
    }[];
  };
  health: {
    status: "ok";
    dbLatencyMs: number;
    uptimeSeconds: number;
    memoryMb: number;
    node: string;
    region: string | null;
  };
  recentOrders: {
    id: string;
    placedAt: string;
    cancelled: boolean;
    total: number;
    restaurant: string;
    city: string;
    customer: string;
    email: string | null;
    kind: string;
  }[];
  activity: { at: string; action: string; who: string; email: string | null }[];
}

const ACTION_LABEL: Record<string, string> = {
  "auth.signup": "signed up",
  "auth.login": "signed in",
  "auth.login_failed": "failed a sign-in",
  "profile.update": "updated their profile",
  "oauth.approve": "connected an AI app",
  "oauth.revoke": "disconnected an AI app",
  "order.place": "placed an order",
  "order.cancel": "cancelled an order",
  "token.issue": "created an MCP token",
  "token.revoke": "revoked an MCP token",
  "demo.start": "started the demo",
};

const time = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs font-bold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-3xl font-extrabold tabular-nums">{value}</p>
      {sub ? <p className="mt-0.5 text-xs text-muted">{sub}</p> : null}
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card p-4">
      <h2 className="mb-3 font-extrabold">{title}</h2>
      {children}
    </section>
  );
}

/** Orders per hour for the last 24 hours: one series, one hue, hover shows the exact count. */
function HourBars({ data, now }: { data: Overview["orders"]["byHour"]; now: string }) {
  const end = new Date(now);
  const hours = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(end.getTime() - (23 - i) * 3600_000);
    const key = d.toISOString().slice(0, 13);
    return { key, label: d.toLocaleTimeString("en-IN", { hour: "numeric" }), count: 0 };
  });
  for (const r of data) {
    const h = hours.find((x) => x.key === r.hour);
    if (h) h.count = r.count;
  }
  const max = Math.max(1, ...hours.map((h) => h.count));
  return (
    <div>
      <div className="flex h-36 items-end gap-[2px]" role="img" aria-label="Orders per hour, last 24 hours">
        {hours.map((h) => (
          <div
            key={h.key}
            className="group relative flex h-full flex-1 items-end"
            title={`${h.label}: ${h.count} orders`}
          >
            <div
              className="w-full rounded-t-[4px] bg-genie transition group-hover:bg-pink"
              style={{ height: `${h.count ? Math.max(4, (h.count / max) * 100) : 0}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between border-t border-line pt-1 text-[10px] text-muted">
        <span>{hours[0]!.label}</span>
        <span>{hours[12]!.label}</span>
        <span>now</span>
      </div>
    </div>
  );
}

/** Horizontal bars with the numbers written out, so the chart doubles as its own table. */
function RowBars({ rows }: { rows: { label: string; value: number; note: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="text-sm text-muted">No orders yet.</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} title={`${r.label}: ${r.note}`}>
          <div className="flex justify-between text-sm">
            <span className="font-semibold">{r.label}</span>
            <span className="tabular-nums text-muted">{r.note}</span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-bg-2">
            <div className="h-2 rounded-full bg-genie" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AdminPage() {
  const me = useMe();
  const q = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: () => api<Overview>("/api/admin/overview"),
    enabled: Boolean(me.data?.isAdmin),
    refetchInterval: 15_000,
    retry: false,
  });

  if (me.isLoading || (me.data?.isAdmin && q.isLoading))
    return (
      <div className="grid place-items-center py-24">
        <Spinner />
      </div>
    );
  if (!me.data?.isAdmin || (q.error instanceof ApiRequestError && q.error.status === 404))
    return <EmptyState emoji="🧭" title="Page not found" />;
  if (q.error || !q.data) return <EmptyState emoji="⚠️" title="Couldn't load the dashboard" />;

  const o = q.data;
  const capPct = o.genie.modelCallCap ? Math.round((o.genie.modelCalls / o.genie.modelCallCap) * 100) : 0;
  const up = o.health.uptimeSeconds;
  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-extrabold">Owner dashboard</h1>
          <p className="text-sm text-muted">Live: refreshes every 15 seconds · updated {time(o.generatedAt)}</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full bg-ok/10 px-3 py-1 text-sm font-bold text-ok">
          <span className="h-2 w-2 rounded-full bg-ok" aria-hidden /> Healthy · DB {o.health.dbLatencyMs} ms
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          label="Orders, last 24 h"
          value={String(o.orders.last24h)}
          sub={`${o.orders.cancelled24h} cancelled · ${o.orders.total} all time`}
        />
        <Tile
          label="Revenue, last 24 h"
          value={rupees(o.orders.gmv24h)}
          sub={`Avg order ${rupees(o.orders.avgOrderValue24h)} · ${rupees(o.orders.gmvAll)} all time`}
        />
        <Tile
          label="Customers"
          value={String(o.users.total)}
          sub={`+${o.users.new24h} today · +${o.users.new7d} this week · ${o.users.evalAndDemo} eval/demo`}
        />
        <Tile
          label="Genie today"
          value={`${o.genie.turns} turns`}
          sub={`${o.genie.people} people · ${o.genie.modelCalls}/${o.genie.modelCallCap} model calls (${capPct}%) · $${o.genie.costUsd.toFixed(2)}`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Panel title="Orders per hour (last 24 h)">
          <HourBars data={o.orders.byHour} now={o.generatedAt} />
        </Panel>
        <Panel title="Orders by city (7 days)">
          <RowBars
            rows={o.orders.byCity.map((c) => ({
              label: c.city,
              value: c.orders,
              note: `${c.orders} · ${rupees(c.gmv)}`,
            }))}
          />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Recent orders">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="py-1 pr-2 font-semibold">When</th>
                  <th className="py-1 pr-2 font-semibold">Who</th>
                  <th className="py-1 pr-2 font-semibold">Restaurant</th>
                  <th className="py-1 text-right font-semibold">Total</th>
                </tr>
              </thead>
              <tbody>
                {o.recentOrders.map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td className="py-1.5 pr-2 text-muted">{time(r.placedAt)}</td>
                    <td className="py-1.5 pr-2">
                      {r.customer}
                      <span className="block text-xs text-muted">{r.email ?? r.kind}</span>
                    </td>
                    <td className="py-1.5 pr-2">
                      {r.restaurant}
                      <span className="block text-xs text-muted">{r.city}</span>
                    </td>
                    <td className={`py-1.5 text-right tabular-nums ${r.cancelled ? "text-muted line-through" : ""}`}>
                      {rupees(r.total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!o.recentOrders.length ? <p className="py-3 text-sm text-muted">No orders yet.</p> : null}
          </div>
        </Panel>
        <Panel title="Who is doing what">
          <ul className="space-y-1.5 text-sm">
            {o.activity.map((a, i) => (
              <li key={i} className="flex justify-between gap-3 border-b border-line pb-1.5 last:border-0">
                <span>
                  <b>{a.who}</b> {ACTION_LABEL[a.action] ?? a.action}
                  {a.email ? <span className="text-xs text-muted"> · {a.email}</span> : null}
                </span>
                <span className="shrink-0 text-xs text-muted">{time(a.at)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Top restaurants (7 days)">
          <RowBars
            rows={o.orders.topRestaurants.map((r) => ({
              label: `${r.name}, ${r.city}`,
              value: r.orders,
              note: `${r.orders} · ${rupees(r.gmv)}`,
            }))}
          />
        </Panel>
        <Panel title="Genie's busiest users today">
          <ul className="space-y-1.5 text-sm">
            {o.genie.topUsers.map((u, i) => (
              <li key={i} className="flex justify-between gap-2">
                <span>
                  {u.name} <span className="text-xs text-muted">{u.email ?? u.kind}</span>
                </span>
                <span className="tabular-nums text-muted">
                  {u.turns} turns · {u.modelCalls} calls · {u.tokens.toLocaleString("en-IN")} tokens · $
                  {u.costUsd.toFixed(4)}
                </span>
              </li>
            ))}
            {!o.genie.topUsers.length ? <li className="text-muted">Nobody has used Genie today.</li> : null}
          </ul>
        </Panel>
        <Panel title="System health">
          <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
            <dt className="text-muted">Status</dt>
            <dd className="font-semibold text-ok">✓ OK</dd>
            <dt className="text-muted">Database</dt>
            <dd>{o.health.dbLatencyMs} ms</dd>
            <dt className="text-muted">Uptime</dt>
            <dd>{up < 3600 ? `${Math.round(up / 60)} min` : `${(up / 3600).toFixed(1)} h`}</dd>
            <dt className="text-muted">Memory</dt>
            <dd>{o.health.memoryMb} MB</dd>
            <dt className="text-muted">Runtime</dt>
            <dd>
              Node {o.health.node}
              {o.health.region ? ` · ${o.health.region}` : ""}
            </dd>
            <dt className="text-muted">Genie models</dt>
            <dd className="text-xs">{o.genie.models.join(" → ") || "none"}</dd>
            <dt className="text-muted">Discounts given</dt>
            <dd>{rupees(o.orders.discountsAll)}</dd>
          </dl>
        </Panel>
      </div>
    </div>
  );
}

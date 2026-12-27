import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { LIFECYCLE_STEPS } from "../lib/orders";
import type { Order } from "@twiggy/contracts";
import { api } from "../api/client";
import { keys, useMe, useOrder, useOrders } from "../api/hooks";
import { BackLink, EmptyState, Notice, Spinner, VegMark } from "../components/ui";
import { GenieAvatar } from "../genie/GenieAvatar";
import { rupees, STATUS_LABEL } from "../lib/format";
import { useSession } from "../lib/session";
import { BillRow } from "./Checkout";

// Leaflet loads only on the tracking page.
const DeliveryMap = lazy(() => import("../components/DeliveryMap"));

/** Live order updates over Server-Sent Events, written into the query cache. */
export function useOrderStream(id: string, active: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!active) return;
    const es = new EventSource(`/api/orders/${id}/events`);
    es.onmessage = (m) => {
      const data = JSON.parse(m.data as string) as { type: string; order: Order };
      if (data.type === "order") {
        qc.setQueryData(keys.order(id), data.order);
        if (data.order.status === "DELIVERED" || data.order.status === "CANCELLED") es.close();
      }
    };
    // Streams end on purpose (serverless time limits) and the browser reconnects by itself. It
    // gives up only on an HTTP error such as 401 or 404, which leaves the stream CLOSED.
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) es.close();
    };
    return () => es.close();
  }, [id, active, qc]);
}

export function OrderProgress({ order }: { order: Order }) {
  const reached = new Set(order.timeline.map((e) => e.status));
  if (order.status === "CANCELLED") return <Notice tone="bad">This order was cancelled.</Notice>;
  return (
    <ol className="grid grid-cols-5 gap-1" aria-label="Order progress">
      {LIFECYCLE_STEPS.map((s, i) => {
        const done = reached.has(s.status);
        const current = order.status === s.status;
        return (
          <li key={s.status} className="flex flex-col items-center text-center">
            <div className="flex w-full items-center">
              <span className={`h-1 flex-1 rounded ${i === 0 ? "invisible" : done ? "bg-ok" : "bg-line"}`} />
              <span
                className={`grid h-9 w-9 place-items-center rounded-full text-lg transition ${done ? "bg-ok text-white" : "bg-bg-2"} ${current ? "ring-4 ring-ok/25" : ""}`}
              >
                {s.icon}
              </span>
              <span
                className={`h-1 flex-1 rounded ${i === LIFECYCLE_STEPS.length - 1 ? "invisible" : reached.has(LIFECYCLE_STEPS[i + 1]!.status) ? "bg-ok" : "bg-line"}`}
              />
            </div>
            <span
              className={`mt-2 text-[11px] font-bold leading-tight ${current ? "text-ok" : done ? "" : "text-muted"}`}
            >
              {s.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function OrderTrackPage() {
  const { id = "" } = useParams();
  const me = useMe();
  const { genie } = useSession();
  const order = useOrder(id);
  const qc = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = order.data && order.data.status !== "DELIVERED" && order.data.status !== "CANCELLED";
  useOrderStream(id, Boolean(live));

  if (me.isLoading) return null;
  if (!me.data) return <Navigate to={`/login?next=/orders/${id}`} replace />;
  if (order.isLoading)
    return (
      <div className="mx-auto max-w-3xl px-4 pt-6">
        <div className="skeleton h-80" />
      </div>
    );
  if (!order.data)
    return (
      <EmptyState
        emoji="📦"
        title="Order not found"
        action={
          <Link to="/orders" className="btn-primary">
            Your orders
          </Link>
        }
      />
    );
  const o = order.data;

  const cancel = async () => {
    setCancelling(true);
    setError(null);
    try {
      const res = await api<{ order: Order }>(`/api/orders/${o.id}/cancel`, { body: {} });
      qc.setQueryData(keys.order(o.id), res.order);
      void qc.invalidateQueries({ queryKey: keys.orders });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCancelling(false);
    }
  };

  const pose =
    o.status === "DELIVERED"
      ? "success"
      : o.status === "CANCELLED"
        ? "error"
        : o.status === "OUT_FOR_DELIVERY"
          ? "found"
          : o.status === "PREPARING"
            ? "thinking"
            : "waiting";
  return (
    <div className="mx-auto max-w-3xl px-4 pt-5">
      <BackLink to="/orders">Your orders</BackLink>
      <section className="card mt-4 overflow-hidden">
        <div
          className="relative bg-[#1d0f33] p-6 text-white"
          style={{
            background:
              "radial-gradient(60% 90% at 90% 20%, rgba(176,124,255,.6), transparent 70%), radial-gradient(50% 80% at 0% 100%, rgba(14,159,110,.5), transparent 70%), #1d0f33",
          }}
        >
          <div className="flex items-center gap-4">
            <div className="w-24 shrink-0 sm:w-28">
              <GenieAvatar character={genie} pose={pose} />
            </div>
            <div>
              <p className="text-sm font-bold uppercase tracking-widest text-white/70">Order {o.id}</p>
              <h1 className="mt-1 text-2xl font-extrabold sm:text-3xl">{STATUS_LABEL[o.status]}</h1>
              {live ? (
                <p className="mt-1 text-white/85">
                  Arriving in about <b className="text-[#FFD27A]">{o.etaMinutesRemaining} min</b> from{" "}
                  {o.restaurant.name}
                </p>
              ) : (
                <p className="mt-1 text-white/85">{o.restaurant.name}</p>
              )}
            </div>
          </div>
        </div>
        <div className="p-6">
          <OrderProgress order={o} />
          {o.route?.to && o.status !== "CANCELLED" ? (
            <div className="mt-5">
              <Suspense fallback={<div className="skeleton h-64 sm:h-80" />}>
                <DeliveryMap order={o} />
              </Suspense>
            </div>
          ) : null}
          {error ? (
            <div className="mt-4">
              <Notice tone="bad">{error}</Notice>
            </div>
          ) : null}
          <div className="mt-6 grid gap-6 sm:grid-cols-2">
            <div>
              <h2 className="font-extrabold">Items</h2>
              <ul className="mt-2 space-y-2">
                {o.lines.map((l) => (
                  <li key={l.dishId} className="flex items-center gap-2 text-sm">
                    <VegMark type={l.vegType} size={14} />
                    <span className="flex-1">
                      {l.name} × {l.quantity}
                    </span>
                    <span className="tabular-nums">{rupees(l.lineTotal)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-sm text-muted">Delivering to {o.deliverTo}</p>
            </div>
            <div>
              <BillRow label="Item total" value={rupees(o.price.subtotal)} />
              {o.price.discount ? (
                <BillRow label={`Offer ${o.price.offer?.code}`} value={`−${rupees(o.price.discount)}`} tone="ok" />
              ) : null}
              <BillRow label="Delivery fee" value={o.price.deliveryFee ? rupees(o.price.deliveryFee) : "FREE"} />
              <BillRow label="Platform fee" value={rupees(o.price.platformFee)} />
              <div className="my-2 border-t border-dashed border-line" />
              <BillRow label="Paid on delivery" value={rupees(o.price.total)} strong />
            </div>
          </div>
          {o.cancellable ? (
            <button
              type="button"
              onClick={() => void cancel()}
              disabled={cancelling}
              className="btn-ghost mt-6 !text-bad"
            >
              {cancelling ? <Spinner /> : null} Cancel order
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}

export function OrdersPage() {
  const me = useMe();
  const orders = useOrders(Boolean(me.data));
  if (me.isLoading) return null;
  if (!me.data) return <Navigate to="/login?next=/orders" replace />;
  return (
    <div className="mx-auto max-w-3xl px-4 pt-6">
      <h1 className="text-2xl font-extrabold">Your orders</h1>
      {orders.isLoading ? <div className="skeleton mt-4 h-28" /> : null}
      {orders.data && !orders.data.length ? (
        <EmptyState
          emoji="📦"
          title="No orders yet"
          action={
            <Link to="/" className="btn-primary">
              Order something
            </Link>
          }
        />
      ) : null}
      <ul className="mt-4 space-y-3">
        {orders.data?.map((o) => (
          <li key={o.id}>
            <Link to={`/orders/${o.id}`} className="card flex items-center gap-4 p-4 transition hover:-translate-y-0.5">
              <div className="min-w-0 flex-1">
                <p className="font-extrabold">{o.restaurant.name}</p>
                <p className="truncate text-sm text-muted">
                  {o.lines.map((l) => `${l.name} × ${l.quantity}`).join(", ")}
                </p>
                <p className="mt-1 text-xs text-muted">
                  {new Date(o.placedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                </p>
              </div>
              <div className="text-right">
                <p className="font-bold">{rupees(o.price.total)}</p>
                <p
                  className={`text-xs font-bold ${o.status === "DELIVERED" ? "text-ok" : o.status === "CANCELLED" ? "text-bad" : "text-brand"}`}
                >
                  {STATUS_LABEL[o.status]}
                </p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

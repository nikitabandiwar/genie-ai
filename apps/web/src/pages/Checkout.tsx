import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import type { OrderPreview } from "@twiggy/contracts";
import { ApiRequestError } from "../api/client";
import { useCart, useCartMutations, useMe, usePlaceOrder, usePreview } from "../api/hooks";
import { EmptyState, Notice, QtyStepper, Spinner, VegMark } from "../components/ui";
import { newIdempotencyKey, rupees } from "../lib/format";

export function BillRow({
  label,
  value,
  strong,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "ok";
}) {
  return (
    <div
      className={`flex justify-between py-1 text-sm ${strong ? "text-base font-extrabold" : ""} ${tone === "ok" ? "text-ok font-bold" : ""}`}
    >
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

export function CheckoutPage() {
  const me = useMe();
  const cart = useCart(Boolean(me.data));
  const { update, clear } = useCartMutations();
  const preview = usePreview();
  const place = usePlaceOrder();
  const nav = useNavigate();
  const [confirming, setConfirming] = useState<OrderPreview | null>(null);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useRef(newIdempotencyKey());

  // Any cart change invalidates an open preview.
  useEffect(() => {
    setConfirming(null);
    setAck(false);
  }, [cart.data?.version]);

  if (me.isLoading) return null;
  if (!me.data) return <Navigate to="/login?next=/checkout" replace />;
  if (cart.isLoading)
    return (
      <div className="mx-auto max-w-3xl px-4 pt-6">
        <div className="skeleton h-64" />
      </div>
    );
  const c = cart.data;
  if (!c || !c.itemCount) {
    return (
      <EmptyState
        emoji="🛍️"
        title="Your cart is empty"
        action={
          <Link to="/" className="btn-primary">
            Browse restaurants
          </Link>
        }
      >
        Good food is always cooking. Add something, or ask Genie.
      </EmptyState>
    );
  }

  const startPreview = (withAck = false) => {
    setError(null);
    preview.mutate(withAck, {
      onSuccess: (d) => setConfirming(d.preview),
      onError: (e) => setError(e.message),
    });
  };

  const confirm = () => {
    if (!confirming) return;
    if (confirming.requiresHighValueAck && !confirming.highValueAcknowledged) {
      if (!ack) return setError(`Please confirm the amount of ${rupees(confirming.cart.price.total)}.`);
      return startPreview(true);
    }
    place.mutate(
      { confirmation_id: confirming.confirmationId, idempotency_key: idem.current },
      {
        onSuccess: (d) => nav(`/orders/${d.order.id}`),
        onError: (e) => {
          setConfirming(null);
          setError(e instanceof ApiRequestError && e.code.startsWith("CONFIRMATION") ? `${e.message}` : e.message);
        },
      },
    );
  };

  const addr = me.data.address;
  return (
    <div className="mx-auto grid max-w-5xl gap-6 px-4 pt-6 md:grid-cols-[1.4fr_1fr]">
      <div className="space-y-4">
        <section className="card p-5">
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-extrabold">{c.restaurant?.name}</h1>
            <button
              type="button"
              className="text-sm font-bold text-muted hover:text-bad"
              onClick={() => clear.mutate()}
            >
              Clear cart
            </button>
          </div>
          <ul className="mt-3 divide-y divide-line/70">
            {c.lines.map((l) => (
              <li key={l.dishId} className="flex items-center gap-3 py-3">
                <VegMark type={l.vegType} />
                <span className="min-w-0 flex-1 truncate font-semibold">{l.name}</span>
                <QtyStepper
                  qty={l.quantity}
                  compact
                  disabled={update.isPending}
                  onChange={(n) => update.mutate({ dish_id: l.dishId, quantity: n })}
                />
                <span className="w-20 text-right font-bold tabular-nums">{rupees(l.lineTotal)}</span>
              </li>
            ))}
          </ul>
          <Link to={`/restaurant/${c.restaurant?.id}`} className="mt-2 inline-block text-sm font-bold text-brand">
            + Add more items
          </Link>
        </section>

        <section className="card p-5">
          <h2 className="font-extrabold">Delivery</h2>
          {addr ? (
            <p className="mt-1 text-sm">
              <b>{addr.label}</b> · {addr.line1}, {addr.city}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">
              No address saved yet. Deliveries go to the {me.data.city} city centre until you add one.
            </p>
          )}
          <Link to="/account" className="mt-2 inline-block text-sm font-bold text-brand">
            {addr ? "Change address" : "Add address"}
          </Link>
          <p className="mt-3 text-sm">
            🕒 Arrives in about <b>{c.etaMinutes} minutes</b>
          </p>
        </section>
      </div>

      <aside className="md:sticky md:top-24 md:self-start">
        <section className="card p-5">
          <h2 className="font-extrabold">Bill details</h2>
          <div className="mt-3">
            <BillRow label="Item total" value={rupees(c.price.subtotal)} />
            {c.price.discount ? (
              <BillRow label={`Offer ${c.price.offer?.code}`} value={`−${rupees(c.price.discount)}`} tone="ok" />
            ) : null}
            <BillRow label="Delivery fee" value={c.price.deliveryFee ? rupees(c.price.deliveryFee) : "FREE"} />
            <BillRow label="Platform fee" value={rupees(c.price.platformFee)} />
            <div className="my-2 border-t border-dashed border-line" />
            <BillRow label="To pay" value={rupees(c.price.total)} strong />
          </div>
          {c.price.discount ? (
            <p className="mt-2 rounded-xl bg-ok/10 px-3 py-2 text-sm font-bold text-ok">
              🎉 You're saving {rupees(c.price.discount)} on this order
            </p>
          ) : null}

          <div className="mt-4 space-y-3">
            {error ? <Notice tone="bad">{error}</Notice> : null}
            {c.restaurant && !c.restaurant.isOpen ? (
              <Notice tone="bad">This restaurant has closed. You can't place this order.</Notice>
            ) : null}

            {confirming ? (
              <div className="animate-slide-up rounded-2xl border-2 border-brand/40 bg-brand/5 p-4">
                <p className="font-extrabold">Confirm your order</p>
                <p className="mt-1 text-sm text-muted">
                  {rupees(confirming.cart.price.total)} · arrives in ~{confirming.cart.etaMinutes} min ·{" "}
                  {confirming.deliverTo}
                </p>
                {confirming.warnings.map((w) => (
                  <p key={w} className="mt-2 text-sm font-semibold text-[#9a5b00]">
                    ⚠️ {w}
                  </p>
                ))}
                {confirming.requiresHighValueAck && !confirming.highValueAcknowledged ? (
                  <label className="mt-3 flex items-start gap-2 text-sm font-semibold">
                    <input
                      type="checkbox"
                      checked={ack}
                      onChange={(e) => setAck(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[var(--color-brand)]"
                    />
                    Yes, I want to place an order of {rupees(confirming.cart.price.total)}
                  </label>
                ) : null}
                <div className="mt-3 flex gap-2">
                  <button type="button" className="btn-ghost flex-1" onClick={() => setConfirming(null)}>
                    Back
                  </button>
                  <button
                    type="button"
                    className="btn-primary flex-1"
                    onClick={confirm}
                    disabled={place.isPending || preview.isPending}
                  >
                    {place.isPending || preview.isPending ? <Spinner /> : null} Place order
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="btn-primary w-full !py-3.5 text-base"
                onClick={() => startPreview(false)}
                disabled={preview.isPending || !c.restaurant?.isOpen}
              >
                {preview.isPending ? <Spinner /> : null} Review order · {rupees(c.price.total)}
              </button>
            )}
            <p className="text-center text-xs text-muted">
              Pay on delivery. Your order is checked against your diet and allergies again before it's placed.
            </p>
          </div>
        </section>
      </aside>
    </div>
  );
}

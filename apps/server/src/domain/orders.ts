import type { OrderEvent, OrderStatus } from "@twiggy/contracts";

/**
 * The order lifecycle is derived from timestamps instead of a background job mutating rows.
 * Status = the last milestone whose due time has passed. This survives restarts and
 * scale-to-zero hosting, and needs no queue: "catch-up on read".
 */
export const LIFECYCLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

export const CANCELLABLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED"];

export interface Schedule {
  placedAt: Date;
  prepMinutes: number;
  travelMinutes: number;
}

/**
 * Milestone offsets in real minutes. `speed` compresses time for demos (SIM_SPEED=30 turns a
 * 40-minute delivery into 80 seconds) while the ETA shown to the user stays the real one.
 */
export function milestones(s: Schedule, speed: number): { status: OrderStatus; at: Date }[] {
  const t0 = s.placedAt.getTime();
  const min = 60_000 / Math.max(1, speed);
  const accepted = 1;
  const preparing = 2;
  const out = Math.max(preparing + 1, s.prepMinutes);
  const delivered = out + s.travelMinutes;
  return [
    { status: "PLACED", at: new Date(t0) },
    { status: "ACCEPTED", at: new Date(t0 + accepted * min) },
    { status: "PREPARING", at: new Date(t0 + preparing * min) },
    { status: "OUT_FOR_DELIVERY", at: new Date(t0 + out * min) },
    { status: "DELIVERED", at: new Date(t0 + delivered * min) },
  ];
}

export interface DerivedStatus {
  status: OrderStatus;
  timeline: OrderEvent[];
  deliveredAt: Date;
  next: Date | null;
}

export function deriveStatus(s: Schedule, speed: number, now: Date, cancelledAt: Date | null): DerivedStatus {
  const ms = milestones(s, speed);
  const deliveredAt = ms[ms.length - 1]!.at;
  const cutoff = cancelledAt && cancelledAt < now ? cancelledAt : now;
  const reached = ms.filter((m) => m.at <= cutoff);
  const timeline: OrderEvent[] = reached.map((m) => ({ status: m.status, at: m.at.toISOString() }));
  if (cancelledAt && cancelledAt <= now) {
    timeline.push({ status: "CANCELLED", at: cancelledAt.toISOString() });
    return { status: "CANCELLED", timeline, deliveredAt, next: null };
  }
  const status = reached[reached.length - 1]?.status ?? "PLACED";
  const next = ms.find((m) => m.at > now)?.at ?? null;
  return { status, timeline, deliveredAt, next };
}

export function isCancellable(status: OrderStatus): boolean {
  return CANCELLABLE.includes(status);
}

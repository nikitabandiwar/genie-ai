import type { Offer, PriceBreakdown } from "@twiggy/contracts";

/**
 * Pricing is deliberately simple and transparent: menu prices include taxes, one offer at most
 * (the best one is applied automatically, so there is no coupon box to get wrong), a delivery
 * fee waived above a threshold, and a small flat platform fee. Budgets apply to the final total.
 */
export const DELIVERY_FEE = 29;
export const FREE_DELIVERY_ABOVE = 249;
export const PLATFORM_FEE = 5;
/** Totals above this need a second, separate confirmation (brief: the ₹2,000 rule). */
export const HIGH_VALUE_THRESHOLD = 2000;

export const WELCOME_OFFER: Offer = {
  code: "WELCOME40",
  title: "40% off your first order",
  description: "Up to ₹100 off on your first Twiggy order",
  percent: 40,
  maxDiscount: 100,
  minSubtotal: 149,
};

/**
 * Restaurant deals are derived deterministically from the id so the catalogue looks alive without
 * inventing data in the dataset. Roughly a third of restaurants get one.
 */
export function restaurantOffer(restaurantId: string): Offer | null {
  const n = Number(restaurantId.replace(/\D/g, ""));
  if (!Number.isFinite(n)) return null;
  switch (n % 6) {
    case 0:
      return {
        code: "FLAT20",
        title: "20% off",
        description: "20% off up to ₹80 on orders above ₹299",
        percent: 20,
        maxDiscount: 80,
        minSubtotal: 299,
      };
    case 3:
      return {
        code: "TREAT15",
        title: "15% off",
        description: "15% off up to ₹60 on orders above ₹199",
        percent: 15,
        maxDiscount: 60,
        minSubtotal: 199,
      };
    default:
      return null;
  }
}

export function discountFor(offer: Offer, subtotal: number): number {
  if (subtotal < offer.minSubtotal) return 0;
  return Math.min(offer.maxDiscount, Math.floor((subtotal * offer.percent) / 100));
}

export function priceCart(subtotal: number, offers: readonly (Offer | null)[]): PriceBreakdown {
  if (subtotal <= 0) {
    return { subtotal: 0, discount: 0, offer: null, deliveryFee: 0, platformFee: 0, total: 0 };
  }
  let best: Offer | null = null;
  let discount = 0;
  for (const o of offers) {
    if (!o) continue;
    const d = discountFor(o, subtotal);
    if (d > discount) {
      discount = d;
      best = o;
    }
  }
  const deliveryFee = subtotal >= FREE_DELIVERY_ABOVE ? 0 : DELIVERY_FEE;
  const total = subtotal - discount + deliveryFee + PLATFORM_FEE;
  return { subtotal, discount, offer: best, deliveryFee, platformFee: PLATFORM_FEE, total };
}

/** Average cost for two, shown on restaurant cards like real delivery apps do. */
export function costForTwo(prices: readonly number[]): number {
  if (!prices.length) return 0;
  const sorted = [...prices].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return Math.round((median * 2) / 50) * 50;
}

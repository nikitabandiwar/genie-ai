/** Rider position for the tracking map, derived from the order's schedule (no GPS is simulated
 * on the server: the rider leaves the restaurant at pickupAt and reaches you at arriveAt). */

export interface LatLng {
  lat: number;
  lng: number;
}

/** A gentle curve between the two points so the route doesn't look like a ruler line. */
export function curvePoint(a: LatLng, b: LatLng, t: number): LatLng {
  const mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
  // Control point pushed sideways, 20% of the distance, perpendicular to the straight line.
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const c = { lat: mid.lat + dx * 0.2, lng: mid.lng - dy * 0.2 };
  const u = 1 - t;
  return {
    lat: u * u * a.lat + 2 * u * t * c.lat + t * t * b.lat,
    lng: u * u * a.lng + 2 * u * t * c.lng + t * t * b.lng,
  };
}

/** 0 before pickup, 1 on arrival, linear in between. */
export function riderProgress(pickupAt: string, arriveAt: string, now: number): number {
  const s = Date.parse(pickupAt);
  const e = Date.parse(arriveAt);
  if (!(e > s)) return now >= e ? 1 : 0;
  return Math.min(1, Math.max(0, (now - s) / (e - s)));
}

export function routePath(a: LatLng, b: LatLng, steps = 32): LatLng[] {
  return Array.from({ length: steps + 1 }, (_, i) => curvePoint(a, b, i / steps));
}

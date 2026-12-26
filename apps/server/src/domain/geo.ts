import type { City } from "@twiggy/contracts";

/** City centres, used when the user has no saved coordinates. The reply says so. */
export const CITY_CENTRES: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export interface Point {
  lat: number;
  lng: number;
}

export function haversineKm(a: Point, b: Point): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Road distance is longer than straight-line; 1.35 is a common urban detour factor. */
export const ROAD_FACTOR = 1.35;
/** Average two-wheeler speed in Indian city traffic. */
export const CITY_SPEED_KMH = 18;
/** Pickup and hand-over time at both ends. */
export const HANDOVER_MIN = 5;

export function travelMinutes(from: Point, to: Point): number {
  const km = haversineKm(from, to) * ROAD_FACTOR;
  return Math.ceil((km / CITY_SPEED_KMH) * 60 + HANDOVER_MIN);
}

/** ETA = slowest dish's prep time (the kitchen cooks in parallel) + travel. */
export function etaMinutes(prepMinutes: readonly number[], from: Point, to: Point): number {
  const prep = prepMinutes.length ? Math.max(...prepMinutes) : 0;
  return prep + travelMinutes(from, to);
}

/** Free-text city from the eval contract ("bangalore", "Bombay") → canonical city. */
const CITY_ALIASES: Record<string, City> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  hyderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
};

export function normaliseCity(input: string): City | null {
  return CITY_ALIASES[input.trim().toLowerCase()] ?? null;
}

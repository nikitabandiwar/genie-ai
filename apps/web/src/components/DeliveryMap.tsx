import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Order } from "@twiggy/contracts";
import { curvePoint, riderProgress, routePath, type LatLng } from "../lib/route";

const pin = (emoji: string, cls: string) =>
  L.divIcon({
    className: "",
    html: `<div class="map-pin ${cls}"><span>${emoji}</span></div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20],
  });

/**
 * Live delivery map on free OpenStreetMap tiles: the restaurant, your address, the route, and a
 * rider who leaves when the order goes out for delivery and reaches you at the ETA.
 */
export default function DeliveryMap({ order }: { order: Order }) {
  const el = useRef<HTMLDivElement>(null);
  const route = order.route;
  const from = route?.from;
  const to = route?.to;

  useEffect(() => {
    if (!el.current || !route || !from || !to) return;
    const map = L.map(el.current, { zoomControl: true, scrollWheelZoom: false, attributionControl: true });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    const path = routePath(from, to);
    const ll = (p: LatLng) => [p.lat, p.lng] as [number, number];
    L.polyline(path.map(ll), { color: "#6c3bff", weight: 4, opacity: 0.35, dashArray: "6 8" }).addTo(map);
    const done = L.polyline([], { color: "#6c3bff", weight: 5 }).addTo(map);
    L.marker(ll(from), { icon: pin("🏪", "map-pin-shop"), title: order.restaurant.name }).addTo(map);
    L.marker(ll(to), { icon: pin("🏠", "map-pin-home"), title: "You" }).addTo(map);
    const rider = L.marker(ll(from), {
      icon: pin("🛵", "map-pin-rider"),
      title: "Your rider",
      zIndexOffset: 1000,
    }).addTo(map);
    map.fitBounds(L.latLngBounds([ll(from), ll(to)]).pad(0.15), { maxZoom: 15 });

    const tick = () => {
      const delivered = order.status === "DELIVERED";
      const t = delivered
        ? 1
        : order.status === "CANCELLED"
          ? 0
          : riderProgress(route.pickupAt, route.arriveAt, Date.now());
      rider.setLatLng(ll(curvePoint(from, to, t)));
      const n = Math.round(t * (path.length - 1));
      done.setLatLngs(path.slice(0, n + 1).map(ll));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => {
      window.clearInterval(id);
      map.remove();
    };
  }, [route, from, to, order.status, order.restaurant.name]);

  if (!route || !to) return null;
  return (
    <div
      ref={el}
      className="relative z-0 h-64 w-full overflow-hidden rounded-2xl border border-line sm:h-80"
      role="img"
      aria-label={`Map: ${order.restaurant.name} to your address, with your rider's position`}
    />
  );
}

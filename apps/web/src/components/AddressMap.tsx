import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { CITY_CENTRES, type City } from "@twiggy/contracts";
import type { LatLng } from "../lib/route";

const homeIcon = L.divIcon({
  className: "",
  html: `<div class="map-pin map-pin-home"><span>🏠</span></div>`,
  iconSize: [40, 40],
  iconAnchor: [20, 20],
});

/**
 * Pick the delivery point on a map (free OpenStreetMap tiles): tap the map or drag the pin, or use
 * the browser's location. The pin is saved with the address so ETAs and routes are personal.
 */
export default function AddressMap({
  city,
  value,
  onChange,
}: {
  city: City;
  value: LatLng | null;
  onChange(p: LatLng): void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const cb = useRef(onChange);
  cb.current = onChange;
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const start = value ?? CITY_CENTRES[city];
    const m = L.map(el.current, { scrollWheelZoom: false }).setView([start.lat, start.lng], 14);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(m);
    const mk = L.marker([start.lat, start.lng], { icon: homeIcon, draggable: true, title: "Delivery point" }).addTo(m);
    mk.on("dragend", () => {
      const p = mk.getLatLng();
      cb.current({ lat: p.lat, lng: p.lng });
    });
    m.on("click", (e: L.LeafletMouseEvent) => {
      mk.setLatLng(e.latlng);
      cb.current({ lat: e.latlng.lat, lng: e.latlng.lng });
    });
    map.current = m;
    marker.current = mk;
    return () => {
      m.remove();
      map.current = null;
    };
    // The map is created once; later changes move it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the pin in step with the form (e.g. the city changed).
  useEffect(() => {
    const p = value ?? CITY_CENTRES[city];
    marker.current?.setLatLng([p.lat, p.lng]);
    map.current?.panTo([p.lat, p.lng]);
  }, [value, city]);

  const locate = () => {
    if (!navigator.geolocation) return setGeoError("This browser can't share your location.");
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        map.current?.setView([p.lat, p.lng], 16);
        cb.current(p);
      },
      () => {
        setLocating(false);
        setGeoError("Couldn't get your location. Tap the map instead.");
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted">Tap the map or drag 🏠 to your door.</p>
        <button type="button" onClick={locate} className="btn-ghost !px-3 !py-1.5 text-sm" disabled={locating}>
          {locating ? "Locating…" : "📍 Use my location"}
        </button>
      </div>
      <div
        ref={el}
        className="relative z-0 mt-2 h-64 w-full overflow-hidden rounded-2xl border border-line"
        aria-label="Map to choose your delivery point"
      />
      {geoError ? <p className="mt-1 text-xs text-bad">{geoError}</p> : null}
    </div>
  );
}

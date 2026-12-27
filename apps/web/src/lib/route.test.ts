import { describe, expect, it } from "vitest";
import { curvePoint, riderProgress, routePath } from "./route";

const a = { lat: 12.97, lng: 77.6 };
const b = { lat: 12.99, lng: 77.64 };

describe("tracking map route", () => {
  it("starts at the restaurant and ends at the customer", () => {
    expect(curvePoint(a, b, 0)).toEqual(a);
    const end = curvePoint(a, b, 1);
    expect(end.lat).toBeCloseTo(b.lat, 10);
    expect(end.lng).toBeCloseTo(b.lng, 10);
  });

  it("moves the rider only between pickup and arrival", () => {
    const s = "2026-12-27T10:00:00.000Z";
    const e = "2026-12-27T10:10:00.000Z";
    expect(riderProgress(s, e, Date.parse("2026-12-27T09:59:00Z"))).toBe(0);
    expect(riderProgress(s, e, Date.parse("2026-12-27T10:05:00Z"))).toBeCloseTo(0.5);
    expect(riderProgress(s, e, Date.parse("2026-12-27T10:30:00Z"))).toBe(1);
  });

  it("draws a path with the requested number of points", () => {
    expect(routePath(a, b, 10)).toHaveLength(11);
  });
});

import { describe, expect, it } from "vitest";
import { HEALTHY_MIN, healthLabel, healthScore } from "@twiggy/contracts";
import { customerContext } from "../src/agent/prompt.js";

describe("health score and Healthy mode", () => {
  it("scores dishes by kind, ignoring the size suffix", () => {
    expect(healthScore("Quinoa Salad (Regular)")).toBeGreaterThanOrEqual(90);
    expect(healthScore("Gulab Jamun (Large)")).toBeLessThan(HEALTHY_MIN);
    expect(healthLabel(healthScore("Idli Sambar"))).toBe("Healthy");
    expect(healthLabel(healthScore("Vada Pav"))).toBe("Treat");
    expect(healthScore("Something New")).toBe(50);
  });

  it("briefs Genie only when Healthy mode is on", () => {
    const base = {
      name: "A",
      city: "Pune",
      diet: "veg",
      allergens: [],
      budget: null,
      deliverTo: "Home",
      now: new Date(),
    };
    expect(customerContext(base)).not.toContain("Healthy mode");
    const on = customerContext({ ...base, healthy: true });
    expect(on).toContain("Healthy mode is ON");
    expect(on).toContain("gulab jamun");
  });
});

import { describe, expect, it } from "vitest";
import type { ChatEvent, RestaurantSummary } from "@twiggy/contracts";
import { defaultCaption, moodFor, reactionFor, type Mood } from "./director";

const idle: Mood = { pose: "idle", caption: defaultCaption("idle") };
const at = (pose: Mood["pose"]): Mood => ({ pose, caption: defaultCaption(pose) });

/** Play a conversation's events through the director, as the panel does. */
function play(events: ChatEvent[], start: Mood = idle): Mood[] {
  const out: Mood[] = [];
  let cur = start;
  for (const e of events) {
    const m = moodFor(e, cur);
    if (m) {
      cur = m;
      out.push(m);
    }
  }
  return out;
}

describe("Genie stage direction", () => {
  it("searches, celebrates a find, presents the cart and waits for a yes", () => {
    const moods = play([
      { type: "pose", pose: "thinking" },
      { type: "tool_started", id: "1", name: "search_restaurants", summary: "" },
      { type: "tool_finished", id: "1", name: "search_restaurants", ok: true, summary: "" },
      { type: "suggestions", restaurants: [{} as RestaurantSummary, {} as RestaurantSummary] },
      { type: "tool_started", id: "2", name: "add_to_cart", summary: "" },
      { type: "tool_finished", id: "2", name: "add_to_cart", ok: true, summary: "" },
      { type: "tool_started", id: "3", name: "preview_order", summary: "" },
      { type: "preview", preview: {} as never },
      { type: "done" },
    ]);
    expect(moods.map((m) => m.pose)).toEqual([
      "thinking",
      "searching",
      "found",
      "thinking",
      "cart",
      "thinking",
      "waiting",
    ]);
    expect(moods[2]).toMatchObject({ caption: "Found 2 matches for you!", celebrate: "small" });
    expect(moods.at(-1)!.caption).toMatch(/Shall we/);
  });

  it("throws the big celebration only when an order is placed", () => {
    const [m] = play([{ type: "order", order: {} as never }], at("waiting"));
    expect(m).toMatchObject({ pose: "success", celebrate: "big" });
  });

  it("looks concerned when a rule blocks a tool or nothing fits", () => {
    expect(moodFor({ type: "tool_finished", id: "1", name: "add_to_cart", ok: false, summary: "" }, idle)?.pose).toBe(
      "error",
    );
    expect(moodFor({ type: "suggestions", restaurants: [] }, idle)).toMatchObject({ pose: "error" });
  });

  it("doesn't let the server's generic 'thinking' interrupt a specific moment", () => {
    expect(moodFor({ type: "pose", pose: "thinking" }, at("found"))).toBeNull();
    expect(moodFor({ type: "pose", pose: "thinking" }, at("listening"))?.pose).toBe("thinking");
  });

  it("settles working poses when the reply ends but holds the ask for confirmation", () => {
    expect(moodFor({ type: "done" }, at("searching"))?.pose).toBe("idle");
    expect(moodFor({ type: "done" }, at("waiting"))).toBeNull();
  });
});

describe("reactions to the request", () => {
  it("reacts in English, Hinglish and Hindi", () => {
    expect(reactionFor("something spicy under 300")).toBe("🌶️");
    expect(reactionFor("kuch teekha chahiye")).toBe("🌶️");
    expect(reactionFor("मुझे बिरयानी चाहिए")).toBe("🍛");
    expect(reactionFor("a healthy lunch")).toBe("🥗");
    expect(reactionFor("thanks!")).toBe("💜");
  });
  it("stays quiet when nothing matches", () => {
    expect(reactionFor("D0001 x2")).toBeNull();
  });
});

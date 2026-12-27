import type { ChatEvent, GeniePose } from "@twiggy/contracts";
import { POSE_CAPTION } from "./sprites";

/**
 * Genie's stage direction. Given what just happened in the conversation, decide which pose the
 * character takes, what the caption under it says, and whether it celebrates. Pure functions, so
 * the character's behaviour is tested like any other logic.
 */
export interface Mood {
  pose: GeniePose;
  caption: string;
  /** Confetti: a small burst when food is found, a big one when an order is placed. */
  celebrate?: "small" | "big";
}

const LOOKUPS = new Set(["search_restaurants", "get_menu", "get_usual", "list_orders", "track_order"]);
const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "remove_from_cart", "clear_cart"]);

const LOOKUP_CAPTION: Record<string, string> = {
  search_restaurants: "Searching Twiggy…",
  get_menu: "Reading the menu…",
  get_usual: "Remembering your usual…",
  list_orders: "Checking your past orders…",
  track_order: "Checking on your order…",
};

/** Poses that only make sense while Genie is working; they settle to idle when a reply ends. */
const TRANSIENT: GeniePose[] = ["listening", "thinking", "searching"];

/** Poses that hold for a moment after a reply and then relax to idle. `waiting` holds until answered. */
export const LINGERING: GeniePose[] = ["found", "cart", "success", "error"];

export function moodFor(e: ChatEvent, current: Mood): Mood | null {
  switch (e.type) {
    case "pose":
      // The server marks the start of model work; don't let it override a more specific moment.
      if (e.pose === "thinking" && current.pose !== "idle" && current.pose !== "listening") return null;
      return { pose: e.pose, caption: defaultCaption(e.pose) };
    case "tool_started":
      if (LOOKUPS.has(e.name)) return { pose: "searching", caption: LOOKUP_CAPTION[e.name] ?? "Searching…" };
      if (CART_TOOLS.has(e.name)) return { pose: "thinking", caption: "Updating your cart…" };
      if (e.name === "preview_order") return { pose: "thinking", caption: "Adding it all up…" };
      return { pose: "thinking", caption: "Thinking…" };
    case "tool_finished":
      if (!e.ok) return { pose: "error", caption: "That breaks a rule. Finding another way…" };
      if (CART_TOOLS.has(e.name)) return { pose: "cart", caption: "Cart updated!" };
      return null;
    case "suggestions":
      return e.restaurants.length
        ? {
            pose: "found",
            caption: `Found ${e.restaurants.length} ${e.restaurants.length === 1 ? "match" : "matches"} for you!`,
            celebrate: "small",
          }
        : { pose: "error", caption: "Nothing fits yet. Let's adjust." };
    case "preview":
      return { pose: "waiting", caption: "Shall we? Waiting for your yes" };
    case "order":
      return { pose: "success", caption: "Order placed! It's on its way", celebrate: "big" };
    case "error":
      return { pose: "error", caption: "Something went wrong" };
    case "done":
      return TRANSIENT.includes(current.pose) ? { pose: "idle", caption: defaultCaption("idle") } : null;
    default:
      return null;
  }
}

export function defaultCaption(pose: GeniePose): string {
  return POSE_CAPTION[pose];
}

/** A quick reaction to what the customer asked for, in English or Hinglish. First match wins. */
const REACTIONS: [RegExp, string][] = [
  [/\b(thank|thanks|shukriya|dhanyavaad|dhanyavad)\b|धन्यवाद|शुक्रिया/i, "💜"],
  [/\b(spicy|teekha|tikha|mirchi|hot)\b|तीखा|मिर्च/i, "🌶️"],
  [/\b(healthy|salad|light|diet|protein|low[- ]?cal)\b|हेल्दी/i, "🥗"],
  [/\b(sweet|dessert|meetha|mithai|cake|ice ?cream|gulab)\b|मीठा/i, "🍰"],
  [/\bpizza\b|पिज़्ज़ा/i, "🍕"],
  [/\bburger\b|बर्गर/i, "🍔"],
  [/\bbiryani\b|बिरयानी/i, "🍛"],
  [/\b(chai|coffee|tea)\b|चाय|कॉफ़ी/i, "☕"],
  [/\b(dosa|idli|vada|uttapam)\b|डोसा/i, "🥞"],
  [/\b(cheap|budget|sasta|under|below|within)\b|सस्ता/i, "💸"],
  [/\b(fast|quick|jaldi|hurry|asap)\b|जल्दी/i, "⚡"],
  [/\b(party|group|friends|team)\b|पार्टी/i, "🎉"],
  [/\b(hungry|bhook|bhookh|starving)\b|भूख/i, "😋"],
  [/\b(rain|raining|baarish|barish)\b|बारिश/i, "🌧️"],
  [/\b(hi|hello|hey|namaste|namaskar)\b|नमस्ते/i, "🙏"],
];

export function reactionFor(text: string): string | null {
  for (const [re, emoji] of REACTIONS) if (re.test(text)) return emoji;
  return null;
}

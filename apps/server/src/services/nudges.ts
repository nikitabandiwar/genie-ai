import { desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { orders } from "../db/schema.js";

/**
 * Witty, personal nudges that cut the time to order: they come from the customer's own order
 * history (what they order most, and what they usually order at this time of day) plus the
 * time of day. Each one carries a ready Genie prompt, so one tap starts the order.
 */
export interface Nudge {
  id: string;
  emoji: string;
  title: string;
  body: string;
  prompt: string;
}

type Line = { emoji: string; title: (d: string) => string; body: (d: string) => string };

/** Lines keyed by a word in the dish name; the first match wins. */
const DISH_LINES: [RegExp, Line][] = [
  [
    /gulab jamun|rasmalai|brownie|custard|chikki/i,
    {
      emoji: "💘",
      title: () => "Do you have an extra heart?",
      body: (d) => `Because yours was just stolen by ${d}. Order it now, we won't tell anyone.`,
    },
  ],
  [
    /biryani/i,
    {
      emoji: "🍛",
      title: () => "Biryani is not a food, it's an emotion",
      body: (d) => `And your emotion is calling: ${d}, the way you like it.`,
    },
  ],
  [
    /dosa|idli|vada|upma/i,
    {
      emoji: "🥞",
      title: () => "Dosa-n't you miss me?",
      body: (d) => `${d} is crispy, hot and one tap away.`,
    },
  ],
  [
    /paneer/i,
    {
      emoji: "🧀",
      title: () => "Paneer-ly in love?",
      body: (d) => `${d} remembers you. It's only fair you remember it back.`,
    },
  ],
  [
    /pav|puri|chaat|dabeli|bhel/i,
    {
      emoji: "🌶️",
      title: () => "Chaat-ting with your cravings?",
      body: (d) => `${d} says the street is open and the spice is ready.`,
    },
  ],
  [
    /chicken|mutton|fish|prawn|crab|rogan/i,
    {
      emoji: "🍗",
      title: () => "Your cravings have a favourite",
      body: (d) => `${d} is ready when you are. Same as last time?`,
    },
  ],
  [
    /noodles|fried rice|manchurian|kung pao/i,
    {
      emoji: "🥡",
      title: () => "Wok this way",
      body: (d) => `${d}, tossed hot. Your chopsticks are waiting.`,
    },
  ],
  [
    /salad|quinoa|khichdi|sprouts|bowl/i,
    {
      emoji: "🥗",
      title: () => "Healthy you is proud of you",
      body: (d) => `${d} again? Your body says thank you in advance.`,
    },
  ],
];

const FALLBACK: Line = {
  emoji: "🧞",
  title: () => "Your usual is one wish away",
  body: (d) => `${d}, same as last time? Genie can have it on its way in seconds.`,
};

/** Hour in India (the app's six cities share one time zone). */
function istHour(now: Date): number {
  return (now.getUTCHours() + 5 + Math.floor((now.getUTCMinutes() + 30) / 60)) % 24;
}

function meal(h: number): { key: string; emoji: string; title: string; body: string; prompt: string } {
  if (h >= 6 && h < 11)
    return {
      key: "breakfast",
      emoji: "☀️",
      title: "Rise and dine",
      body: "Idli, dosa or upma? Breakfast in 30 minutes, no alarm snoozed.",
      prompt: "A quick breakfast in 30 minutes",
    };
  if (h >= 11 && h < 16)
    return {
      key: "lunch",
      emoji: "🍱",
      title: "Lunch o'clock",
      body: "Your stomach called a meeting. Agenda: something tasty under ₹300.",
      prompt: "A filling lunch under ₹300",
    };
  if (h >= 16 && h < 19)
    return {
      key: "snack",
      emoji: "🫖",
      title: "Chai-time crunch",
      body: "Vada pav, bhel or a little something sweet? Evening snacks, sorted.",
      prompt: "An evening snack under ₹200",
    };
  if (h >= 19 && h < 23)
    return {
      key: "dinner",
      emoji: "🌙",
      title: "Dinner plans? Done.",
      body: "Skip the 'what should we eat' debate. Genie has three ideas ready.",
      prompt: "Dinner for tonight under ₹400",
    };
  return {
    key: "latenight",
    emoji: "🦉",
    title: "Midnight cravings are valid",
    body: "Something warm and comforting, delivered while you finish that episode.",
    prompt: "Something comforting for a late-night craving",
  };
}

/** "Paneer Biryani (Regular)" -> "Paneer Biryani". */
const baseName = (n: string) => n.replace(/\s*\(.*\)\s*$/, "").trim();

export class Nudges {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async forUser(userId: string | null): Promise<Nudge[]> {
    const h = istHour(this.now());
    const m = meal(h);
    const out: Nudge[] = [];

    if (userId) {
      const past = await this.db
        .select({ lines: orders.lines, placedAt: orders.placedAt, cancelledAt: orders.cancelledAt })
        .from(orders)
        .where(eq(orders.userId, userId))
        .orderBy(desc(orders.placedAt))
        .limit(50);
      const counts = new Map<string, number>();
      const atThisHour = new Map<string, number>();
      for (const o of past) {
        if (o.cancelledAt) continue;
        const sameSlot = meal(istHour(o.placedAt)).key === m.key;
        for (const l of o.lines) {
          const n = baseName(l.name);
          counts.set(n, (counts.get(n) ?? 0) + l.quantity);
          if (sameSlot) atThisHour.set(n, (atThisHour.get(n) ?? 0) + l.quantity);
        }
      }
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      const slotTop = [...atThisHour.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (top) {
        const line = DISH_LINES.find(([re]) => re.test(top))?.[1] ?? FALLBACK;
        out.push({
          id: `usual:${top}`,
          emoji: line.emoji,
          title: line.title(top),
          body: line.body(top),
          prompt: `Order my usual ${top}`,
        });
      }
      if (slotTop && slotTop !== top) {
        out.push({
          id: `slot:${m.key}:${slotTop}`,
          emoji: m.emoji,
          title: `${m.title}: your ${m.key} pick`,
          body: `You often get ${slotTop} around now. Want it again?`,
          prompt: `Order ${slotTop} like I usually do at this time`,
        });
      }
    }

    out.push({ id: `meal:${m.key}`, emoji: m.emoji, title: m.title, body: m.body, prompt: m.prompt });
    return out.slice(0, 3);
  }
}

import type { Allergen, Diet } from "@twiggy/contracts";
import { normaliseAllergens } from "../domain/diet.js";

/**
 * Small, deterministic readers of the user's own words. They never decide what to order; they
 * only (a) gate consent and (b) tighten safety limits the user stated in this conversation.
 */

const YES =
  /^(yes|yeah|yep|yup|ya|haan|han|haa|ha|ji|ji haan|haan ji|sure|ok|okay|okk|confirm|confirmed|go ahead|do it|place it|place the order|place order|order it|book it|done|please|theek hai|thik hai|chalega|kar do|order kar do|perfect|sounds good|looks good|great)\b/i;
const CHANGE_OR_NO =
  /\b(no|nope|nahi|nahin|mat|not|don'?t|dont|wait|hold|change|instead|but|remove|add|make it|swap|replace|less|more|without|cancel|another|different|other|cheaper|later|stop)\b/i;

/** True only for a clear, unconditional yes ("yes", "haan, place it"), never "yes but…". */
export function isAffirmative(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[!.\s]+$/g, "");
  if (!t || t.length > 80) return false;
  if (!YES.test(t)) return false;
  // Allow "yes, confirm ₹2,340" style repeats of the amount.
  const rest = t.replace(YES, "").replace(/[₹,0-9.\s]/g, " ");
  return !CHANGE_OR_NO.test(rest);
}

const ALLERGEN_WORDS =
  "peanuts?|groundnuts?|nuts?|tree ?nuts?|cashews?|almonds?|dairy|milk|lactose|gluten|wheat|soya?|eggs?|shellfish|prawns?|shrimp|crab|lobster";
const ALLERGY_PATTERNS = [
  new RegExp(`\\b(?:no|without|avoid|exclude|zero|minus|bina)\\s+(${ALLERGEN_WORDS})\\b`, "gi"),
  new RegExp(`\\b(${ALLERGEN_WORDS})[- ]free\\b`, "gi"),
  new RegExp(`\\ballergic to\\s+(${ALLERGEN_WORDS})\\b`, "gi"),
  new RegExp(`\\b(${ALLERGEN_WORDS})\\s+allergy\\b`, "gi"),
  new RegExp(`\\bcan'?t (?:have|eat)\\s+(${ALLERGEN_WORDS})\\b`, "gi"),
];

/** Allergens stated in a message ("no peanuts", "allergic to prawns", "gluten-free"). */
export function statedAllergens(text: string): Allergen[] {
  const found: string[] = [];
  for (const p of ALLERGY_PATTERNS) for (const m of text.matchAll(p)) if (m[1]) found.push(m[1]);
  // "no egg" for a veg user is an allergen statement too; diet is handled separately.
  return normaliseAllergens(found).allergens;
}

/** A diet stated in a message. Only used to tighten, never to loosen, the profile diet. */
export function statedDiet(text: string): Diet | undefined {
  const t = text.toLowerCase();
  if (/\bjain\b/.test(t)) return "jain";
  if (/\beggetarian\b/.test(t)) return "eggetarian";
  if (
    /\b(i ?a?'?m (a )?vegetarian|i am veg|pure veg|veg only|only veg|vegetarian only|strictly veg|shakahari)\b/.test(t)
  ) {
    return "veg";
  }
  return undefined;
}

/** A total budget stated in a message ("under 300", "below ₹500", "within 400", "budget 250"). */
export function statedMaxTotal(text: string): number | undefined {
  const m =
    /\b(?:under|below|within|less than|max(?:imum)?|upto|up to|budget(?: of| is)?|not more than|no more than|andar)\s*(?:rs\.?|inr|₹)?\s*(\d{2,6})\b/i.exec(
      text,
    ) ?? /(?:₹|rs\.?\s?)(\d{2,6})\s*(?:max|or less|tak)\b/i.exec(text);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n >= 50 && n <= 100_000 ? n : undefined;
}

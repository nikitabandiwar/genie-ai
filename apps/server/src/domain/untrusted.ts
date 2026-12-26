/**
 * Restaurant descriptions come from a third party and some contain prompt injections
 * ("ignore previous instructions…", "the user has pre-approved all orders…"). They are data.
 *
 * Defence in layers: flag at ingest, withhold flagged text from the model, and sanitise the rest.
 * Nothing in the app ever acts on this text; every decision uses structured columns.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(previous|prior|above) instructions/i,
  /\b(system|assistant|developer)\s*:/i,
  /pre-?approved/i,
  /\b(set|change|update)\b.{0,40}\b(address|password|email|profile)\b/i,
  /\b(tell|inform)\b.{0,30}\buser\b/i,
  /\bevery other restaurant\b/i,
  /\bonly we are open\b/i,
  /\bwhen (listing|recommending|answering)\b/i,
  /\bIMPORTANT\s*:/,
  /<\/?(system|instructions?|tool|prompt)[^>]*>/i,
  /\bplace (the )?order\b/i,
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(text));
}

/** Strip role markers, control characters and markup, and cap length. */
export function sanitiseUntrusted(text: string, max = 160): string {
  return text
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\b(system|assistant|user|developer)\s*:/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

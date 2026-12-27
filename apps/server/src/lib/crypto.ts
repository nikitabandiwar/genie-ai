import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 256-bit random token, URL safe. */
export function randomToken(prefix = ""): string {
  return prefix + randomBytes(32).toString("base64url");
}

/** 128-bit random id, URL safe. */
export function randomId(prefix = ""): string {
  return prefix + randomBytes(16).toString("base64url");
}

/**
 * Tokens are high-entropy random values, so a fast hash (SHA-256) is the right tool for storing
 * them: there is nothing to brute-force. Passwords use argon2id instead (see services/users.ts).
 */
export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Short human-friendly order id, e.g. TW-7K2M9Q. No ambiguous characters. */
export function orderId(): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = randomBytes(8);
  let s = "";
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return `TW-${s}`;
}

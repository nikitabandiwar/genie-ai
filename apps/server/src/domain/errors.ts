import type { ErrorCode } from "@twiggy/contracts";

const STATUS: Partial<Record<ErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  CART_RESTAURANT_CONFLICT: 409,
  CONFIRMATION_USED: 409,
  CONFIRMATION_STALE: 409,
  NOT_CANCELLABLE: 409,
  CONFIRMATION_EXPIRED: 410,
  RATE_LIMITED: 429,
  GENIE_UNAVAILABLE: 503,
  INTERNAL: 500,
};

/** A domain failure with a stable code. Messages are safe to show to users and models. */
export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS[code] ?? 422;
  }
}

export const isAppError = (e: unknown): e is AppError => e instanceof AppError;

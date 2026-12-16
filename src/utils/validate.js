/**
 * Small input-validation helpers shared by all routes.
 * All of them return `true` when valid, otherwise `false` (or a value).
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isNonEmptyString(value, maxLength = 500) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

export function isEmail(value) {
  return typeof value === "string" && EMAIL_RE.test(value.trim()) && value.length <= 254;
}

/** Case-insensitive, user-supplied text safe for a RegExp. */
export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Parses a positive integer query/body param with fallbacks. */
export function toPositiveInt(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Parses a finite number (prices etc.), returns null when invalid. */
export function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** True when `value` is a valid ISO-8601 / date-parsable date string. */
export function isDateString(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  const d = new Date(value);
  return !Number.isNaN(d.getTime());
}

/**
 * Booking rule: the event date must be at least tomorrow (CONTRACT §5.2).
 * Accepts "YYYY-MM-DD" or any date string; compares against local midnight.
 */
export function isFutureEventDate(value) {
  if (!isDateString(value)) return false;
  const event = new Date(value);
  const tomorrow = new Date();
  tomorrow.setHours(0, 0, 0, 0);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return event.getTime() >= tomorrow.getTime();
}

/** The allowed booking status workflow (CONTRACT §5.3). */
export const BOOKING_STATUSES = [
  "pending",
  "confirmed",
  "rejected",
  "cancelled",
  "preparation",
  "in_progress",
  "completed",
];

/** Statuses from which no further transition is possible. */
export const TERMINAL_STATUSES = ["rejected", "cancelled", "completed"];

/** Forward-only manager workflow: current status -> allowed next statuses. */
export const FORWARD_TRANSITIONS = Object.freeze({
  confirmed: ["preparation"],
  preparation: ["in_progress"],
  in_progress: ["completed"],
});

export const PAYMENT_STATUSES = ["unpaid", "paid", "failed", "refunded"];

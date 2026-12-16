/**
 * ObjectId helpers and small data transformations.
 */
import { ObjectId } from "mongodb";
import { randomBytes } from "node:crypto";

/** Returns a valid ObjectId or null (never throws). */
export function toObjectId(value) {
  if (value instanceof ObjectId) return value;
  if (typeof value === "string" && ObjectId.isValid(value) && String(new ObjectId(value)) === value) {
    return new ObjectId(value);
  }
  return null;
}

/** Same as toObjectId but throws nothing — just a boolean check. */
export function isValidId(value) {
  return toObjectId(value) !== null;
}

/**
 * Public projection of a BetterAuth user document.
 * Strips internals (never expose account/session material).
 */
export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: String(user._id),
    email: user.email ?? null,
    name: user.name ?? null,
    image: user.image ?? null,
    role: user.role ?? "customer",
    status: user.status ?? "active",
    phone: user.phone ?? null,
    address: user.address ?? null,
    businessName: user.businessName ?? null,
    businessDescription: user.businessDescription ?? null,
    businessImage: user.businessImage ?? null,
    managerRequest: user.managerRequest ?? null,
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt ?? null,
    updatedAt: user.updatedAt ?? null,
  };
}

/** Unique transaction id: CP-<timestamp>-<random> (CONTRACT §6). */
export function generateTxnId() {
  const rand = randomBytes(4).toString("hex").toUpperCase();
  return `CP-${Date.now()}-${rand}`;
}

/**
 * Normalizes an incoming menuItems array: trims fields and guarantees a
 * stable `_id` per item (whole-array replacement on package update).
 */
export function normalizeMenuItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item === "object" && isNonEmptyName(item.name))
    .map((item) => ({
      _id: item._id ? String(item._id) : randomBytes(12).toString("hex"),
      name: String(item.name).trim().slice(0, 200),
      image: typeof item.image === "string" ? item.image.trim() : undefined,
      description: typeof item.description === "string" ? item.description.trim().slice(0, 1000) : "",
      foodCategory:
        typeof item.foodCategory === "string" && item.foodCategory.trim()
          ? item.foodCategory.trim().slice(0, 60)
          : "Main Course",
    }));
}

function isNonEmptyName(name) {
  return typeof name === "string" && name.trim().length > 0;
}

/** Strips Mongo internals from a document before returning it to a client. */
export function publicDoc(doc) {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { id: String(_id), ...rest };
}

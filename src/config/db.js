/**
 * MongoDB connection (native driver only — no mongoose).
 *
 * A single MongoClient is shared by the application code and by BetterAuth's
 * mongodbAdapter (which receives it via getClient()). Exposes `getDb()`,
 * `connectDB()` and a lazy `collections` accessor so route modules never
 * touch connection details.
 */
import { MongoClient } from "mongodb";
import { env } from "./env.js";

/** @type {import("mongodb").MongoClient | null} */
let client = null;
let connected = false;

/**
 * Shared MongoClient instance (used by BetterAuth's mongodbAdapter too).
 * Created lazily — the driver connects on first operation / connectDB().
 */
export function getClient() {
  if (!client) {
    client = new MongoClient(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 8000,
      maxPoolSize: 10,
    });
  }
  return client;
}

export async function connectDB() {
  if (connected) return getDb();

  try {
    await getClient().connect();
    connected = true;
    await ensureIndexes();
    return getDb();
  } catch (err) {
    // Reset so a later retry starts clean.
    const failed = client;
    client = null;
    connected = false;
    failed?.close().catch(() => {});
    const message = err?.message ?? String(err);
    throw new Error(
      `Could not connect to MongoDB at ${redactUri(env.MONGODB_URI)}: ${message}`
    );
  }
}

/** Remove anything that could look like credentials before logging a URI. */
function redactUri(uri) {
  try {
    const u = new URL(uri);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return "<invalid MONGODB_URI>";
  }
}

export function getDb() {
  if (!connected || !client) {
    throw new Error("MongoDB is not connected. Call connectDB() during startup first.");
  }
  return client.db();
}

/**
 * Application + BetterAuth collections. Accessors are lazy so importing this
 * module before connectDB() is safe.
 */
export const collections = {
  get categories() {
    return getDb().collection("categories");
  },
  get packages() {
    return getDb().collection("packages");
  },
  get bookings() {
    return getDb().collection("bookings");
  },
  get transactions() {
    return getDb().collection("transactions");
  },
  get testimonials() {
    return getDb().collection("testimonials");
  },
  // BetterAuth managed collections
  get user() {
    return getDb().collection("user");
  },
  get session() {
    return getDb().collection("session");
  },
  get account() {
    return getDb().collection("account");
  },
  get verification() {
    return getDb().collection("verification");
  },
  get jwks() {
    return getDb().collection("jwks");
  },
};

/** Idempotent index creation for the app collections (CONTRACT §4). */
export async function ensureIndexes() {
  const db = getDb();

  await Promise.all([
    db.collection("categories").createIndex({ slug: 1 }, { unique: true }),

    db.collection("packages").createIndex({ status: 1, featured: -1 }),
    db.collection("packages").createIndex({ managerId: 1 }),
    db.collection("packages").createIndex({ name: "text" }),

    db.collection("bookings").createIndex({ customerId: 1 }),
    db.collection("bookings").createIndex({ managerId: 1 }),
    db.collection("bookings").createIndex({ status: 1 }),
    db.collection("bookings").createIndex({ eventDate: 1 }),

    db.collection("transactions").createIndex({ txnId: 1 }, { unique: true }),
    db.collection("transactions").createIndex({ bookingId: 1 }),
    db.collection("transactions").createIndex({ customerId: 1 }),
    db.collection("transactions").createIndex({ managerId: 1 }),
  ]);
}

export async function closeDB() {
  if (client) {
    await client.close();
    client = null;
    connected = false;
  }
}

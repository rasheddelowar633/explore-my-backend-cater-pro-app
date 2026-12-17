/**
 * Environment loading + validation.
 *
 * Loads `.env` (via dotenv) once, validates the variables that the server
 * cannot run without, and exports a single frozen `env` object used across
 * the app. Fail fast with a human-readable message instead of crashing later
 * with an obscure error.
 */
import "dotenv/config";

/** Variables without which the server refuses to boot. */
const REQUIRED = ["MONGODB_URI", "BETTER_AUTH_SECRET"];

function readEnv(name, fallback = "") {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

function assertRequired() {
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(", ")}. ` +
        "Copy .env.example to .env and fill in the values."
    );
  }
}

assertRequired();

/** Strip trailing slashes so string concatenation is always safe. */
const stripSlash = (s) => s.replace(/\/+$/, "");

export const env = Object.freeze({
  PORT: Number(readEnv("PORT", "5000")),
  NODE_ENV: readEnv("NODE_ENV", "development"),
  MONGODB_URI: process.env.MONGODB_URI,

  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  /** BASE URL of this server (no trailing slash). */
  BETTER_AUTH_URL: stripSlash(readEnv("BETTER_AUTH_URL", "http://localhost:5000")),
  /** Origin of this server — BetterAuth signs JWTs with iss/aud = origin. */
  get AUTH_ORIGIN() {
    return new URL(this.BETTER_AUTH_URL).origin;
  },
  CLIENT_URL: stripSlash(readEnv("CLIENT_URL", "http://localhost:3000")),
  ALLOWED_ORIGINS: readEnv("ALLOWED_ORIGINS", ""),

  GOOGLE_CLIENT_ID: readEnv("GOOGLE_CLIENT_ID"),
  GOOGLE_CLIENT_SECRET: readEnv("GOOGLE_CLIENT_SECRET"),

  GEMINI_API_KEY: readEnv("GEMINI_API_KEY"),
  GEMINI_MODEL: readEnv("GEMINI_MODEL", "gemini-2.5-flash"),

  PAYMENT_MODE: readEnv("PAYMENT_MODE", "auto"), // auto | sslcommerz | demo
  SSLC_STORE_ID: readEnv("SSLC_STORE_ID"),
  SSLC_STORE_PASSWORD: readEnv("SSLC_STORE_PASSWORD"),
  SSLC_SANDBOX: readEnv("SSLC_SANDBOX", "true").toLowerCase() !== "false",

  /** Comma-separated list of extra CORS origins, already trimmed. */
  get EXTRA_TRUSTED_ORIGINS() {
    return extraOrigins;
  },

  isProduction: process.env.NODE_ENV === "production",
});

/** Comma-separated list of extra CORS origins, already trimmed. */
export const extraOrigins = env.ALLOWED_ORIGINS.split(",")
  .map((o) => o.trim())
  .filter(Boolean);

/**
 * Resolves which payment gateway is active for this deployment.
 * @returns {"demo"|"sslcommerz"}
 */
export function resolvePaymentMode() {
  if (env.PAYMENT_MODE === "demo") return "demo";
  if (env.PAYMENT_MODE === "sslcommerz") return "sslcommerz";
  // auto: use SSLCommerz only when credentials are present
  return env.SSLC_STORE_ID && env.SSLC_STORE_PASSWORD ? "sslcommerz" : "demo";
}

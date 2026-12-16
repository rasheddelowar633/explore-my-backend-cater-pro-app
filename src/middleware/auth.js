/**
 * Authentication & authorization middleware (CONTRACT §3, Challenge 2).
 *
 * JWT verification is done in-process against BetterAuth's JWKS endpoint
 * (GET /api/auth/jwks) using `jose`. The JWKS is cached, and re-fetched once
 * when verification fails because the key id rotated.
 *
 * Every authenticated request re-reads the user from MongoDB so role/status
 * changes (e.g. admin suspending a manager) take effect immediately.
 */
import { createRemoteJWKSet, jwtVerify } from "jose";
import { env } from "../config/env.js";
import { collections } from "../config/db.js";
import { sendError } from "../utils/response.js";
import { sanitizeUser, toObjectId } from "../utils/transform.js";

const JWKS_URL = new URL(`${env.BETTER_AUTH_URL}/api/auth/jwks`);
/** BetterAuth signs iss/aud with the BASE URL origin. */
const ISSUER = env.AUTH_ORIGIN;

/** @type {ReturnType<typeof createRemoteJWKSet> | null} */
let jwks = null;

function getJwks() {
  if (!jwks) {
    jwks = createRemoteJWKSet(JWKS_URL, {
      cooldownDuration: 30_000, // don't hammer the endpoint on repeated failures
      cacheMaxAge: 10 * 60_000, // re-fetch keys at most every 10 minutes
    });
  }
  return jwks;
}

/** Invalidate the cached JWKS (used when a token's kid is unknown). */
function resetJwks() {
  jwks = null;
}

/**
 * Verifies a bearer token against the remote JWKS.
 * @returns {Promise<import("jose").JWTPayload>}
 */
async function verifyToken(token) {
  const options = { issuer: ISSUER, audience: ISSUER };
  try {
    const { payload } = await jwtVerify(token, getJwks(), options);
    return payload;
  } catch (err) {
    const code = err?.code;
    // Key rotation: the cached JWKS no longer contains this kid → refetch once.
    if (code === "ERR_JWKS_NO_MATCHING_KEY" || code === "ERR_JWKS_MULTIPLE_MATCHING_KEYS") {
      resetJwks();
      const { payload } = await jwtVerify(token, getJwks(), options);
      return payload;
    }
    throw err;
  }
}

/** Reads `Authorization: Bearer <jwt>` and returns the raw token (or null). */
function readBearer(req) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (!token || scheme.toLowerCase() !== "bearer") return null;
  return token.trim();
}

/** Loads the fresh user document for a verified JWT payload. */
async function loadUser(payload) {
  const userId = toObjectId(payload?.id);
  if (!userId) return null;
  const user = await collections.user.findOne({ _id: userId });
  if (!user) return null;
  return sanitizeUser(user);
}

/**
 * Requires a valid bearer JWT and an active (non-suspended) user.
 * Attaches the fresh user to `req.user`.
 */
export async function requireAuth(req, res, next) {
  try {
    const token = readBearer(req);
    if (!token) return sendError(res, 401, "Authentication required");

    let payload;
    try {
      payload = await verifyToken(token);
    } catch {
      return sendError(res, 401, "Invalid or expired token");
    }

    const user = await loadUser(payload);
    if (!user) return sendError(res, 401, "Invalid or expired token");
    if (user.status === "suspended") {
      return sendError(res, 403, "Account suspended");
    }

    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Optional authentication: populates `req.user` when a valid token is sent,
 * but never rejects the request.
 */
export async function optionalAuth(req, _res, next) {
  try {
    const token = readBearer(req);
    if (token) {
      try {
        const payload = await verifyToken(token);
        const user = await loadUser(payload);
        if (user && user.status !== "suspended") req.user = user;
      } catch {
        // Ignore invalid tokens on optional auth — route treats user as guest.
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Role gate — use after requireAuth:
 *   router.get("/x", requireAuth, requireRole("admin"), handler)
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return sendError(res, 401, "Authentication required");
    if (!roles.includes(req.user.role)) {
      return sendError(res, 403, "Forbidden");
    }
    return next();
  };
}

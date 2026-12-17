/**
 * Profile endpoints for every authenticated role — CONTRACT §6 "Profile".
 *
 *   GET  /api/profile        -> { success: true, data: <user> }
 *   PATCH /api/profile       -> updates personal (+ business for managers)
 *   PATCH /api/profile/password -> proxies BetterAuth changePassword
 */
import { Router } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth/betterauth.js";
import { collections } from "../config/db.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { badRequest, sendData, sendError } from "../utils/response.js";
import { isNonEmptyString, isEmail } from "../utils/validate.js";
import { sanitizeUser, toObjectId } from "../utils/transform.js";

const router = Router();

// Scoped to /profile/* — a blanket use would 401 requests for later routers
// (e.g. the public POST /api/ai/assistant) since all routers share the /api mount.
router.use("/profile", requireAuth);

/** Fields every role may edit on their own profile. */
const BASE_FIELDS = ["name", "phone", "address", "image"];
/** Business fields editable by managers only (CONTRACT §6 Profile). */
const BUSINESS_FIELDS = ["businessName", "businessDescription", "businessImage"];

router.get(
  "/profile",
  asyncHandler(async (req, res) => {
    // req.user is already a fresh DB read (see middleware/auth.js).
    return sendData(res, req.user);
  })
);

router.patch(
  "/profile",
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const updates = {};

    for (const field of BASE_FIELDS) {
      if (body[field] !== undefined) {
        if (field === "image" || field === "address") {
          updates[field] = body[field] === null ? null : String(body[field]).slice(0, 1000);
        } else if (isNonEmptyString(body[field], field === "name" ? 100 : 30)) {
          updates[field] = body[field].trim();
        } else {
          return badRequest(res, `Invalid value for "${field}"`);
        }
      }
    }

    if (fieldRequested(body, BUSINESS_FIELDS)) {
      if (req.user.role !== "manager") {
        return sendError(res, 403, "Business fields can only be edited by managers");
      }
      for (const field of BUSINESS_FIELDS) {
        if (body[field] === undefined) continue;
        if (field === "businessDescription") {
          updates[field] = String(body[field]).slice(0, 3000);
        } else if (isNonEmptyString(body[field], 200)) {
          updates[field] = body[field].trim();
        } else {
          return badRequest(res, `Invalid value for "${field}"`);
        }
      }
    }

    if (Object.keys(updates).length === 0) {
      return badRequest(res, "No valid fields to update");
    }

    updates.updatedAt = new Date();
    const _id = toObjectId(req.user.id);
    await collections.user.updateOne({ _id }, { $set: updates });

    const updated = await collections.user.findOne({ _id });
    if (!updated) return sendError(res, 404, "User not found");
    return sendData(res, sanitizeUser(updated));
  })
);

function fieldRequested(body, fields) {
  return fields.some((f) => body[f] !== undefined);
}

/**
 * Proxies BetterAuth's changePassword so password rules stay in one place.
 * Body: { currentPassword, newPassword } (min 8 chars).
 */
router.patch(
  "/profile/password",
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};

    if (!isNonEmptyString(currentPassword, 200) || !isNonEmptyString(newPassword, 200)) {
      return badRequest(res, "currentPassword and newPassword are required");
    }
    if (newPassword.length < 8) {
      return badRequest(res, "New password must be at least 8 characters");
    }
    if (!isEmail(req.user.email)) {
      return badRequest(res, "Account has no valid email");
    }

    try {
      await auth.api.changePassword({
        body: { currentPassword, newPassword },
        headers: fromNodeHeaders(req.headers),
      });
      return sendData(res, { message: "Password updated" });
    } catch (err) {
      const status = err?.status ?? 400;
      const message = err?.body?.message ?? err?.message ?? "Could not update password";
      return sendError(res, status >= 400 && status < 500 ? status : 400, message);
    }
  })
);

export default router;

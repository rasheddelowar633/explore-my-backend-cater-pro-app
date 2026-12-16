/**
 * Mounts every application router under /api (CONTRACT §10).
 * BetterAuth's own endpoints live at /api/auth/* and are mounted directly
 * in src/index.js (before express.json) — see there.
 */
import { Router } from "express";

import publicRouter from "./public.js";
import profileRouter from "./profile.js";
import bookingsRouter from "./bookings.js";
import paymentsRouter from "./payments.js";
import managerRouter from "./manager.js";
import adminRouter from "./admin.js";
import aiRouter from "./ai.js";

const router = Router();

router.use("/api", publicRouter); // health, categories, packages, testimonials
router.use("/api", profileRouter); // GET/PATCH /api/profile, password
router.use("/api", bookingsRouter); // customer bookings + stats
router.use("/api", paymentsRouter); // initiate/validate/ipn/txn/me
router.use("/api", managerRouter); // manager packages/bookings/payments/stats
router.use("/api", adminRouter); // admin everything
router.use("/api", aiRouter); // POST /api/ai/assistant

export default router;

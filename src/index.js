/**
 * CaterPro server entry point (CONTRACT §10).
 *
 * Wiring order matters:
 *   1. CORS (preflight must pass for the Next.js client)
 *   2. BetterAuth at /api/auth/*  — BEFORE express.json (toNodeHandler
 *      needs the raw request body for form-post callbacks)
 *   3. JSON / urlencoded body parsers
 *   4. Application routers under /api
 *   5. JSON 404 for unknown routes + global error handler
 */
import { pathToFileURL } from "node:url";
import express from "express";
import cors from "cors";
import { env, extraOrigins } from "./config/env.js";
import { connectDB, closeDB } from "./config/db.js";
import { auth } from "./auth/betterauth.js";
import { toNodeHandler } from "better-auth/node";
import routes from "./routes/index.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";

export function createApp() {
  const app = express();

  // Behind a proxy (production hosting) so req.ip / secure cookies work.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  const allowedOrigins = [env.CLIENT_URL, ...extraOrigins].filter(Boolean);
  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  );

  // BetterAuth handles /api/auth/* itself — must come before express.json().
  app.all("/api/auth/*", toNodeHandler(auth));

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  app.use(routes);

  // Unknown API routes (and everything else) → consistent JSON 404.
  app.use("/api", notFoundHandler);
  app.use(notFoundHandler);

  // Consistent { success: false, message } errors; never leaks stacks.
  app.use(errorHandler);

  return app;
}

async function start() {
  try {
    await connectDB();
  } catch (err) {
    console.error(`[startup] ${err.message}`);
    console.error(
      "[startup] MongoDB is unreachable. Start MongoDB (or fix MONGODB_URI in .env) and retry."
    );
    process.exit(1);
  }

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    console.log(`[caterpro] API server listening on http://localhost:${env.PORT}`);
    console.log(`[caterpro] environment: ${env.NODE_ENV}`);
    console.log(`[caterpro] client origin: ${env.CLIENT_URL}`);
  });

  const shutdown = async (signal) => {
    console.log(`\n[caterpro] ${signal} received — shutting down`);
    server.close(async () => {
      await closeDB().catch(() => {});
      process.exit(0);
    });
    // Failsafe: don't hang forever on open sockets.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return server;
}

// Run only when executed directly (`npm start`), not when imported by tests.
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  start().catch((err) => {
    console.error("[startup] Fatal error:", err?.message || err);
    process.exit(1);
  });
}

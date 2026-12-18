
/**
 * CaterPro server entry point.
 *
 * Supports:
 * 1. Local development using npm run dev
 * 2. Vercel serverless Express deployment
 *
 * Middleware order:
 * 1. CORS
 * 2. MongoDB connection
 * 3. BetterAuth
 * 4. JSON / URL-encoded parsers
 * 5. Application routes
 * 6. 404 and error handlers
 */

import { pathToFileURL } from "node:url";
import express from "express";
import cors from "cors";

import { env, extraOrigins } from "./config/env.js";
import { connectDB, closeDB } from "./config/db.js";
import { auth } from "./auth/betterauth.js";
import { toNodeHandler } from "better-auth/node";

import routes from "./routes/index.js";
import {
  errorHandler,
  notFoundHandler,
} from "./middleware/error.js";

// Share one connection promise across concurrent requests
// in the same serverless instance.
let databaseReadyPromise = null;

function ensureDatabaseConnected() {
  if (!databaseReadyPromise) {
    databaseReadyPromise = connectDB().catch((err) => {
      // Allow a later request to retry if connection fails.
      databaseReadyPromise = null;
      throw err;
    });
  }

  return databaseReadyPromise;
}

export function createApp() {
  const app = express();

  // Required when running behind Vercel's proxy.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  // 1. CORS
  const allowedOrigins = [
    env.CLIENT_URL,
    ...extraOrigins,
  ].filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      methods: [
        "GET",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS",
      ],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
      ],
    })
  );

  // 2. Ensure MongoDB is connected before handling API requests.
  // This also makes the database available to BetterAuth.
  app.use((req, res, next) => {
    ensureDatabaseConnected()
      .then(() => next())
      .catch(next);
  });

  // 3. BetterAuth must come before express.json().
  app.all(
    "/api/auth/*",
    toNodeHandler(auth)
  );

  // 4. Request body parsers
  app.use(express.json({ limit: "1mb" }));

  app.use(
    express.urlencoded({
      extended: true,
      limit: "1mb",
    })
  );

  // 5. Application API routes
  app.use(routes);

  // 6. 404 handlers
  app.use("/api", notFoundHandler);
  app.use(notFoundHandler);

  // 7. Global error handler
  app.use(errorHandler);

  return app;
}

// Create one Express app.
// Vercel uses this default export.
const app = createApp();

export default app;

// Local development server.
async function start() {
  try {
    await ensureDatabaseConnected();
  } catch (err) {
    console.error(`[startup] ${err.message}`);

    console.error(
      "[startup] MongoDB is unreachable. Check MONGODB_URI."
    );

    process.exit(1);
  }

  const server = app.listen(env.PORT, () => {
    console.log(
      `[caterpro] API server listening on http://localhost:${env.PORT}`
    );

    console.log(
      `[caterpro] environment: ${env.NODE_ENV}`
    );

    console.log(
      `[caterpro] client origin: ${env.CLIENT_URL}`
    );
  });

  const shutdown = async (signal) => {
    console.log(
      `\n[caterpro] ${signal} received — shutting down`
    );

    server.close(async () => {
      await closeDB().catch(() => {});
      process.exit(0);
    });

    setTimeout(() => {
      process.exit(0);
    }, 5000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return server;
}

// Start only when running this file directly.
// Vercel imports the default Express app instead.
const isDirectRun =
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  start().catch((err) => {
    console.error(
      "[startup] Fatal error:",
      err?.message || err
    );

    process.exit(1);
  });
}

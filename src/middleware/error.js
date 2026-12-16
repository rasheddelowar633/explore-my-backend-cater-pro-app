/**
 * 404 + global error handling (CONTRACT §1, §9).
 * Every failure returns the consistent `{ success: false, message }` shape.
 */

/** Unknown API routes (and unknown routes in general) → JSON 404. */
export function notFoundHandler(req, res, _next) {
  return res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

/**
 * Global error handler. Never leaks stack traces or secrets to clients;
 * logs the error server-side instead.
 */
export function errorHandler(err, req, res, _next) {
  // Body-parser errors (malformed JSON etc.)
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "Invalid JSON body" });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ success: false, message: "Request body too large" });
  }

  const status = Number.isInteger(err?.status) ? err.status : 500;
  const message =
    status < 500 && err?.message ? err.message : "Internal server error";

  if (status >= 500) {
    // Log without headers/cookies so secrets are never printed.
    console.error(
      `[error] ${req.method} ${req.originalUrl} →`,
      err?.stack || err?.message || err
    );
  }

  return res.status(status).json({ success: false, message });
}

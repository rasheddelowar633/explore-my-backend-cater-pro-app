/**
 * Consistent JSON response shapes (CONTRACT §1):
 *   success: { success: true, data: ... }  or flat fields for lists
 *   error:   { success: false, message: "..." }
 */

/** 200 (or custom status) success with a `data` payload. */
export function sendData(res, data, status = 200) {
  return res.status(status).json({ success: true, data });
}

/** Success with arbitrary top-level fields (list endpoints). */
export function sendOk(res, body, status = 200) {
  return res.status(status).json({ success: true, ...body });
}

/** Consistent error shape used everywhere. */
export function sendError(res, status, message) {
  return res.status(status).json({ success: false, message });
}

/** Convenience: 400 validation error. */
export const badRequest = (res, message) => sendError(res, 400, message);
/** Convenience: 401 unauthenticated. */
export const unauthorized = (res, message = "Authentication required") =>
  sendError(res, 401, message);
/** Convenience: 403 forbidden. */
export const forbidden = (res, message = "Forbidden") => sendError(res, 403, message);
/** Convenience: 404 not found. */
export const notFound = (res, message = "Not found") => sendError(res, 404, message);
/** Convenience: 409 conflict. */
export const conflict = (res, message) => sendError(res, 409, message);

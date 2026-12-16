/**
 * Wraps an async route handler so thrown errors reach the global error
 * handler instead of hanging the request.
 */
export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

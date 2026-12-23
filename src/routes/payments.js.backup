/**
 * Payment endpoints — CONTRACT §6 "Payments".
 *
 * Pay-after-completion model (README "Payment Integration"):
 *   - a payment can only be initiated for a `completed` booking that is not
 *     already paid (unpaid / retryable after a failed attempt);
 *   - the amount always comes from the booking document — never the client;
 *   - `paid` is set ONLY after server-side gateway verification
 *     (SSLCommerz validator API or the demo flow);
 *   - one successful payment per booking (idempotent).
 *
 * Response shapes:
 *   POST /api/payments/:bookingId/initiate -> { success, mode, gatewayUrl, txn }
 *   POST /api/payments/validate            -> { success, booking }
 *   POST /api/payments/ipn                 -> { success }
 *   GET  /api/payments/txn/:txnId          -> { success, data: { transaction, booking } }
 *   GET  /api/payments/me                  -> { success, transactions, total, page, pages }
 */
import { Router } from "express";
import { env, resolvePaymentMode } from "../config/env.js";
import { collections } from "../config/db.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { badRequest, forbidden, notFound, sendData, sendError, sendOk, conflict } from "../utils/response.js";
import { generateTxnId, publicDoc, toObjectId } from "../utils/transform.js";
import { toPositiveInt } from "../utils/validate.js";

const router = Router();

/* ------------------------------------------------------------ gateway URLs */
const SSLC_BASE = () =>
  env.SSLC_SANDBOX ? "https://sandbox.sslcommerz.com" : "https://securepay.sslcommerz.com";

/** Booking statuses that may start a payment, and retryable payment states. */
const PAYABLE_BOOKING_STATUS = "completed";
const PAYABLE_PAYMENT_STATES = ["unpaid", "failed"];

/* ---------------------------------------------------------------- helpers */

/**
 * Marks a transaction + its booking as paid. Idempotent:
 * both updates are guarded so a concurrent IPN/validate can never double-pay.
 */
async function markPaid(txn, gatewayPayload = null) {
  const now = new Date();
  await collections.transactions.updateOne(
    { txnId: txn.txnId, status: { $ne: "paid" } },
    { $set: { status: "paid", paidAt: now, ...(gatewayPayload ? { gatewayPayload } : {}) } }
  );

  const bookingId = toObjectId(txn.bookingId);
  if (bookingId) {
    await collections.bookings.updateOne(
      { _id: bookingId, paymentStatus: { $ne: "paid" } },
      { $set: { paymentStatus: "paid", paymentId: txn.txnId, updatedAt: now } }
    );
  }
}

/** Marks a transaction failed; flips the booking to `failed` while unpaid. */
async function markFailed(txn, gatewayPayload = null) {
  const now = new Date();
  await collections.transactions.updateOne(
    { txnId: txn.txnId, status: { $in: ["pending", "failed"] } },
    { $set: { status: "failed", ...(gatewayPayload ? { gatewayPayload } : {}) } }
  );

  const bookingId = toObjectId(txn.bookingId);
  if (bookingId) {
    // Only touch the booking while it is still unpaid — never overwrite `paid`.
    await collections.bookings.updateOne(
      { _id: bookingId, paymentStatus: { $in: ["unpaid", "failed"] } },
      { $set: { paymentStatus: "failed", updatedAt: now } }
    );
  }
}

/**
 * Server-side verification with the SSLCommerz validator API.
 * @returns {Promise<{ valid: boolean, payload: object }>}
 */
async function verifyWithSslcommerz(valId, txnId) {
  const url = new URL(
    `${SSLC_BASE()}/validator/api/validationserverAPI.php`
  );
  url.searchParams.set("val_id", valId);
  url.searchParams.set("store_id", env.SSLC_STORE_ID);
  url.searchParams.set("store_passwd", env.SSLC_STORE_PASSWORD);
  url.searchParams.set("format", "json");

  const response = await fetch(url, { method: "GET" });
  if (!response.ok) {
    throw new Error(`Gateway responded with HTTP ${response.status}`);
  }
  const data = await response.json();

  const statusOk = data.status === "VALID" || data.status === "VALIDATED";
  const tranOk = !data.tran_id || data.tran_id === txnId;
  return { valid: statusOk && tranOk, payload: data };
}

/**
 * Shared post-verification step used by /validate and /ipn.
 * Returns the up-to-date booking document.
 */
async function applyVerification(txn, valid, gatewayPayload) {
  const bookingId = toObjectId(txn.bookingId);
  const booking = bookingId ? await collections.bookings.findOne({ _id: bookingId }) : null;

  if (!booking) throw Object.assign(new Error("Booking no longer exists"), { status: 404 });

  if (valid) {
    if (booking.paymentStatus === "paid") {
      // Idempotent success: someone (IPN/validate) already paid this booking.
      return booking;
    }
    await markPaid(txn, gatewayPayload);
    return await collections.bookings.findOne({ _id: bookingId });
  }

  await markFailed(txn, gatewayPayload);
  return await collections.bookings.findOne({ _id: bookingId });
}

/* --------------------------------------------------------- GET payments/me */
router.get(
  "/payments/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const filter = { customerId: toObjectId(req.user.id) };
    const page = toPositiveInt(req.query.page, 1);
    const limit = toPositiveInt(req.query.limit, 10, { min: 1, max: 50 });

    const [total, transactions] = await Promise.all([
      collections.transactions.countDocuments(filter),
      collections.transactions
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
    ]);

    return sendOk(res, {
      transactions: transactions.map(publicDoc),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  })
);

/* ------------------------------------- POST /api/payments/:bookingId/initiate */
router.post(
  "/payments/:bookingId/initiate",
  requireAuth,
  asyncHandler(async (req, res) => {
    const bookingId = toObjectId(req.params.bookingId);
    if (!bookingId) return badRequest(res, "Invalid booking id");

    const booking = await collections.bookings.findOne({ _id: bookingId });
    if (!booking) return notFound(res, "Booking not found");

    // Own booking only (customers pay; managers/admins never initiate here).
    if (String(booking.customerId) !== req.user.id) {
      return forbidden(res, "You can only pay for your own bookings");
    }

    // Rule 4: payment is only possible after the service is completed.
    if (booking.status !== PAYABLE_BOOKING_STATUS) {
      return conflict(res, "Payment is only available after the event is completed");
    }
    if (!PAYABLE_PAYMENT_STATES.includes(booking.paymentStatus)) {
      return conflict(
        res,
        booking.paymentStatus === "paid"
          ? "This booking has already been paid"
          : `Payment not allowed while booking is ${booking.paymentStatus}`
      );
    }

    // One successful payment per booking — refuse to create a second payer flow.
    const alreadyPaid = await collections.transactions.findOne({
      bookingId,
      status: "paid",
    });
    if (alreadyPaid || booking.paymentStatus === "paid") {
      return conflict(res, "This booking has already been paid");
    }

    const mode = resolvePaymentMode();
    const txnId = generateTxnId();
    const now = new Date();

    const transaction = {
      txnId,
      bookingId,
      customerId: toObjectId(req.user.id),
      customerName: booking.customerName ?? req.user.name,
      managerId: booking.managerId ?? null,
      amount: booking.totalAmount, // server-computed amount — never the client's
      currency: "BDT",
      method: mode === "demo" ? "demo" : "sslcommerz",
      gateway: mode === "demo" ? "demo" : "sslcommerz",
      status: "pending",
      createdAt: now,
    };

    /* ---------- demo mode ---------- */
    if (mode === "demo") {
      await collections.transactions.insertOne(transaction);
      return sendOk(res, {
        mode: "demo",
        txnId,
        amount: transaction.amount,
        gatewayUrl: `${env.CLIENT_URL}/payment/demo/${txnId}`,
      });
    }

    /* ---------- SSLCommerz sandbox / live session ---------- */
    const params = new URLSearchParams({
      store_id: env.SSLC_STORE_ID,
      store_passwd: env.SSLC_STORE_PASSWORD,
      total_amount: String(transaction.amount),
      currency: "BDT",
      tran_id: txnId,
      success_url: `${env.CLIENT_URL}/payment/success?txn=${txnId}`,
      fail_url: `${env.CLIENT_URL}/payment/fail?txn=${txnId}`,
      cancel_url: `${env.CLIENT_URL}/payment/cancel?txn=${txnId}`,
      cus_name: booking.customerName || req.user.name || "Customer",
      cus_email: booking.customerEmail || req.user.email || "",
      cus_add1: booking.location || "Dhaka, Bangladesh",
      cus_phone: booking.customerPhone || "01700000000",
      shipping_method: "NO",
      product_name: "CaterPro Booking",
      product_category: "Catering",
      value_a: String(bookingId),
      value_b: String(booking.customerId),
    });

    let session;
    try {
      const response = await fetch(`${SSLC_BASE()}/gwprocess/v4/api.php`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
      if (!response.ok) {
        throw new Error(`Gateway responded with HTTP ${response.status}`);
      }
      session = await response.json();
    } catch (err) {
      await collections.transactions.insertOne(transaction);
      console.error(`[payments] SSLCommerz session error for ${txnId}:`, err.message);
      return sendError(res, 502, "Could not reach the payment gateway. Please try again.");
    }

    if (session.status !== "SUCCESS" || !session.GatewayPageURL) {
      await collections.transactions.insertOne({
        ...transaction,
        status: "failed",
        gatewayPayload: session,
      });
      return sendError(
        res,
        502,
        session.failedreason
          ? `Payment gateway error: ${session.failedreason}`
          : "Payment gateway session could not be created"
      );
    }

    await collections.transactions.insertOne({
      ...transaction,
      gatewayPayload: { GatewayPageURL: session.GatewayPageURL, sessionkey: session.sessionkey },
    });

    return sendOk(res, {
      mode: "sslcommerz",
      txnId,
      amount: transaction.amount,
      gatewayUrl: session.GatewayPageURL,
    });
  })
);

/* ------------------------------------------ POST /api/payments/validate */
router.post(
  "/payments/validate",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { txn: txnId, val_id: valId } = req.body ?? {};
    if (!txnId || typeof txnId !== "string") {
      return badRequest(res, "txn (transaction id) is required");
    }

    const txn = await collections.transactions.findOne({ txnId });
    if (!txn) return notFound(res, "Transaction not found");

    const bookingId = toObjectId(txn.bookingId);
    const booking = bookingId ? await collections.bookings.findOne({ _id: bookingId }) : null;
    if (!booking) return notFound(res, "Booking not found");

    // Owner or admin only — nobody else may confirm a payment.
    const isOwner = String(booking.customerId) === req.user.id;
    if (!isOwner && req.user.role !== "admin") {
      return forbidden(res, "You can only verify your own payments");
    }

    /* ---------- idempotent success ---------- */
    if (txn.status === "paid" && booking.paymentStatus === "paid") {
      return sendOk(res, { booking: publicDoc(booking), alreadyPaid: true });
    }

    /* ---------- demo transactions ---------- */
    if (txn.method === "demo") {
      if (resolvePaymentMode() !== "demo") {
        return badRequest(res, "Demo payments are disabled on this deployment");
      }
      const updated = await applyVerification(txn, true, { mode: "demo", verifiedAt: new Date() });
      return sendOk(res, { booking: publicDoc(updated), mode: "demo" });
    }

    /* ---------- SSLCommerz server-side verification ---------- */
    if (!valId || typeof valId !== "string") {
      return badRequest(res, "val_id is required to verify an SSLCommerz payment");
    }

    let result;
    try {
      result = await verifyWithSslcommerz(valId, txnId);
    } catch (err) {
      console.error(`[payments] validation error for ${txnId}:`, err.message);
      // Transient gateway problem: keep the transaction pending so the
      // customer can retry the validation call.
      return sendError(res, 502, "Could not verify the payment with the gateway");
    }

    if (!result.valid) {
      const updated = await applyVerification(txn, false, result.payload);
      return res.status(400).json({
        success: false,
        message: "Payment verification failed",
        booking: publicDoc(updated),
      });
    }

    const updated = await applyVerification(txn, true, result.payload);
    return sendOk(res, { booking: publicDoc(updated), mode: "sslcommerz" });
  })
);

/* ------------------------------------------------- POST /api/payments/ipn */
/**
 * SSLCommerz IPN (server-to-server, unauthenticated).
 * Accepts both `application/x-www-form-urlencoded` and JSON payloads and runs
 * the exact same verification logic as /validate.
 */
router.post(
  "/payments/ipn",
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const valId = body.val_id;
    const txnId = body.tran_id;

    if (!valId || !txnId) {
      return badRequest(res, "val_id and tran_id are required");
    }

    const txn = await collections.transactions.findOne({ txnId });
    if (!txn) return notFound(res, "Transaction not found");

    if (txn.status === "paid") {
      return sendOk(res, { message: "Transaction already verified" }); // idempotent
    }
    if (txn.method === "demo") {
      // IPN only applies to real gateway transactions.
      return sendOk(res, { message: "Demo transactions are not verified via IPN" });
    }

    let result;
    try {
      result = await verifyWithSslcommerz(valId, txnId);
    } catch (err) {
      console.error(`[payments] IPN verification error for ${txnId}:`, err.message);
      return sendError(res, 502, "Verification failed");
    }

    await applyVerification(txn, result.valid, result.payload);
    return sendOk(res, { received: true, valid: result.valid });
  })
);

/* --------------------------------------------- GET /api/payments/txn/:txnId */
router.get(
  "/payments/txn/:txnId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const txn = await collections.transactions.findOne({ txnId: req.params.txnId });
    if (!txn) return notFound(res, "Transaction not found");

    const bookingId = toObjectId(txn.bookingId);
    const booking = bookingId ? await collections.bookings.findOne({ _id: bookingId }) : null;
    if (!booking) return notFound(res, "Transaction not found");

    const isOwner = String(booking.customerId) === req.user.id;
    const isManager = String(booking.managerId) === req.user.id;
    const isAdmin = req.user.role === "admin";
    if (!isOwner && !isManager && !isAdmin) {
      return forbidden(res, "You do not have access to this transaction");
    }

    return sendData(res, {
      transaction: publicDoc(txn),
      booking: publicDoc(booking),
    });
  })
);

export default router;

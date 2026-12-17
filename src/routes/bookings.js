/**
 * Customer booking endpoints — CONTRACT §6 "Customer".
 *
 * Business rules enforced here (CONTRACT §5):
 *  1. totalAmount = package.pricePerPerson * guests — computed ONLY from the
 *     DB package document; a client-supplied amount is ignored.
 *  2. eventDate must be >= tomorrow, guests >= package.minGuests, package
 *     must be active, duplicate pending booking is rejected (409).
 *  3. Status workflow lives in the manager routes; customers may only cancel
 *     their own `pending` bookings.
 *
 * Response shapes:
 *   POST /api/bookings        -> { success: true, data: <booking> }
 *   GET  /api/bookings/me     -> { success: true, bookings, total, page, pages }
 *   GET  /api/bookings/:id    -> { success: true, data: <booking> }
 *   PATCH .../cancel          -> { success: true, data: <booking> }
 *   GET  /api/customer/stats  -> { success: true, data: <stats> }
 */
import { Router } from "express";
import { collections } from "../config/db.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { badRequest, conflict, forbidden, notFound, sendData, sendError, sendOk } from "../utils/response.js";
import {
  BOOKING_STATUSES,
  isDateString,
  isFutureEventDate,
  isNonEmptyString,
  toPositiveInt,
} from "../utils/validate.js";
import { publicDoc, toObjectId } from "../utils/transform.js";

const router = Router();

// Scoped to this router's own route prefixes (/bookings*, /customer/*) so the
// public routes mounted after it (e.g. /api/ai/assistant) are not 401'd.
router.use("/bookings", requireAuth);
router.use("/customer", requireAuth);

/* -------------------------------------------------- POST /api/bookings */
router.post(
  "/bookings",
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const {
      packageId: rawPackageId,
      eventType,
      eventDate,
      location,
      guests: rawGuests,
      specialInstructions,
      customerPhone,
    } = body;

    /* ---------- validation ---------- */
    const packageId = toObjectId(rawPackageId);
    if (!packageId) return badRequest(res, "A valid packageId is required");
    if (!isNonEmptyString(eventType, 100)) return badRequest(res, "eventType is required");
    if (!isDateString(eventDate)) return badRequest(res, "A valid eventDate is required");
    if (!isFutureEventDate(eventDate)) {
      return badRequest(res, "eventDate must be today or a future date (at least tomorrow)");
    }
    if (!isNonEmptyString(location, 500)) return badRequest(res, "location is required");

    const guests = Number.parseInt(rawGuests, 10);
    if (!Number.isInteger(guests) || guests < 1) {
      return badRequest(res, "guests must be a positive integer");
    }
    if (specialInstructions !== undefined && !isNonEmptyString(specialInstructions, 5000)) {
      return badRequest(res, "specialInstructions is too long");
    }
    if (customerPhone !== undefined && customerPhone !== null && !isNonEmptyString(customerPhone, 30)) {
      return badRequest(res, "customerPhone is invalid");
    }

    /* ---------- package must be bookable ---------- */
    const pkg = await collections.packages.findOne({ _id: packageId });
    if (!pkg || pkg.status !== "active") {
      return notFound(res, "Package not found or no longer available");
    }

    // Suspended managers' packages cannot receive new bookings (CONTRACT §5.7).
    const manager = await collections.user.findOne(
      { _id: pkg.managerId },
      { projection: { status: 1, name: 1, businessName: 1 } }
    );
    if (!manager || manager.status !== "active" || pkg.managerId == null) {
      return sendError(res, 404, "Package not found or no longer available");
    }

    if (guests < pkg.minGuests) {
      return badRequest(
        res,
        `This package requires at least ${pkg.minGuests} guests (requested ${guests})`
      );
    }

    /* ---------- duplicate pending request ---------- */
    const duplicate = await collections.bookings.findOne({
      customerId: toObjectId(req.user.id),
      packageId,
      eventDate: new Date(eventDate).toISOString(),
      status: "pending",
    });
    if (duplicate) {
      return conflict(
        res,
        "You already have a pending booking request for this package on the same date"
      );
    }

    /* ---------- server-side total (never trust the client) ---------- */
    const totalAmount = pkg.pricePerPerson * guests;
    const now = new Date();

    const booking = {
      customerId: toObjectId(req.user.id),
      customerName: req.user.name,
      customerEmail: req.user.email,
      customerPhone: customerPhone?.trim() || req.user.phone || null,
      packageId,
      packageSnapshot: {
        name: pkg.name,
        image: pkg.image ?? null,
        pricePerPerson: pkg.pricePerPerson,
        categoryName: pkg.categoryName ?? null,
        menuItems: Array.isArray(pkg.menuItems) ? pkg.menuItems : [],
        minGuests: pkg.minGuests,
      },
      managerId: pkg.managerId,
      managerName: manager.businessName || manager.name || null,
      eventType: eventType.trim(),
      eventDate: new Date(eventDate).toISOString(),
      location: location.trim(),
      guests,
      totalAmount,
      specialInstructions: specialInstructions?.trim() || "",
      status: "pending",
      paymentStatus: "unpaid",
      statusHistory: [
        { status: "pending", at: now, byUserId: req.user.id, byName: req.user.name },
      ],
      flagged: false,
      createdAt: now,
      updatedAt: now,
    };

    const result = await collections.bookings.insertOne(booking);
    return sendData(res, { ...publicDoc({ ...booking, _id: result.insertedId }) }, 201);
  })
);

/* ------------------------------------------------- GET /api/bookings/me */
router.get(
  "/bookings/me",
  asyncHandler(async (req, res) => {
    const filter = { customerId: toObjectId(req.user.id) };
    if (req.query.status) {
      if (!BOOKING_STATUSES.includes(req.query.status)) {
        return badRequest(res, "Unknown status filter");
      }
      filter.status = req.query.status;
    }

    const page = toPositiveInt(req.query.page, 1);
    const limit = toPositiveInt(req.query.limit, 10, { min: 1, max: 50 });

    const [total, bookings] = await Promise.all([
      collections.bookings.countDocuments(filter),
      collections.bookings
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
    ]);

    return sendOk(res, {
      bookings: bookings.map(publicDoc),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  })
);

/* -------------------------------------------------- GET /api/bookings/:id */
router.get(
  "/bookings/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return notFound(res, "Booking not found");

    const booking = await collections.bookings.findOne({ _id: id });
    if (!booking) return notFound(res, "Booking not found");

    // Owner, the booking's manager, or an admin (CONTRACT §5.5).
    const isOwner = String(booking.customerId) === req.user.id;
    const isManager = String(booking.managerId) === req.user.id;
    const isAdmin = req.user.role === "admin";
    if (!isOwner && !isManager && !isAdmin) {
      return forbidden(res, "You do not have access to this booking");
    }

    return sendData(res, publicDoc(booking));
  })
);

/* ------------------------------------------ PATCH /api/bookings/:id/cancel */
router.patch(
  "/bookings/:id/cancel",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return notFound(res, "Booking not found");

    const booking = await collections.bookings.findOne({ _id: id });
    if (!booking) return notFound(res, "Booking not found");

    // Only the owner may cancel (CONTRACT §6).
    if (String(booking.customerId) !== req.user.id) {
      return forbidden(res, "Only the customer who created this booking can cancel it");
    }
    // Cancel is only allowed while the request is still pending (§5.3).
    if (booking.status !== "pending") {
      return conflict(res, `A ${booking.status} booking can no longer be cancelled`);
    }

    const now = new Date();
    await collections.bookings.updateOne(
      { _id: id, status: "pending" }, // guarded update: no race with the manager
      {
        $set: { status: "cancelled", updatedAt: now },
        $push: {
          statusHistory: {
            status: "cancelled",
            at: now,
            byUserId: req.user.id,
            byName: req.user.name,
            note: "Cancelled by customer",
          },
        },
      }
    );

    const updated = await collections.bookings.findOne({ _id: id });
    return sendData(res, publicDoc(updated));
  })
);

/* ---------------------------------------------- GET /api/customer/stats */
router.get(
  "/customer/stats",
  asyncHandler(async (req, res) => {
    const customerId = toObjectId(req.user.id);
    const [summaryRows, statusRows, paidRows, recentBookings] = await Promise.all([
      collections.bookings
        .aggregate([
          { $match: { customerId } },
          {
            $group: {
              _id: null,
              totalBookings: { $sum: 1 },
              pending: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
              confirmed: { $sum: { $cond: [{ $eq: ["$status", "confirmed"] }, 1, 0] } },
              completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
      collections.bookings
        .aggregate([
          { $match: { customerId } },
          { $group: { _id: "$status", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $project: { _id: 0, status: "$_id", count: 1 } },
        ])
        .toArray(),
      collections.transactions
        .aggregate([
          { $match: { customerId, status: "paid" } },
          { $group: { _id: null, totalPaid: { $sum: "$amount" } } },
        ])
        .toArray(),
      collections.bookings.find({ customerId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);

    const summary = summaryRows[0] ?? {
      totalBookings: 0,
      pending: 0,
      confirmed: 0,
      completed: 0,
    };

    return sendData(res, {
      totalBookings: summary.totalBookings,
      pending: summary.pending,
      confirmed: summary.confirmed,
      completed: summary.completed,
      totalPaid: paidRows[0]?.totalPaid ?? 0,
      statusDistribution: statusRows,
      recentBookings: recentBookings.map(publicDoc),
    });
  })
);

export default router;

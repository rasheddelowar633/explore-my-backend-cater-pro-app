/**
 * Catering-manager dashboard endpoints — CONTRACT §6 "Manager".
 * RBAC: every route requires role `manager` (and the user must be active —
 * suspended managers are rejected by requireAuth).
 *
 * Ownership is enforced on every operation: managers only ever touch their
 * own packages and the bookings placed on those packages.
 *
 * Response shapes:
 *   GET    /api/manager/stats           -> { success, data: <stats> }
 *   POST   /api/manager/packages        -> { success, data: <package> }
 *   GET    /api/manager/packages        -> { success, packages, total, page, pages }
 *   PUT    /api/manager/packages/:id    -> { success, data: <package> }
 *   DELETE /api/manager/packages/:id    -> { success, softDeleted? }
 *   GET    /api/manager/bookings        -> { success, bookings, total, page, pages }
 *   PATCH  .../accept|/reject|/status   -> { success, data: <booking> }
 *   GET    /api/manager/payments        -> { success, transactions, totalReceived, ... }
 *   GET    /api/manager/customers       -> { success, customers }
 */
import { Router } from "express";
import { collections } from "../config/db.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  sendData,
  sendError,
  sendOk,
} from "../utils/response.js";
import {
  BOOKING_STATUSES,
  FORWARD_TRANSITIONS,
  escapeRegex,
  isNonEmptyString,
  toPositiveInt,
} from "../utils/validate.js";
import { normalizeMenuItems, publicDoc, toObjectId } from "../utils/transform.js";

const router = Router();

// Scoped to /manager/* — a blanket router.use would also gate routes mounted
// after this router (e.g. /api/admin/*) since every router is mounted at /api.
router.use("/manager", requireAuth, requireRole("manager"));

/** Helper: the manager's own ObjectId. */
const managerIdOf = (req) => toObjectId(req.user.id);

/** Validates + normalizes package payload shared by create/update. */
function readPackageFields(body, { partial = false } = {}) {
  const errors = [];
  const updates = {};

  if (!partial || body.name !== undefined) {
    if (!isNonEmptyString(body.name, 160)) errors.push("name is required");
    else updates.name = body.name.trim();
  }
  if (!partial || body.description !== undefined) {
    if (!isNonEmptyString(body.description, 4000)) errors.push("description is required");
    else updates.description = body.description.trim();
  }
  if (!partial || body.pricePerPerson !== undefined) {
    const price = Number(body.pricePerPerson);
    if (!Number.isInteger(price) || price < 1) errors.push("pricePerPerson must be a positive integer (BDT)");
    else updates.pricePerPerson = price;
  }
  if (!partial || body.minGuests !== undefined) {
    const min = Number(body.minGuests);
    if (!Number.isInteger(min) || min < 1) errors.push("minGuests must be a positive integer");
    else updates.minGuests = min;
  }
  if (body.image !== undefined) updates.image = String(body.image).slice(0, 1000);
  if (body.additionalInfo !== undefined) {
    updates.additionalInfo = String(body.additionalInfo).slice(0, 3000);
  }
  if (body.featured !== undefined) updates.featured = Boolean(body.featured);
  if (body.status !== undefined) {
    if (!["active", "archived", "hidden"].includes(body.status)) {
      errors.push("status must be active, archived or hidden");
    } else updates.status = body.status;
  }
  if (body.menuItems !== undefined) {
    const items = normalizeMenuItems(body.menuItems);
    if (items.length === 0) errors.push("menuItems must contain at least one item with a name");
    updates.menuItems = items;
  }

  return { errors, updates };
}

/* ============================================================ STATISTICS */

router.get(
  "/manager/stats",
  asyncHandler(async (req, res) => {
    const managerId = managerIdOf(req);

    const [
      totalPackages,
      totalRequests,
      statusRows,
      revenueRows,
      paidRows,
      awaitingRows,
      monthlyRows,
      popularRows,
    ] = await Promise.all([
      collections.packages.countDocuments({ managerId }),
      collections.bookings.countDocuments({ managerId }),
      // Status distribution of the manager's bookings
      collections.bookings
        .aggregate([
          { $match: { managerId } },
          { $group: { _id: "$status", count: { $sum: 1 } } },
          { $project: { _id: 0, status: "$_id", count: 1 } },
        ])
        .toArray(),
      // Billed revenue: total amount of completed bookings
      collections.bookings
        .aggregate([
          { $match: { managerId, status: "completed" } },
          { $group: { _id: null, total: { $sum: "$totalAmount" } } },
        ])
        .toArray(),
      // Received revenue: paid transactions
      collections.transactions
        .aggregate([
          { $match: { managerId, status: "paid" } },
          {
            $group: {
              _id: null,
              total: { $sum: "$amount" },
              count: { $sum: 1 },
            },
          },
        ])
        .toArray(),
      // Completed events still awaiting customer payment
      collections.bookings
        .aggregate([
          { $match: { managerId, status: "completed", paymentStatus: { $ne: "paid" } } },
          {
            $project: {
              _id: 1,
              customerName: 1,
              eventType: 1,
              eventDate: 1,
              totalAmount: 1,
              paymentStatus: 1,
            },
          },
          { $sort: { eventDate: -1 } },
        ])
        .toArray(),
      // Monthly revenue from paid transactions
      collections.transactions
        .aggregate([
          { $match: { managerId, status: "paid" } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } },
              total: { $sum: "$amount" },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, month: "$_id", total: 1 } },
        ])
        .toArray(),
      // Most popular packages by booking count
      collections.bookings
        .aggregate([
          { $match: { managerId } },
          { $group: { _id: "$packageSnapshot.name", bookings: { $sum: 1 } } },
          { $sort: { bookings: -1 } },
          { $limit: 5 },
          { $project: { _id: 0, name: "$_id", bookings: 1 } },
        ])
        .toArray(),
    ]);

    const statusOf = (status) =>
      statusRows.find((row) => row.status === status)?.count ?? 0;

    return sendData(res, {
      totalPackages,
      totalRequests,
      confirmed: statusOf("confirmed") + statusOf("preparation") + statusOf("in_progress"),
      completed: statusOf("completed"),
      totalRevenue: revenueRows[0]?.total ?? 0,
      revenueReceived: paidRows[0]?.total ?? 0,
      successfulTransactions: paidRows[0]?.count ?? 0,
      awaitingPayment: awaitingRows,
      awaitingPaymentCount: awaitingRows.length,
      statusDistribution: statusRows,
      monthlyRevenue: monthlyRows,
      popularPackages: popularRows,
    });
  })
);

/* ================================================================ PACKAGES */

router.post(
  "/manager/packages",
  asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const { errors, updates } = readPackageFields(body);
    if (errors.length > 0) return badRequest(res, errors.join("; "));

    if (!body.categoryId) return badRequest(res, "categoryId is required");
    const categoryId = toObjectId(body.categoryId);
    if (!categoryId) return badRequest(res, "Invalid categoryId");
    const category = await collections.categories.findOne({ _id: categoryId });
    if (!category) return notFound(res, "Category not found");

    if (!Array.isArray(body.menuItems) || body.menuItems.length === 0) {
      return badRequest(res, "menuItems must contain at least one item");
    }

    const now = new Date();
    const pkg = {
      ...updates,
      categoryId,
      categoryName: category.name,
      slug: `${updates.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${Date.now()}`,
      managerId: managerIdOf(req),
      managerName: req.user.name,
      businessName: req.user.businessName ?? null,
      status: updates.status ?? "active",
      featured: updates.featured ?? false,
      menuItems: updates.menuItems,
      createdAt: now,
      updatedAt: now,
    };

    const result = await collections.packages.insertOne(pkg);
    return sendData(res, publicDoc({ ...pkg, _id: result.insertedId }), 201);
  })
);

router.get(
  "/manager/packages",
  asyncHandler(async (req, res) => {
    const filter = { managerId: managerIdOf(req) };

    if (req.query.search) {
      filter.name = { $regex: escapeRegex(String(req.query.search)), $options: "i" };
    }
    if (req.query.status) {
      if (!["active", "archived", "hidden"].includes(req.query.status)) {
        return badRequest(res, "Invalid status filter");
      }
      filter.status = req.query.status;
    }

    const page = toPositiveInt(req.query.page, 1);
    const limit = toPositiveInt(req.query.limit, 10, { min: 1, max: 50 });

    const [total, packages] = await Promise.all([
      collections.packages.countDocuments(filter),
      collections.packages
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
    ]);

    return sendOk(res, {
      packages: packages.map(publicDoc),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  })
);

/** Loads a package and guarantees it belongs to the requesting manager. */
async function ownPackage(req) {
  const id = toObjectId(req.params.id);
  if (!id) return { error: "notfound" };
  const pkg = await collections.packages.findOne({ _id: id });
  if (!pkg) return { error: "notfound" };
  if (String(pkg.managerId) !== req.user.id) return { error: "forbidden" };
  return { pkg };
}

router.put(
  "/manager/packages/:id",
  asyncHandler(async (req, res) => {
    const { error, pkg } = await ownPackage(req);
    if (error === "notfound") return notFound(res, "Package not found");
    if (error === "forbidden") {
      return forbidden(res, "You can only edit your own packages");
    }

    const { errors, updates } = readPackageFields(req.body ?? {}, { partial: true });
    if (errors.length > 0) return badRequest(res, errors.join("; "));

    if (req.body.categoryId !== undefined) {
      const categoryId = toObjectId(req.body.categoryId);
      if (!categoryId) return badRequest(res, "Invalid categoryId");
      const category = await collections.categories.findOne({ _id: categoryId });
      if (!category) return notFound(res, "Category not found");
      updates.categoryId = categoryId;
      updates.categoryName = category.name;
    }

    if (Object.keys(updates).length === 0) {
      return badRequest(res, "No valid fields to update");
    }

    updates.updatedAt = new Date();
    await collections.packages.updateOne({ _id: pkg._id }, { $set: updates });

    const updated = await collections.packages.findOne({ _id: pkg._id });
    return sendData(res, publicDoc(updated));
  })
);

router.delete(
  "/manager/packages/:id",
  asyncHandler(async (req, res) => {
    const { error, pkg } = await ownPackage(req);
    if (error === "notfound") return notFound(res, "Package not found");
    if (error === "forbidden") {
      return forbidden(res, "You can only delete your own packages");
    }

    // Historical bookings must keep their package reference intact (§5),
    // so packages with bookings are archived instead of removed.
    const referenced = await collections.bookings.countDocuments({ packageId: pkg._id });
    if (referenced > 0) {
      await collections.packages.updateOne(
        { _id: pkg._id },
        { $set: { status: "archived", featured: false, updatedAt: new Date() } }
      );
      return sendOk(res, { softDeleted: true });
    }

    await collections.packages.deleteOne({ _id: pkg._id });
    return sendOk(res, { softDeleted: false, deleted: true });
  })
);

/* ================================================================ BOOKINGS */

/** Loads a booking and guarantees it belongs to the requesting manager. */
async function ownBooking(req) {
  const id = toObjectId(req.params.id);
  if (!id) return { error: "notfound" };
  const booking = await collections.bookings.findOne({ _id: id });
  if (!booking) return { error: "notfound" };
  if (String(booking.managerId) !== req.user.id) return { error: "forbidden" };
  return { booking };
}

function pushHistory(booking, status, req, note) {
  return [
    ...(Array.isArray(booking.statusHistory) ? booking.statusHistory : []),
    { status, at: new Date(), byUserId: req.user.id, byName: req.user.name, ...(note ? { note } : {}) },
  ];
}

router.get(
  "/manager/bookings",
  asyncHandler(async (req, res) => {
    const filter = { managerId: managerIdOf(req) };
    if (req.query.status) {
      if (!BOOKING_STATUSES.includes(req.query.status)) {
        return badRequest(res, "Invalid status filter");
      }
      filter.status = req.query.status;
    }

    const page = toPositiveInt(req.query.page, 1);
    const limit = toPositiveInt(req.query.limit, 10, { min: 1, max: 50 });

    // Pending requests surface first, newest first otherwise (default view).
    const [total, bookings] = await Promise.all([
      collections.bookings.countDocuments(filter),
      collections.bookings
        .aggregate([
          { $match: filter },
          {
            $addFields: {
              priority: { $cond: [{ $eq: ["$status", "pending"] }, 0, 1] },
            },
          },
          { $sort: { priority: 1, createdAt: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          { $project: { priority: 0 } },
        ])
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

/* accept / reject a pending request */
async function decide(req, res, nextStatus, { allowReason = false } = {}) {
  try {
    const { error, booking } = await ownBooking(req);
    if (error === "notfound") return notFound(res, "Booking not found");
    if (error === "forbidden") {
      return forbidden(res, "You can only manage bookings on your own packages");
    }
    if (booking.status !== "pending") {
      return conflict(res, `Only pending requests can be ${nextStatus === "confirmed" ? "accepted" : "rejected"}`);
    }

    const note = allowReason
      ? String(req.body?.reason ?? req.body?.note ?? "").slice(0, 500)
      : String(req.body?.note ?? "").slice(0, 500);

    const now = new Date();
    await collections.bookings.updateOne(
      { _id: booking._id, status: "pending" }, // guard against races
      {
        $set: { status: nextStatus, updatedAt: now },
        $push: {
          statusHistory: {
            status: nextStatus,
            at: now,
            byUserId: req.user.id,
            byName: req.user.name,
            ...(note ? { note } : {}),
          },
        },
      }
    );

    const updated = await collections.bookings.findOne({ _id: booking._id });
    return sendData(res, publicDoc(updated));
  } catch (err) {
    return next(err);
  }
}

router.patch(
  "/manager/bookings/:id/accept",
  asyncHandler(async (req, res) => decide(req, res, "confirmed"))
);

router.patch(
  "/manager/bookings/:id/reject",
  asyncHandler(async (req, res) => decide(req, res, "rejected", { allowReason: true }))
);

/**
 * Forward-only event progress: confirmed → preparation → in_progress →
 * completed (CONTRACT §5.3). One step at a time, booking's manager only.
 */
router.patch(
  "/manager/bookings/:id/status",
  asyncHandler(async (req, res) => {
    const { status, note } = req.body ?? {};
    if (!status || typeof status !== "string") return badRequest(res, "status is required");

    const { error, booking } = await ownBooking(req);
    if (error === "notfound") return notFound(res, "Booking not found");
    if (error === "forbidden") {
      return forbidden(res, "You can only manage bookings on your own packages");
    }

    const allowed = FORWARD_TRANSITIONS[booking.status] ?? [];
    if (!allowed.includes(status)) {
      return conflict(
        res,
        `Invalid status transition: ${booking.status} → ${status}. ` +
          (allowed.length > 0 ? `Allowed: ${allowed.join(", ")}` : "This booking is already finished")
      );
    }

    const now = new Date();
    await collections.bookings.updateOne(
      { _id: booking._id, status: booking.status }, // guard against races
      {
        $set: { status, updatedAt: now },
        $push: {
          statusHistory: {
            status,
            at: now,
            byUserId: req.user.id,
            byName: req.user.name,
            ...(note ? { note: String(note).slice(0, 500) } : {}),
          },
        },
      }
    );

    // Completing the event does NOT touch paymentStatus — it stays `unpaid`
    // until the gateway verification marks it paid (rule 4).
    const updated = await collections.bookings.findOne({ _id: booking._id });
    return sendData(res, publicDoc(updated));
  })
);

/* ================================================================ PAYMENTS */

router.get(
  "/manager/payments",
  asyncHandler(async (req, res) => {
    const managerId = managerIdOf(req);
    const page = toPositiveInt(req.query.page, 1);
    const limit = toPositiveInt(req.query.limit, 10, { min: 1, max: 50 });

    const [total, transactions, totals, awaitingRows] = await Promise.all([
      collections.transactions.countDocuments({ managerId }),
      collections.transactions
        .find({ managerId })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      collections.transactions
        .aggregate([
          { $match: { managerId } },
          {
            $group: {
              _id: "$status",
              total: { $sum: "$amount" },
              count: { $sum: 1 },
            },
          },
        ])
        .toArray(),
      collections.bookings
        .find(
          { managerId, status: "completed", paymentStatus: { $ne: "paid" } },
          { projection: { customerName: 1, eventType: 1, eventDate: 1, totalAmount: 1, paymentStatus: 1 } }
        )
        .sort({ eventDate: -1 })
        .toArray(),
    ]);

    const totalReceived = totals.find((row) => row._id === "paid")?.total ?? 0;
    const pendingCount = totals.find((row) => row._id === "pending")?.count ?? 0;

    return sendOk(res, {
      transactions: transactions.map(publicDoc),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
      totalReceived,
      pendingCount,
      awaitingPayment: awaitingRows.map(publicDoc),
      awaitingPaymentCount: awaitingRows.length,
    });
  })
);

/* ================================================================ CUSTOMERS */

router.get(
  "/manager/customers",
  asyncHandler(async (req, res) => {
    const managerId = managerIdOf(req);

    const customers = await collections.bookings
      .aggregate([
        { $match: { managerId } },
        {
          $group: {
            _id: "$customerId",
            bookings: { $sum: 1 },
            lastBooking: { $max: "$createdAt" },
          },
        },
        { $lookup: { from: "user", localField: "_id", foreignField: "_id", as: "user" } },
        { $unwind: "$user" },
        {
          $project: {
            _id: 0,
            customerId: "$_id",
            name: "$user.name",
            email: "$user.email",
            phone: "$user.phone",
            image: "$user.image",
            bookings: 1,
            lastBooking: 1,
          },
        },
        { $sort: { bookings: -1 } },
      ])
      .toArray();

    return sendOk(res, { customers });
  })
);

export default router;

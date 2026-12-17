/**
 * Admin dashboard endpoints — CONTRACT §6 "Admin".
 * RBAC: every route requires role `admin`.
 *
 * Notes on business rules:
 *  - only admins may change roles (rule 6); self-promotion and demoting the
 *    last admin are blocked;
 *  - admins control visibility (status/featured) but never package prices
 *    (rule 5 — pricing belongs to the package owner);
 *  - stats come from MongoDB aggregation pipelines (Challenge 3).
 *
 * Response shapes: lists return `{ success, <items>, total, page, pages }`,
 * single resources return `{ success, data }`.
 */
import { Router } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth/betterauth.js";
import { collections } from "../config/db.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import {
  badRequest,
  conflict,
  notFound,
  sendData,
  sendError,
  sendOk,
} from "../utils/response.js";
import {
  BOOKING_STATUSES,
  PAYMENT_STATUSES,
  escapeRegex,
  isEmail,
  isNonEmptyString,
  toPositiveInt,
} from "../utils/validate.js";
import { normalizeMenuItems, publicDoc, sanitizeUser, toObjectId } from "../utils/transform.js";

const router = Router();

// Scoped to /admin/* so it only guards this router's own routes (all routers
// are mounted at /api, so a blanket use would leak into later routers).
router.use("/admin", requireAuth, requireRole("admin"));

/* ------------------------------------------------------------ helpers */

/** $lookup stage that joins a booking's user reference with the user table. */
function userLookup(localField, as) {
  return {
    $lookup: {
      from: "user",
      localField,
      foreignField: "_id",
      as,
    },
  };
}

function pagination(req, defaultLimit = 20) {
  const page = toPositiveInt(req.query.page, 1);
  const limit = toPositiveInt(req.query.limit, defaultLimit, { min: 1, max: 100 });
  return { page, limit, skip: (page - 1) * limit };
}

/* ============================================================= STATISTICS */

router.get(
  "/admin/stats",
  asyncHandler(async (_req, res) => {
    const [
      customerCount,
      managerCount,
      packageCount,
      bookingSummary,
      statusRows,
      revenueRows,
      monthlyRows,
      popularRows,
      pendingManagerRequests,
      awaitingPaymentCount,
    ] = await Promise.all([
      collections.user.countDocuments({ role: "customer" }),
      collections.user.countDocuments({ role: "manager" }),
      collections.packages.countDocuments({}),
      collections.bookings
        .aggregate([
          {
            $group: {
              _id: null,
              totalBookings: { $sum: 1 },
              completedEvents: {
                $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
              },
            },
          },
        ])
        .toArray(),
      collections.bookings
        .aggregate([
          { $group: { _id: "$status", count: { $sum: 1 } } },
          { $project: { _id: 0, status: "$_id", count: 1 } },
        ])
        .toArray(),
      collections.transactions
        .aggregate([
          { $match: { status: "paid" } },
          { $group: { _id: null, total: { $sum: "$amount" } } },
        ])
        .toArray(),
      collections.transactions
        .aggregate([
          { $match: { status: "paid" } },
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
      collections.bookings
        .aggregate([
          { $group: { _id: "$packageSnapshot.name", bookings: { $sum: 1 } } },
          { $sort: { bookings: -1 } },
          { $limit: 5 },
          { $project: { _id: 0, name: "$_id", bookings: 1 } },
        ])
        .toArray(),
      collections.user.countDocuments({ managerRequest: "pending" }),
      collections.bookings.countDocuments({ status: "completed", paymentStatus: { $ne: "paid" } }),
    ]);

    return sendData(res, {
      totalCustomers: customerCount,
      totalManagers: managerCount,
      totalPackages: packageCount,
      totalBookings: bookingSummary[0]?.totalBookings ?? 0,
      completedEvents: bookingSummary[0]?.completedEvents ?? 0,
      totalRevenue: revenueRows[0]?.total ?? 0,
      statusDistribution: statusRows,
      monthlyRevenue: monthlyRows,
      popularPackages: popularRows,
      pendingManagerRequests,
      awaitingPaymentCount,
    });
  })
);

/* ================================================================ MANAGERS */

router.get(
  "/admin/managers",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = pagination(req, 20);
    const filter = { $or: [{ role: "manager" }, { managerRequest: "pending" }] };

    const [total, managers] = await Promise.all([
      collections.user.countDocuments(filter),
      collections.user
        .aggregate([
          { $match: filter },
          {
            $lookup: {
              from: "packages",
              localField: "_id",
              foreignField: "managerId",
              as: "_packages",
            },
          },
          {
            $lookup: {
              from: "bookings",
              localField: "_id",
              foreignField: "managerId",
              as: "_bookings",
            },
          },
          {
            $project: {
              email: 1,
              name: 1,
              image: 1,
              phone: 1,
              role: 1,
              status: 1,
              managerRequest: 1,
              businessName: 1,
              businessImage: 1,
              businessDescription: 1,
              createdAt: 1,
              packageCount: { $size: "$_packages" },
              bookingCount: { $size: "$_bookings" },
            },
          },
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
        ])
        .toArray(),
    ]);

    return sendOk(res, {
      managers: managers.map(publicDoc),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  })
);

/**
 * Admin creates an approved manager account directly (README:
 * "Catering Manager accounts must be created through the Admin").
 * Uses BetterAuth's own sign-up so password hashing stays in one place,
 * then promotes the freshly created user to `manager`.
 */
router.post(
  "/admin/managers",
  asyncHandler(async (req, res) => {
    const { email, name, password, businessName, phone } = req.body ?? {};

    if (!isEmail(email)) return badRequest(res, "A valid email is required");
    if (!isNonEmptyString(name, 100)) return badRequest(res, "name is required");
    if (!isNonEmptyString(password, 200) || password.length < 8) {
      return badRequest(res, "password must be at least 8 characters");
    }

    const existing = await collections.user.findOne({ email: email.trim().toLowerCase() });
    if (existing) return conflict(res, "A user with this email already exists");

    let created;
    try {
      created = await auth.api.signUpEmail({
        body: { name: name.trim(), email: email.trim().toLowerCase(), password },
        headers: fromNodeHeaders(req.headers),
      });
    } catch (err) {
      const message = err?.body?.message ?? err?.message ?? "Could not create the manager";
      return sendError(res, 409, message);
    }

    const createdEmail = created?.user?.email ?? email.trim().toLowerCase();
    const now = new Date();
    await collections.user.updateOne(
      { email: createdEmail },
      {
        $set: {
          role: "manager",
          status: "active",
          managerRequest: "approved",
          businessName: isNonEmptyString(businessName, 200) ? businessName.trim() : null,
          phone: isNonEmptyString(phone, 30) ? phone.trim() : null,
          updatedAt: now,
        },
      }
    );

    const user = await collections.user.findOne({ email: createdEmail });
    return sendData(res, sanitizeUser(user), 201);
  })
);

router.patch(
  "/admin/managers/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid manager id");

    const user = await collections.user.findOne({ _id: id });
    if (!user) return notFound(res, "User not found");
    if (user.role !== "manager" && user.managerRequest !== "pending") {
      return badRequest(res, "User is neither a manager nor a pending manager request");
    }

    const { status, approve } = req.body ?? {};
    const updates = {};

    if (status !== undefined) {
      if (!["active", "suspended"].includes(status)) {
        return badRequest(res, 'status must be "active" or "suspended"');
      }
      updates.status = status;
    }

    if (approve === true) {
      // Approving a pending request promotes the user to an active manager.
      updates.role = "manager";
      updates.status = "active";
      updates.managerRequest = "approved";
      if (!user.businessName) {
        updates.businessName = `${user.name}'s Catering`;
      }
    }

    if (Object.keys(updates).length === 0) {
      return badRequest(res, "Provide status and/or approve:true");
    }

    updates.updatedAt = new Date();
    await collections.user.updateOne({ _id: id }, { $set: updates });

    const updated = await collections.user.findOne({ _id: id });
    return sendData(res, sanitizeUser(updated));
  })
);

/* ================================================================ CUSTOMERS */

router.get(
  "/admin/customers",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = pagination(req, 20);
    const filter = { role: "customer" };

    if (req.query.search) {
      const rx = { $regex: escapeRegex(String(req.query.search)), $options: "i" };
      filter.$or = [{ name: rx }, { email: rx }];
    }

    const [total, customers] = await Promise.all([
      collections.user.countDocuments(filter),
      collections.user
        .find(filter, {
          projection: {
            email: 1,
            name: 1,
            image: 1,
            phone: 1,
            address: 1,
            status: 1,
            createdAt: 1,
          },
        })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
    ]);

    return sendOk(res, {
      customers: customers.map((c) => ({ ...publicDoc(c) })),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  })
);

/* ============================================================ ROLE CHANGES */

router.patch(
  "/admin/users/:id/role",
  asyncHandler(async (req, res) => {
    const { role } = req.body ?? {};
    if (!["customer", "manager", "admin"].includes(role)) {
      return badRequest(res, 'role must be "customer", "manager" or "admin"');
    }

    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid user id");

    const user = await collections.user.findOne({ _id: id });
    if (!user) return notFound(res, "User not found");

    // Never allow admins to change their own role (self-promotion protection).
    if (String(user._id) === req.user.id) {
      return badRequest(res, "You cannot change your own role");
    }
    if (user.role === role) {
      return sendOk(res, { user: sanitizeUser(user), changed: false });
    }

    // Never demote the last remaining admin.
    if (user.role === "admin" && role !== "admin") {
      const otherAdmins = await collections.user.countDocuments({
        role: "admin",
        _id: { $ne: id },
      });
      if (otherAdmins === 0) {
        return conflict(res, "Cannot demote the last admin of the platform");
      }
    }

    const updates = { role, updatedAt: new Date() };

    if (role === "manager") {
      // Make sure business fields are sane when someone becomes a manager.
      if (!isNonEmptyString(user.businessName, 200)) {
        updates.businessName = `${user.name}'s Catering`;
      }
      updates.managerRequest = "approved";
      updates.status = user.status === "suspended" ? "active" : user.status;
    }

    await collections.user.updateOne({ _id: id }, { $set: updates });
    const updated = await collections.user.findOne({ _id: id });
    return sendData(res, sanitizeUser(updated));
  })
);

router.get(
  "/admin/users/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid user id");

    const user = await collections.user.findOne({ _id: id });
    if (!user) return notFound(res, "User not found");

    const [packageCount, bookingCount, spentAgg] = await Promise.all([
      collections.packages.countDocuments({ managerId: id }),
      collections.bookings.countDocuments({
        $or: [{ customerId: id }, { managerId: id }],
      }),
      collections.transactions.aggregate([
        { $match: { customerId: id, status: "paid" } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
    ]);

    return sendData(res, {
      user: sanitizeUser(user),
      summary: {
        packageCount,
        bookingCount,
        totalPaid: spentAgg[0]?.total ?? 0,
      },
    });
  })
);

/* ================================================================ PACKAGES */

router.get(
  "/admin/packages",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = pagination(req, 20);
    const filter = {};

    if (req.query.search) {
      filter.name = { $regex: escapeRegex(String(req.query.search)), $options: "i" };
    }
    if (req.query.status) {
      if (!["active", "archived", "hidden"].includes(req.query.status)) {
        return badRequest(res, "Invalid status filter");
      }
      filter.status = req.query.status;
    }
    if (req.query.category) {
      const catId = toObjectId(req.query.category);
      if (catId) filter.categoryId = catId;
      else {
        const cat = await collections.categories.findOne({ slug: req.query.category });
        if (cat) filter.categoryId = cat._id;
        else filter.categoryId = null;
      }
    }

    const [total, packages] = await Promise.all([
      collections.packages.countDocuments(filter),
      collections.packages
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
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

/**
 * Admin package update (README: "Update package information if necessary").
 * Prices are deliberately NOT editable here — pricing belongs to the owner
 * (CONTRACT §5.5), admins manage visibility and content instead.
 */
router.patch(
  "/admin/packages/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid package id");

    const pkg = await collections.packages.findOne({ _id: id });
    if (!pkg) return notFound(res, "Package not found");

    const body = req.body ?? {};
    if (body.pricePerPerson !== undefined) {
      return sendError(
        res,
        403,
        "Admins cannot change package prices — ask the package owner"
      );
    }

    const updates = {};
    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name, 160)) return badRequest(res, "Invalid name");
      updates.name = body.name.trim();
    }
    if (body.description !== undefined) {
      if (!isNonEmptyString(body.description, 4000)) return badRequest(res, "Invalid description");
      updates.description = body.description.trim();
    }
    if (body.image !== undefined) updates.image = String(body.image).slice(0, 1000);
    if (body.additionalInfo !== undefined) {
      updates.additionalInfo = String(body.additionalInfo).slice(0, 3000);
    }
    if (body.menuItems !== undefined) {
      const items = normalizeMenuItems(body.menuItems);
      if (items.length === 0) return badRequest(res, "menuItems must contain at least one item");
      updates.menuItems = items;
    }
    if (body.featured !== undefined) updates.featured = Boolean(body.featured);
    if (body.status !== undefined) {
      // Admin visibility control: active | hidden (archived only via delete).
      if (!["active", "hidden", "archived"].includes(body.status)) {
        return badRequest(res, "status must be active, hidden or archived");
      }
      updates.status = body.status;
    }
    if (body.categoryId !== undefined) {
      const categoryId = toObjectId(body.categoryId);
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
    await collections.packages.updateOne({ _id: id }, { $set: updates });

    const updated = await collections.packages.findOne({ _id: id });
    return sendData(res, publicDoc(updated));
  })
);

router.delete(
  "/admin/packages/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid package id");

    const pkg = await collections.packages.findOne({ _id: id });
    if (!pkg) return notFound(res, "Package not found");

    // Same rule as managers: packages with bookings are archived, not removed.
    const referenced = await collections.bookings.countDocuments({ packageId: id });
    if (referenced > 0) {
      await collections.packages.updateOne(
        { _id: id },
        { $set: { status: "archived", featured: false, updatedAt: new Date() } }
      );
      return sendOk(res, { softDeleted: true });
    }

    await collections.packages.deleteOne({ _id: id });
    return sendOk(res, { softDeleted: false, deleted: true });
  })
);

/* ============================================================== CATEGORIES */

router.get(
  "/admin/categories",
  asyncHandler(async (_req, res) => {
    const categories = await collections.categories
      .aggregate([
        {
          $lookup: {
            from: "packages",
            localField: "_id",
            foreignField: "categoryId",
            as: "_packages",
          },
        },
        {
          $project: {
            name: 1,
            slug: 1,
            description: 1,
            image: 1,
            createdAt: 1,
            packageCount: { $size: "$_packages" },
          },
        },
        { $sort: { name: 1 } },
      ])
      .toArray();

    return sendOk(res, { categories: categories.map(publicDoc) });
  })
);

function readCategory(body, { partial = false } = {}) {
  const errors = [];
  const updates = {};

  if (!partial || body.name !== undefined) {
    if (!isNonEmptyString(body.name, 100)) errors.push("name is required");
    else updates.name = body.name.trim();
  }
  if (body.slug !== undefined) {
    if (!isNonEmptyString(body.slug, 100)) errors.push("slug is invalid");
    else updates.slug = body.slug.trim().toLowerCase();
  } else if (!partial) {
    updates.slug = updates.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  }
  if (body.description !== undefined) {
    updates.description = String(body.description).slice(0, 2000);
  }
  if (body.image !== undefined) updates.image = String(body.image).slice(0, 1000);

  return { errors, updates };
}

router.post(
  "/admin/categories",
  asyncHandler(async (req, res) => {
    const { errors, updates } = readCategory(req.body ?? {});
    if (errors.length > 0) return badRequest(res, errors.join("; "));

    const existing = await collections.categories.findOne({ slug: updates.slug });
    if (existing) return conflict(res, `A category with slug "${updates.slug}" already exists`);

    const category = { ...updates, createdAt: new Date() };
    const result = await collections.categories.insertOne(category);
    return sendData(res, publicDoc({ ...category, _id: result.insertedId }), 201);
  })
);

router.put(
  "/admin/categories/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid category id");

    const category = await collections.categories.findOne({ _id: id });
    if (!category) return notFound(res, "Category not found");

    const { errors, updates } = readCategory(req.body ?? {}, { partial: true });
    if (errors.length > 0) return badRequest(res, errors.join("; "));

    if (updates.slug && updates.slug !== category.slug) {
      const clash = await collections.categories.findOne({ slug: updates.slug });
      if (clash) return conflict(res, `A category with slug "${updates.slug}" already exists`);
    }

    await collections.categories.updateOne({ _id: id }, { $set: updates });

    const updated = await collections.categories.findOne({ _id: id });
    return sendData(res, publicDoc(updated));
  })
);

router.delete(
  "/admin/categories/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid category id");

    const category = await collections.categories.findOne({ _id: id });
    if (!category) return notFound(res, "Category not found");

    const inUse = await collections.packages.countDocuments({ categoryId: id });
    if (inUse > 0) {
      return conflict(
        res,
        `Cannot delete "${category.name}" — ${inUse} package(s) still use this category`
      );
    }

    await collections.categories.deleteOne({ _id: id });
    return sendOk(res, { deleted: true });
  })
);

/* ================================================================ BOOKINGS */

/** Shared pipeline: match → user joins → sort → pagination. */
async function queryBookings(filter, { page, limit, skip, sort = { createdAt: -1 } }) {
  const pipeline = [
    { $match: filter },
    userLookup("customerId", "_customer"),
    userLookup("managerId", "_manager"),
    {
      $addFields: {
        customer: { $arrayElemAt: ["$_customer", 0] },
        manager: { $arrayElemAt: ["$_manager", 0] },
      },
    },
    {
      $project: {
        _customer: 0,
        _manager: 0,
        "customer.emailVerified": 0,
        "customer.password": 0,
        "manager.emailVerified": 0,
      },
    },
    { $sort: sort },
    { $skip: skip },
    { $limit: limit },
  ];

  const countPipeline = [{ $match: filter }, { $count: "total" }];
  const [items, countRows] = await Promise.all([
    collections.bookings.aggregate(pipeline).toArray(),
    collections.bookings.aggregate(countPipeline).toArray(),
  ]);

  return { items, total: countRows[0]?.total ?? 0 };
}

router.get(
  "/admin/bookings",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = pagination(req, 20);
    const filter = {};

    if (req.query.search) {
      // Search by customer name (denormalized) or email via lookup fallback.
      filter.customerName = {
        $regex: escapeRegex(String(req.query.search)),
        $options: "i",
      };
    }
    if (req.query.status) {
      if (!BOOKING_STATUSES.includes(req.query.status)) {
        return badRequest(res, "Invalid status filter");
      }
      filter.status = req.query.status;
    }
    if (req.query.paymentStatus) {
      if (!PAYMENT_STATUSES.includes(req.query.paymentStatus)) {
        return badRequest(res, "Invalid paymentStatus filter");
      }
      filter.paymentStatus = req.query.paymentStatus;
    }
    if (req.query.managerId) {
      const managerId = toObjectId(req.query.managerId);
      if (!managerId) return badRequest(res, "Invalid managerId filter");
      filter.managerId = managerId;
    }
    if (req.query.from || req.query.to) {
      const range = {};
      if (req.query.from) {
        const from = new Date(req.query.from);
        if (Number.isNaN(from.getTime())) return badRequest(res, "Invalid from date");
        range.$gte = from.toISOString();
      }
      if (req.query.to) {
        const to = new Date(req.query.to);
        if (Number.isNaN(to.getTime())) return badRequest(res, "Invalid to date");
        range.$lte = to.toISOString();
      }
      filter.eventDate = range;
    }

    const { items, total } = await queryBookings(filter, { page, limit, skip });
    return sendOk(res, {
      bookings: items.map(publicDoc),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  })
);

router.get(
  "/admin/bookings/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return notFound(res, "Booking not found");

    const { items } = await queryBookings({ _id: id }, { page: 1, limit: 1, skip: 0 });
    if (items.length === 0) return notFound(res, "Booking not found");
    return sendData(res, publicDoc(items[0]));
  })
);

router.patch(
  "/admin/bookings/:id/flag",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return notFound(res, "Booking not found");

    const { flagged, reason } = req.body ?? {};
    if (typeof flagged !== "boolean") return badRequest(res, "flagged must be a boolean");

    const updates = { flagged, updatedAt: new Date() };
    if (flagged) {
      if (!isNonEmptyString(reason, 500)) {
        return badRequest(res, "A reason is required when flagging a booking");
      }
      updates.flagReason = reason.trim();
    } else {
      updates.flagReason = null;
    }

    const result = await collections.bookings.updateOne({ _id: id }, { $set: updates });
    if (result.matchedCount === 0) return notFound(res, "Booking not found");

    const updated = await collections.bookings.findOne({ _id: id });
    return sendData(res, publicDoc(updated));
  })
);

/* ============================================================ TRANSACTIONS */

router.get(
  "/admin/transactions",
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = pagination(req, 20);
    const filter = {};

    if (req.query.status) {
      if (!["pending", "paid", "failed", "refunded"].includes(req.query.status)) {
        return badRequest(res, "Invalid status filter");
      }
      filter.status = req.query.status;
    }

    const [total, transactions] = await Promise.all([
      collections.transactions.countDocuments(filter),
      collections.transactions
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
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

/* ============================================================= TESTIMONIALS */

router.get(
  "/admin/testimonials",
  asyncHandler(async (_req, res) => {
    const testimonials = await collections.testimonials
      .find({})
      .sort({ createdAt: -1 })
      .toArray();
    return sendOk(res, { testimonials: testimonials.map(publicDoc) });
  })
);

function readTestimonial(body, { partial = false } = {}) {
  const errors = [];
  const updates = {};

  if (!partial || body.name !== undefined) {
    if (!isNonEmptyString(body.name, 100)) errors.push("name is required");
    else updates.name = body.name.trim();
  }
  if (!partial || body.comment !== undefined) {
    if (!isNonEmptyString(body.comment, 2000)) errors.push("comment is required");
    else updates.comment = body.comment.trim();
  }
  if (body.rating !== undefined) {
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      errors.push("rating must be an integer between 1 and 5");
    } else updates.rating = rating;
  } else if (!partial) {
    updates.rating = 5;
  }
  if (body.role !== undefined) updates.role = String(body.role).slice(0, 100);
  if (body.image !== undefined) updates.image = String(body.image).slice(0, 1000);
  if (body.approved !== undefined) updates.approved = Boolean(body.approved);

  return { errors, updates };
}

router.post(
  "/admin/testimonials",
  asyncHandler(async (req, res) => {
    const { errors, updates } = readTestimonial(req.body ?? {});
    if (errors.length > 0) return badRequest(res, errors.join("; "));

    const testimonial = {
      approved: updates.approved ?? true,
      ...updates,
      createdAt: new Date(),
    };
    const result = await collections.testimonials.insertOne(testimonial);
    return sendData(res, publicDoc({ ...testimonial, _id: result.insertedId }), 201);
  })
);

router.patch(
  "/admin/testimonials/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid testimonial id");

    const testimonial = await collections.testimonials.findOne({ _id: id });
    if (!testimonial) return notFound(res, "Testimonial not found");

    const { errors, updates } = readTestimonial(req.body ?? {}, { partial: true });
    if (errors.length > 0) return badRequest(res, errors.join("; "));
    if (Object.keys(updates).length === 0) {
      return badRequest(res, "No valid fields to update");
    }

    await collections.testimonials.updateOne({ _id: id }, { $set: updates });
    const updated = await collections.testimonials.findOne({ _id: id });
    return sendData(res, publicDoc(updated));
  })
);

router.delete(
  "/admin/testimonials/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return badRequest(res, "Invalid testimonial id");

    const result = await collections.testimonials.deleteOne({ _id: id });
    if (result.deletedCount === 0) return notFound(res, "Testimonial not found");
    return sendOk(res, { deleted: true });
  })
);

export default router;

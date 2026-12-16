/**
 * Public (unauthenticated) endpoints — CONTRACT §6 "Public".
 *
 * Includes Challenge 1: search / category / price filtering, sorting and
 * pagination are all executed inside MongoDB (never filtered client-side).
 *
 * Response shapes:
 *   GET /api/health              -> { success: true, status: "ok" }
 *   GET /api/categories          -> { success: true, categories }
 *   GET /api/packages            -> { success: true, packages, total, page, pages }
 *   GET /api/packages/featured   -> { success: true, packages }
 *   GET /api/packages/:id        -> { success: true, data: <package> }
 *   GET /api/testimonials        -> { success: true, testimonials }
 */
import { Router } from "express";
import { collections } from "../config/db.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendError, sendOk, sendData } from "../utils/response.js";
import { escapeRegex, toNumber, toPositiveInt } from "../utils/validate.js";
import { publicDoc, toObjectId } from "../utils/transform.js";

const router = Router();

/* ------------------------------------------------------------------ health */
router.get("/health", (_req, res) => {
  res.json({ success: true, status: "ok" });
});

/* -------------------------------------------------------------- categories */
router.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    const categories = await collections.categories.find({}).sort({ name: 1 }).toArray();
    return sendOk(res, { categories: categories.map(publicDoc) });
  })
);

/* ---------------------------------------------------------------- packages */

/**
 * Builds the shared filter for public package queries.
 * Only `active` packages published by `active` managers are visible —
 * suspended managers' packages are hidden (CONTRACT §5.7).
 */
async function publicPackageFilter({ search, category, minPrice, maxPrice }) {
  const managers = await collections.user
    .find({ role: "manager", status: "active" }, { projection: { _id: 1 } })
    .toArray();
  const activeManagerIds = managers.map((m) => m._id);

  const filter = { status: "active", managerId: { $in: activeManagerIds } };

  if (search) {
    // Case-insensitive regex search on package name (Challenge 1).
    filter.name = { $regex: escapeRegex(search), $options: "i" };
  }

  if (category) {
    // Category accepts either a slug or an ObjectId.
    const catId = toObjectId(category);
    if (catId) {
      filter.categoryId = catId;
    } else {
      const cat = await collections.categories.findOne({ slug: category });
      if (cat) filter.categoryId = cat._id;
      else filter.categoryId = null; // unknown category → no results
    }
  }

  const price = {};
  const min = toNumber(minPrice);
  const max = toNumber(maxPrice);
  if (min !== null) price.$gte = min;
  if (max !== null) price.$lte = max;
  if (Object.keys(price).length > 0) filter.pricePerPerson = price;

  return filter;
}

function sortSpec(sort) {
  switch (sort) {
    case "price_asc":
      return { pricePerPerson: 1, _id: -1 };
    case "price_desc":
      return { pricePerPerson: -1, _id: -1 };
    case "newest":
    default:
      return { createdAt: -1, _id: -1 };
  }
}

router.get(
  "/packages",
  asyncHandler(async (req, res) => {
    const { search, category, minPrice, maxPrice, sort } = req.query;
    const page = toPositiveInt(req.query.page, 1);
    const limit = toPositiveInt(req.query.limit, 9, { min: 1, max: 50 });

    const filter = await publicPackageFilter({ search, category, minPrice, maxPrice });

    const [total, packages] = await Promise.all([
      collections.packages.countDocuments(filter),
      collections.packages
        .find(filter)
        .sort(sortSpec(sort))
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

/* --------------------------------------------------------------- featured */
router.get(
  "/packages/featured",
  asyncHandler(async (_req, res) => {
    const managers = await collections.user
      .find({ role: "manager", status: "active" }, { projection: { _id: 1 } })
      .toArray();
    const packages = await collections.packages
      .find({
        status: "active",
        featured: true,
        managerId: { $in: managers.map((m) => m._id) },
      })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();

    return sendOk(res, { packages: packages.map(publicDoc) });
  })
);

/* ------------------------------------------------------------- package :id */
router.get(
  "/packages/:id",
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return sendError(res, 404, "Package not found");

    const pkg = await collections.packages.findOne({ _id: id, status: "active" });
    if (!pkg) return sendError(res, 404, "Package not found");

    // Manager / business public info for the details page.
    const managerId = toObjectId(pkg.managerId);
    const manager = managerId
      ? await collections.user.findOne(
          { _id: managerId },
          {
            projection: {
              name: 1,
              image: 1,
              phone: 1,
              businessName: 1,
              businessImage: 1,
              businessDescription: 1,
              status: 1,
            },
          }
        )
      : null;

    // Hide packages of suspended managers from the public.
    if (!manager || manager.status !== "active") {
      return sendError(res, 404, "Package not found");
    }

    const category = pkg.categoryId
      ? await collections.categories.findOne({ _id: pkg.categoryId })
      : null;

    return sendData(res, {
      ...publicDoc(pkg),
      categoryName: pkg.categoryName ?? category?.name ?? null,
      manager: {
        name: manager.name ?? null,
        image: manager.image ?? null,
        phone: manager.phone ?? null,
        businessName: manager.businessName ?? null,
        businessImage: manager.businessImage ?? null,
        businessDescription: manager.businessDescription ?? null,
      },
    });
  })
);

/* ------------------------------------------------------------ testimonials */
router.get(
  "/testimonials",
  asyncHandler(async (_req, res) => {
    // Public visitors only ever see approved testimonials.
    const testimonials = await collections.testimonials
      .find({ approved: true })
      .sort({ createdAt: -1 })
      .toArray();
    return sendOk(res, { testimonials: testimonials.map(publicDoc) });
  })
);

export default router;

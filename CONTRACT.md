# CaterPro Server — Technical Contract (authoritative spec)

Express + MongoDB API for the CaterPro platform. The client (Next.js) consumes this API.
Read this file fully before writing any code. The assignment spec is `../client/explore-my-client-cater-pro-app/README.md`.

## 1. Tech stack & conventions

- Node.js 24, **ESM** (`"type": "module"` in package.json).
- **Express v4** (NOT v5 — BetterAuth mounts at `app.all("/api/auth/*", ...)`).
- **MongoDB via the native `mongodb` driver only** (NO mongoose). BetterAuth's `mongodbAdapter` needs the raw driver; use the same client for app collections.
- **BetterAuth** (`better-auth`) with `mongodbAdapter`, plugins: `jwt()` from `better-auth/plugins`, plus social Google provider. Mounted with `toNodeHandler` from `better-auth/node`.
- **jose** for JWT verification (JWKS from the BetterAuth instance, in-process).
- `cors` (credentials: true, origin from env), `dotenv`, `express.json()`.
- No TypeScript. Plain JS, `async/await`, try/catch with a consistent error shape:
  `{ success: false, message: "..." }` and `{ success: true, data: ... }` (lists may return `{ success: true, packages, total, page, pages }` — flat fields are fine, be consistent per route and document in code comments).
- All money in **BDT**, integers.

## 2. Environment variables (`.env.example` must list all)

```
PORT=5000
NODE_ENV=development
MONGODB_URI=mongodb://127.0.0.1:27017/caterpro
BETTER_AUTH_SECRET=<random 32+ chars>
BETTER_AUTH_URL=http://localhost:5000        # BASE_URL of this server
CLIENT_URL=http://localhost:3000             # allowed CORS origin + OAuth redirect target
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.5-flash
PAYMENT_MODE=auto                            # auto | sslcommerz | demo
SSLC_STORE_ID=
SSLC_STORE_PASSWORD=
SSLC_SANDBOX=true
```

## 3. Auth architecture (Challenge 2)

- BetterAuth mounted at `/api/auth/*` **before** `express.json()` (required by toNodeHandler).
- `betterAuth({ baseURL: process.env.BETTER_AUTH_URL, secret, database: mongodbAdapter(client), plugins: [jwt({ jwt: { expirationTime: "7d", definePayload: ({user}) => ({ id: user.id, email: user.email, name: user.name, image: user.image, role: user.role }) } })], socialProviders: { google: { clientId, clientSecret } }, user: { additionalFields: { role: { defaultValue: "customer", input: false }, phone: { input: false }, address: { input: false }, businessName: { input: false }, businessDescription: { input: false }, businessImage: { input: false }, managerRequest: { input: false }, status: { defaultValue: "active", input: false } } }, session: { expiresIn: 60*60*24*30, updateAge: 60*60*24 } })`
  - `role: input:false` so users CANNOT self-assign roles at signup (README security requirement).
  - Google callback URL: `${BETTER_AUTH_URL}/api/auth/callback/google`.
- Client obtains a JWT via `authClient.token()` (GET `/api/auth/token`, requires session cookie) and sends `Authorization: Bearer <jwt>` on every app API call.
- **Express middleware `requireAuth`**: extract Bearer token → verify with `jose` `createRemoteJWKSet(new URL(`${BETTER_AUTH_URL}/api/auth/jwks`))` (cache JWKS; on `kid` mismatch refetch), `jwtVerify` with `issuer: BETTER_AUTH_URL, audience: BETTER_AUTH_URL`. Payload has `id`. Then load the user fresh from DB (`user` collection) → attach `req.user = { id, email, name, image, role, status, ... }`. Fresh DB read ensures role/status changes take effect immediately. If user missing or `status === "suspended"` → 403.
  - Cache the remote JWKS but refetch when verification fails with unknown kid.
- **`requireRole(...roles)`** middleware factory → 403 `{ success:false, message:"Forbidden" }`.
- Optional auth helper `optionalAuth` where noted.

## 4. Collections & data models

BetterAuth manages: `user`, `session`, `account`, `verification`, `jwks`.

App collections (create indexes where noted):

### categories
`{ _id, name, slug (unique), description, image, createdAt }`

### packages
`{ _id, name, slug?, description, categoryId, categoryName, image, pricePerPerson, minGuests, additionalInfo, menuItems: [{ _id, name, image?, description, foodCategory }], managerId, managerName, businessName, status: "active"|"archived"|"hidden", featured: boolean, createdAt, updatedAt }`
- index: `{ status: 1, featured: -1 }`, `{ managerId: 1 }`, text index on `name`.

### bookings
`{ _id, customerId, customerName, customerEmail, customerPhone, packageId, packageSnapshot: { name, image, pricePerPerson, categoryName, menuItems, minGuests }, managerId, managerName, eventType, eventDate (ISO string), location, guests, totalAmount, specialInstructions, status, paymentStatus, paymentId?, statusHistory: [{ status, at, byUserId, byName, note? }], flagged: boolean, flagReason?, createdAt, updatedAt }`
- `status`: `pending | confirmed | rejected | cancelled | preparation | in_progress | completed`
- `paymentStatus`: `unpaid | paid | failed | refunded`
- index: `{ customerId: 1 }`, `{ managerId: 1 }`, `{ status: 1 }`, `{ eventDate: 1 }`

### transactions
`{ _id, txnId (unique string), bookingId, customerId, customerName, managerId, amount, currency: "BDT", method ("sslcommerz"|"demo"), gateway, status: "pending|paid|failed|refunded", gatewayPayload?, createdAt, paidAt? }`
- index: `{ txnId: 1 }` unique, `{ bookingId: 1 }`, `{ customerId: 1 }`, `{ managerId: 1 }`

### testimonials
`{ _id, name, role?, image?, rating (1-5), comment, approved: boolean, createdAt }`

## 5. Business rules (must be enforced SERVER-SIDE)

1. **Total amount**: `totalAmount = package.pricePerPerson * guests`, computed only on the server from DB values. Never trust client-provided amounts.
2. Booking creation validation: `eventDate` must be a future date (>= tomorrow), `guests >= package.minGuests`, required fields present, package must be `status === "active"`. Duplicate pending booking for same customer+package+date → reject.
3. Booking status workflow (enforce transitions):
   - `pending` --accept--> `confirmed` | --reject--> `rejected`
   - `confirmed` --> `preparation` --> `in_progress` --> `completed` (only forward, one step at a time, only the booking's manager)
   - `pending` --customer--> `cancelled`
   - Terminal: `rejected`, `cancelled`, `completed`.
4. **Payment**: only when `status === "completed"` AND `paymentStatus === "unpaid"`. Managers can NEVER set paymentStatus. Only the validate/IPN flow (server-side gateway verification) can set `paid`. One successful payment per booking (idempotent: if already paid, validation returns success without double-updating; create unique index on transactions.bookingId for paid ones via application check).
5. RBAC:
   - `customer`: create/view/cancel own bookings, own profile, own payments/stats.
   - `manager`: CRUD own packages only (ownership checks on every op), view/accept/reject/status-update bookings **on their own packages only**, own payments/stats. Cannot change package price per booking. Cannot mark paid.
   - `admin`: everything platform-wide (users, roles, categories, all packages incl. hide/remove, all bookings, all transactions, stats). Admin cannot edit prices either (visibility/removal only, plus generic update endpoint allowed per README "Update package information if necessary").
6. Only admins may set `role` to `manager`/`admin` (`PATCH /api/admin/users/:id/role`). Self-promotion endpoints are forbidden.
7. Suspended managers (`status: "suspended"`) cannot authenticate into manager APIs; their packages are hidden from public listing.

## 6. Endpoint list

All app endpoints (except health/public) require `Authorization: Bearer <jwt>`.

### Public
- `GET /api/health` → `{ success: true, status: "ok" }`
- `GET /api/categories` → all categories
- `GET /api/packages?search=&category=&minPrice=&maxPrice=&sort=price_asc|price_desc|newest&page=1&limit=9` → `{ success, packages, total, page, pages }` — only `status:"active"`, only managers `status:"active"`. Search = case-insensitive regex on name; category = slug or categoryId; **query runs in MongoDB (backend filtering/sorting/pagination — Challenge 1)**.
- `GET /api/packages/featured` → up to 6 `featured && active`
- `GET /api/packages/:id` → full package incl. menuItems + manager public info (businessName, businessImage, managerName, phone)
- `GET /api/testimonials?approved=true` → testimonials (public sees only approved)

### Auth: BetterAuth native endpoints under `/api/auth/*` (`sign-up/email`, `sign-in/email`, `sign-in/social`, `callback/google`, `get-session`, `token`, `jwks`, `sign-out`, `change-password`).

### Profile (any authenticated role)
- `GET /api/profile` → `req.user` (fresh from DB, minus internals)
- `PATCH /api/profile` → update `name, phone, address, image` (all roles) + `businessName, businessDescription, businessImage` (managers only) → returns updated user
- `PATCH /api/profile/password` → proxies BetterAuth `auth.api.changePassword` (requires currentPassword, newPassword; validate min 8 chars)

### Customer
- `POST /api/bookings` body: `{ packageId, eventType, eventDate, location, guests, specialInstructions, customerPhone? }` → validates, computes total, snapshot package → created booking
- `GET /api/bookings/me?status=&page=` → own bookings (newest first)
- `GET /api/bookings/:id` → owner, booking's manager, or admin
- `PATCH /api/bookings/:id/cancel` → owner + `pending` only
- `GET /api/customer/stats` → aggregation pipeline: `{ totalBookings, pending, confirmed, completed, totalPaid, statusDistribution: [...], recentBookings: [top5] }`
- `GET /api/payments/me` → own transactions (newest first)

### Payments
- `POST /api/payments/:bookingId/initiate` (customer, own booking, completed+unpaid) → creates `pending` transaction with unique `txnId` (`CP-<timestamp>-<rand>`), then:
  - if `PAYMENT_MODE=demo` OR (`auto` and no `SSLC_STORE_ID`): create demo transaction, return `{ success, mode:"demo", gatewayUrl: ${CLIENT_URL}/payment/demo/${txnId} }`
  - else SSLCommerz session API (`https://sandbox.sslcommerz.com/gwprocess/v4/api.php` or `securepay.sslcommerz.com` if `SSLC_SANDBOX=false`): POST form-encoded `{ store_id, store_passwd, total_amount, currency:"BDT", tran_id, success_url: ${CLIENT_URL}/payment/success?txn=..., fail_url: ${CLIENT_URL}/payment/fail?..., cancel_url: ${CLIENT_URL}/payment/cancel?..., cus_name, cus_email, cus_add1, cus_phone, shipping_method:"NO", product_name:"CaterPro Booking", product_category:"Catering", value_a: bookingId, value_b: customerId }` → return `{ success, mode:"sslcommerz", gatewayUrl: GatewayPageURL }`
- `POST /api/payments/validate` body `{ txn, val_id? }` (or `val_id` from IPN) → **server-side verification**: for sslcommerz call `https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php?val_id=...&store_id=...&store_passwd=...&format=json` (fetch), require `status === "VALID"` (or `VALIDATED`) and `tran_id` match; for demo mode require `mode:"demo"` transaction and `PAYMENT_MODE` allows it → set transaction `paid`, `paidAt`, booking `paymentStatus:"paid"`, `paymentId` → `{ success, booking }`. Idempotent. On gateway error → transaction `failed` + booking `paymentStatus:"failed"`? (only if booking still unpaid; customer may retry → allow new transaction).
- `POST /api/payments/ipn` → SSLCommerz IPN payload, same validation logic (raw body parser for this route or use express.json).
- `GET /api/payments/txn/:txnId` → status for client polling (owner/admin/manager-of-booking).

### Manager (role `manager`)
- `GET /api/manager/stats` → aggregation: `{ totalPackages, totalRequests, confirmed, completed, totalRevenue (paid sum), revenueReceived, successfulTransactions, awaitingPayment (completed && unpaid count+list), statusDistribution, monthlyRevenue: [{month, total}], popularPackages: [{name, bookings}] }`
- `POST /api/manager/packages` → create (managerId from req.user; `businessName` copied from user)
- `GET /api/manager/packages?search=&page=` → own packages (any status)
- `PUT /api/manager/packages/:id` → own only; menuItems replaced as a whole array (each item gets `_id` if missing)
- `DELETE /api/manager/packages/:id` → own only; **if bookings reference it → soft delete (`status:"archived"`) instead of hard delete**, return `{ success, softDeleted: true }`; else hard delete
- `GET /api/manager/bookings?status=` → bookings for own packages (include customer info + package snapshot). Default view shows `pending` requests first.
- `PATCH /api/manager/bookings/:id/accept` | `/reject` (reject may take reason) → pending only
- `PATCH /api/manager/bookings/:id/status` body `{ status, note? }` → enforce forward-only workflow above; setting `completed` flips nothing about payment (stays `unpaid`)
- `GET /api/manager/payments` → transactions for own bookings + computed `{ totalReceived, pendingCount, awaitingPayment: [...] }`
- `GET /api/manager/customers` → distinct customers who booked (name, email, phone, bookings count) — nice-to-have for dashboard

### Admin (role `admin`)
- `GET /api/admin/stats` → aggregation: `{ totalCustomers, totalManagers, totalPackages, totalBookings, completedEvents, totalRevenue, statusDistribution, monthlyRevenue, popularPackages, pendingManagerRequests, awaitingPaymentCount }`
- `GET /api/admin/managers` → all users with `role === "manager"` (+ pending requests `managerRequest:"pending"` users) with per-manager package/booking counts (aggregation)
- `POST /api/admin/managers` body `{ email, name, password }` → creates an approved manager account directly (admin authorization flow)
- `PATCH /api/admin/managers/:id` body `{ status: "active"|"suspended" }` (and/or `{ approve: true }` to approve a pending managerRequest → role becomes `manager`)
- `GET /api/admin/customers?search=` → `role === "customer"` users (search name/email), plus counts
- `PATCH /api/admin/users/:id/role` body `{ role: "customer"|"manager"|"admin" }` → validates; if promoting to manager, ensure business fields sane; cannot change own role / cannot demote last admin
- `GET /api/admin/users/:id` → full user + their packages/bookings summary
- `GET /api/admin/packages?search=&category=&status=` → all packages
- `PATCH /api/admin/packages/:id` → update fields incl. `featured`, `status: "active"|"hidden"` (visibility)
- `DELETE /api/admin/packages/:id` → same soft-delete rule as manager
- Categories CRUD: `GET /api/admin/categories`, `POST /api/admin/categories`, `PUT /api/admin/categories/:id`, `DELETE /api/admin/categories/:id` (block delete if packages reference it → 409 with message)
- `GET /api/admin/bookings?search=&status=&paymentStatus=&managerId=&from=&to=&page=` → all bookings (join customer+manager names), backend filtering
- `GET /api/admin/bookings/:id` → full detail
- `PATCH /api/admin/bookings/:id/flag` body `{ flagged, reason }`
- `GET /api/admin/transactions?status=&page=` → all transactions
- Testimonials admin: `GET /api/admin/testimonials`, `POST /api/admin/testimonials`, `PATCH /api/admin/testimonials/:id` (approve), `DELETE /api/admin/testimonials/:id`

### AI (Challenge: AI Integration)
- `POST /api/ai/assistant` body `{ message, history?: [{role, content}] }` (auth optional — allow any authenticated or public? README says customers use it → **allow public** but throttle lightly) →
  1. Load active packages (name, pricePerPerson, minGuests, categoryName, description, top menu items, featured) from DB.
  2. Build system prompt: "You are CaterPro Assistant... Recommend ONLY from this JSON list of packages; never invent prices, availability, or menu items; explain booking flow (request → manager confirms → service → pay after completion) and payment rules; be concise; prices in BDT."
  3. Call Gemini `POST https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}` with `contents` (history + message), `systemInstruction`. `generationConfig: { temperature: 0.6, maxOutputTokens: 800 }`.
  4. Return `{ success, reply }`.
  5. On missing key or gateway error → **graceful fallback**: rule-based reply built from the same real package data (e.g., match budget/guest count → suggest cheapest fitting packages) — never invent data. Return `{ success, reply, fallback: true }`.

## 7. CORS

`cors({ origin: [CLIENT_URL, process.env.ALLOWED_ORIGINS?.split(",")].flat().filter(Boolean), credentials: true, methods: ["GET","POST","PUT","PATCH","DELETE","OPTIONS"] })`. The Next.js client also proxies `/api/*` through rewrites (same-origin), so CORS must simply not break either path. Handle preflight. Also expose `GET /api/health` unauthenticated for uptime checks.

## 8. Seed script (`npm run seed` → `src/seed.js`)

Idempotent (checks existing data). Creates:
1. Admin: `admin@caterpro.com` / `Admin@123` (role `admin`)
2. Manager: `manager@caterpro.com` / `Manager@123` (role `manager`, business "Spice Route Caterers", active)
3. Customer: `customer@caterpro.com` / `Customer@123`
4. 5 categories (Wedding, Corporate, Birthday, Outdoor, Family Gathering) with Unsplash image URLs.
5. 9 packages across categories/2 managers (second manager `manager2@caterpro.com` / `Manager@123`), each with 4–8 menu items (name, description, foodCategory, image), realistic BDT prices (e.g., 450–1500/person), minGuests 20–100, 3 featured.
6. ~8 bookings in mixed statuses (incl. 2 completed+unpaid, 2 paid with transactions) and matching transactions.
7. 4 approved testimonials.
Log a summary of credentials at the end.

## 9. Repository requirements (grading)

- **12+ meaningful git commits** with descriptive messages (init → deps → db/auth → middleware → routes in logical groups → seed → readme).
- `README.md`: project name, purpose, live URL placeholder, key features, npm packages, env setup, how to run, API overview, test credentials.
- `.env.example` committed; `.env` git-ignored. Server must run in production without CORS/404/504 issues: production `NODE_ENV`, trust proxy, graceful errors (404 handler for unknown API routes → JSON, global error handler).
- Verify: `node --check` every file (or a quick smoke run with `MONGODB_URI` pointing to a locally started MongoDB if available; if no MongoDB is available, at minimum ensure the server starts, logs a clear DB error, and `npm run build`-equivalent syntax passes on all files).

## 10. Folder structure

```
server/
  package.json  .env.example  .gitignore  README.md
  src/
    index.js            # entry: express app wiring, listen, error handlers
    config/env.js       # loads + validates env vars (fail fast with clear message)
    config/db.js        # mongodb client connect/exports db/collections
    auth/betterauth.js  # betterAuth instance (adapter, jwt plugin, google)
    middleware/auth.js  # requireAuth, requireRole, optionalAuth (jose + JWKS)
    middleware/error.js # notFound + global error handler
    routes/index.js     # mounts all routers
    routes/public.js    # health, categories, packages (list/featured/:id), testimonials
    routes/profile.js
    routes/bookings.js  # customer booking endpoints
    routes/payments.js
    routes/manager.js   # manager packages/bookings/payments/stats
    routes/admin.js
    routes/ai.js
    utils/asyncHandler.js  validate.js  response.js  transform.js (ObjectId helpers)
    seed.js
```

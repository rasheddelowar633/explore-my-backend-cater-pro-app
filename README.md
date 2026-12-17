# CaterPro — Catering Service Management Platform

**Live Site:** _https://caterpro-client.vercel.app_ *(deploy — update this link)*
**Server Repository:** _https://github.com/delowar63/caterpro-server_ *(update this link)*
**Client Repository:** _https://github.com/delowar63/caterpro-client_ *(update this link)*

---

## 📖 Purpose

Booking catering for weddings, birthdays, corporate meetings and family gatherings usually means contacting multiple catering businesses to compare packages, menus, prices and availability. **CaterPro** solves this with one centralized platform where customers can explore catering packages, submit event requests and pay securely **after** the service is delivered — while catering businesses manage packages, menus, requests, events and payments from a dedicated dashboard.

### Three stakeholders

| Role | What they do |
|------|--------------|
| **Customer** | Explore packages, submit booking requests, track event progress, pay after completion, review service |
| **Catering Manager** | Create packages with menus, accept/reject requests, update event progress (Preparation → In Progress → Completed), view revenue |
| **Admin** | Manage managers, customers, categories, all packages, all bookings and all platform transactions |

### Booking & payment flow

1. Customer selects a package and submits an event request (date, location, guest count).
2. Backend calculates the **total = fixed price per person × guests** (never trusted from the client).
3. Catering Manager accepts or rejects the request → booking becomes **Confirmed** (no payment yet).
4. Manager delivers the service and marks the event **Completed**.
5. Customer pays the full amount through the integrated gateway; the backend verifies the payment server-side and marks it **Paid**.

---

## ✨ Key Features

### Public site
- Professional landing page: hero, featured packages, how-it-works, categories, benefits, testimonials, partner CTA (Framer Motion animations)
- **All Packages** page with backend search, category & price-range filters, price sorting and pagination
- Package details with complete menu (grouped by food category) and catering business info
- **CaterPro Assistant** — AI chatbot (Gemini) that recommends real packages based on event type, guest count and budget, and answers booking/payment FAQs
- Responsive navbar with auth-aware profile dropdown, full footer with newsletter UI, custom 404 / error / unauthorized pages

### Authentication & authorization
- **BetterAuth** with MongoDB adapter, email/password + **Google social login**
- **JWT** (BetterAuth JWT plugin) verified on the Express backend with JWKS
- Role-based access control: `admin`, `manager`, `customer` — users cannot self-assign roles; managers are authorized by the admin
- Sessions survive page refreshes; private routes never bounce logged-in users back to login

### Customer dashboard
- Overview stats, explore packages, my bookings with status/payment badges
- Booking details with progress stepper, included menu items, cancel-while-pending
- **Pay-after-service**: payment unlocked only when the manager marks the event Completed
- Payment history and profile/password management

### Catering manager dashboard
- Revenue & operations analytics (recharts), awaiting-payment tracking
- Full package CRUD **with an inline menu-item editor** (no separate menu page)
- Booking requests: accept/reject with details view (fixed package price, no negotiation)
- Confirmed events workflow: Confirmed → Preparation → In Progress → Completed
- Payment overview (read-only — managers can never mark bookings as paid)

### Admin dashboard
- Platform-wide statistics and charts
- Manage catering managers (add/authorize, activate/suspend, details)
- Manage customers (search, role changes, profile view)
- Manage all packages (search/filter, edit, hide, remove), categories CRUD
- Manage all bookings (multi-filter search, flag reported issues) and monitor all transactions

### Engineering
- Next.js 16 (App Router) + Tailwind CSS 4 design system with a unique terracotta/herb identity
- Express.js REST API with MongoDB aggregation pipelines for all dashboard statistics
- Server-side validation, ownership checks and RBAC middleware on every protected endpoint
- Loading skeletons, empty states, error states, toast notifications and confirmation dialogs throughout
- Environment variables for all secrets (`.env.example` provided on both repos)

---

## 🛠 Tech Stack

**Frontend:** Next.js 16 (App Router), React 19, Tailwind CSS 4, Framer Motion, Recharts, Lucide icons, Sonner toasts
**Backend:** Node.js, Express 4, MongoDB (native driver), BetterAuth (MongoDB adapter + JWT plugin), jose (JWKS verification)
**Payments:** SSLCommerz (sandbox) with server-side validation + IPN — plus a documented demo mode
**AI:** Google Gemini API (key secured on the backend)

### npm packages used (client)
`next`, `react`, `react-dom`, `tailwindcss`, `framer-motion`, `lucide-react`, `sonner`, `recharts`, `better-auth`

### npm packages used (server)
`express`, `cors`, `dotenv`, `mongodb`, `better-auth`, `jose`

---

## 🚀 Getting Started

### Prerequisites
- Node.js 20.9+ and npm
- MongoDB (local or Atlas)

### 1. Server

```bash
cd server
npm install
cp .env.example .env      # fill in MONGODB_URI, BETTER_AUTH_SECRET, etc.
npm run seed              # creates demo admin/manager/customer + packages
npm run dev               # http://localhost:5000
```

### 2. Client

```bash
cd client
npm install
cp .env.example .env.local # BACKEND_URL=http://localhost:5000
npm run dev                 # http://localhost:3000
```

### Test credentials (after seeding)

| Role | Email | Password |
|------|-------|----------|
| Admin | admin@caterpro.com | Admin@123 |
| Manager | manager@caterpro.com | Manager@123 |
| Customer | customer@caterpro.com | Customer@123 |

### Environment variables

**Client** (`.env.local`): `NEXT_PUBLIC_API_URL` (empty = same-origin proxy), `BACKEND_URL`, `NEXT_PUBLIC_SITE_URL`
**Server** (`.env`): `PORT`, `MONGODB_URI`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CLIENT_URL`, `GOOGLE_CLIENT_ID/SECRET`, `GEMINI_API_KEY`, `PAYMENT_MODE`, `SSLC_STORE_ID`, `SSLC_STORE_PASSWORD`

> The client proxies `/api/*` to the backend through Next.js rewrites, so the site works without CORS issues in any deployment; the server also enables CORS for direct API access.

---

## 📁 Project Structure

```
client/                  # Next.js app
  src/app/(public)/      # Home, packages, about, contact, auth, payment pages
  src/app/dashboard/     # Customer / Manager / Admin dashboards
  src/components/        # Navbar, footer, UI kit, dashboard shell, AI assistant
  src/context/           # Auth provider (session + JWT lifecycle)
  src/lib/               # API client, BetterAuth client, utilities

server/                  # Express API
  src/auth/              # BetterAuth instance (MongoDB adapter + JWT plugin)
  src/middleware/        # JWT verification (JWKS) + role-based authorization
  src/routes/            # public, profile, bookings, payments, manager, admin, ai
  src/seed.js            # demo data seeder


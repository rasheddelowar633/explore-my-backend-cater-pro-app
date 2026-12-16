/**
 * AI Catering Assistant (Challenge: AI Integration) — CONTRACT §6 "AI".
 *
 * POST /api/ai/assistant  { message, history?: [{role, content}] }
 *   1. loads the real, currently active packages from MongoDB;
 *   2. builds a grounded system prompt (never invent prices/menus);
 *   3. calls the Gemini REST API with the server-held key;
 *   4. on a missing key or gateway error, falls back to a rule-based reply
 *      built from the same real package data (`fallback: true`).
 *
 * Public endpoint (the assistant helps guests before they sign in) with a
 * lightweight per-IP throttle to keep costs bounded.
 */
import { Router } from "express";
import { env } from "../config/env.js";
import { collections } from "../config/db.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { badRequest, sendError, sendOk } from "../utils/response.js";
import { isNonEmptyString } from "../utils/validate.js";

const router = Router();

/* ------------------------------------------------------- rate limiting */
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20; // per IP per minute
/** @type {Map<string, number[]>} */
const hits = new Map();

function rateLimit(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    return sendError(res, 429, "Too many messages — please wait a moment and try again");
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 10_000) hits.clear(); // safety valve
  return next();
}

/* --------------------------------------------------------- package data */

/** Compact snapshot of every bookable package for prompting + fallback. */
async function loadActivePackages() {
  const packages = await collections.packages
    .find(
      { status: "active" },
      {
        projection: {
          name: 1,
          description: 1,
          pricePerPerson: 1,
          minGuests: 1,
          categoryName: 1,
          featured: 1,
          menuItems: 1,
        },
      }
    )
    .sort({ featured: -1, pricePerPerson: 1 })
    .limit(40)
    .toArray();

  return packages.map((p) => ({
    name: p.name,
    category: p.categoryName ?? "Catering",
    pricePerPerson: p.pricePerPerson,
    minGuests: p.minGuests,
    featured: Boolean(p.featured),
    description: String(p.description ?? "").slice(0, 160),
    topItems: (Array.isArray(p.menuItems) ? p.menuItems : [])
      .slice(0, 5)
      .map((i) => i.name),
  }));
}

const SYSTEM_PROMPT = `You are CaterPro Assistant, the helpful chat assistant of CaterPro, a catering service platform in Bangladesh.
Rules you MUST follow:
- Recommend ONLY from this JSON list of packages. Never invent packages, prices, availability, or menu items.
- All prices are in BDT (Bangladeshi Taka) per person; the booking total = price per person x guest count.
- If asked about something not covered by the data, say so honestly and suggest contacting support.
- Explain the booking flow: customer submits a request -> catering manager confirms or rejects -> the event is prepared and delivered -> the manager marks it Completed -> only then the customer pays the full amount online.
- Payment rules: payment is only possible after the booking is Completed; amounts are fixed (no negotiation or partial payment); payments are verified server-side.
- Be concise, friendly, and use short paragraphs or bullet points.`;

/* ------------------------------------------------------ Gemini invocation */

async function callGemini(systemPrompt, contents) {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(env.GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: { temperature: 0.6, maxOutputTokens: 800 },
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Gemini responded with HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  const data = await response.json();
  const reply = data?.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("")
    .trim();

  if (!reply) throw new Error("Gemini returned an empty response");
  return reply;
}

/* ------------------------------------------------------- rule fallback */

/**
 * Deterministic fallback reply grounded in the same live package data —
 * used when GEMINI_API_KEY is missing or the API call fails.
 */
function fallbackReply(message, packages) {
  const text = message.toLowerCase();

  if (packages.length === 0) {
    return "We don't have any active catering packages listed right now — please check back soon or contact our support team.";
  }

  // Budget detection: "40,000 bdt", "40000 taka", "budget of 40000"
  const budgetMatch = text.match(/(\d[\d,\s]*)\s*(?:bdt|taka|tk|৳)/i) ||
    text.match(/budget(?:\s+is)?\s*[:\-]?\s*(\d[\d,\s]*)/i);
  const budget = budgetMatch
    ? Number(budgetMatch[1].replace(/[,\s]/g, ""))
    : null;

  // Guest count detection: "80 guests", "for 80 people"
  const guestMatch =
    text.match(/(\d+)\s*(?:guests?|people|persons?|pax)/i) ||
    text.match(/(?:for|around|about)\s+(\d+)/i);
  const guests = guestMatch ? Number(guestMatch[1]) : null;

  const categoryKeywords = [
    ["wedding", /wedding|marriage|বিয়ে/i],
    ["corporate", /corporate|office|company|business|seminar/i],
    ["birthday", /birthday|জন্মদিন/i],
    ["outdoor", /outdoor|picnic|garden|rooftop/i],
    ["family", /family|reunion|get-together/i],
  ];
  const wantedCategory = categoryKeywords.find(([, rx]) => rx.test(text))?.[0];

  let candidates = [...packages];
  if (wantedCategory) {
    const filtered = candidates.filter((p) =>
      p.category.toLowerCase().includes(wantedCategory)
    );
    if (filtered.length > 0) candidates = filtered;
  }

  // Packages affordable for the budget (guests known → total cost check).
  if (budget && guests) {
    const affordable = candidates.filter((p) => p.pricePerPerson * guests <= budget);
    if (affordable.length > 0) candidates = affordable;
  } else if (budget) {
    const perPersonMax = budget / (guests ?? 50);
    const affordable = candidates.filter((p) => p.pricePerPerson <= perPersonMax);
    if (affordable.length > 0) candidates = affordable;
  }

  if (guests) {
    const suitable = candidates.filter((p) => p.minGuests <= guests);
    if (suitable.length > 0) candidates = suitable;
  }

  candidates.sort((a, b) => a.pricePerPerson - b.pricePerPerson);
  const picks = candidates.slice(0, 3);

  const lines = [];
  lines.push("Here are catering packages that match your requirements:\n");
  for (const p of picks) {
    const total =
      guests ? ` — about ${(p.pricePerPerson * guests).toLocaleString()} BDT for ${guests} guests` : "";
    lines.push(
      `• ${p.name} (${p.category}): ${p.pricePerPerson} BDT per person, minimum ${p.minGuests} guests${total}.` +
        (p.topItems.length ? ` Includes ${p.topItems.slice(0, 3).join(", ")}.` : "")
    );
  }
  lines.push(
    "\nTo book: pick a package, submit your event details, and the catering manager will confirm the request. " +
      "You pay the full amount online only after the event is marked Completed."
  );
  lines.push(
    "\n(I'm the offline assistant right now — for exact availability, please send a booking request.)"
  );
  return lines.join("\n");
}

/* --------------------------------------------------------------- route */

router.post(
  "/ai/assistant",
  rateLimit,
  asyncHandler(async (req, res) => {
    const { message, history } = req.body ?? {};

    if (!isNonEmptyString(message, 4000)) {
      return badRequest(res, "message is required (max 4000 characters)");
    }
    if (history !== undefined && !Array.isArray(history)) {
      return badRequest(res, "history must be an array of { role, content }");
    }

    // 1. Real package data — the only source of recommendations.
    const packages = await loadActivePackages();
    const packageJson = JSON.stringify(packages, null, 0);

    // 2. Grounded prompt.
    const systemPrompt = `${SYSTEM_PROMPT}\n\nAvailable packages (JSON):\n${packageJson}`;

    // 3. Conversation history + current message for Gemini.
    const contents = [];
    if (Array.isArray(history)) {
      for (const turn of history.slice(-10)) {
        if (!turn || typeof turn.content !== "string") continue;
        if (turn.role !== "user" && turn.role !== "assistant") continue;
        contents.push({ role: turn.role, parts: [{ text: turn.content.slice(0, 4000) }] });
      }
    }
    contents.push({ role: "user", parts: [{ text: message }] });

    if (!env.GEMINI_API_KEY) {
      // 5. Graceful fallback when no key is configured.
      return sendOk(res, { reply: fallbackReply(message, packages), fallback: true });
    }

    try {
      const reply = await callGemini(systemPrompt, contents);
      return sendOk(res, { reply, fallback: false });
    } catch (err) {
      console.error("[ai] Gemini error:", err.message);
      return sendOk(res, { reply: fallbackReply(message, packages), fallback: true });
    }
  })
);

export default router;

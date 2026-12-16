/**
 * BetterAuth instance (CONTRACT §3).
 *
 * - mongodbAdapter on the shared native MongoClient (no mongoose).
 * - jwt() plugin: mints 7d bearer tokens with the user's role in the payload,
 *   exposes GET /api/auth/token and GET /api/auth/jwks.
 * - `role: input:false` on additionalFields prevents users from
 *   self-assigning manager/admin roles at sign-up (README security rule).
 *
 * Mounted in src/index.js with toNodeHandler BEFORE express.json().
 */
import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { jwt } from "better-auth/plugins";
import { getClient } from "../config/db.js";
import { env } from "./env.js";

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: mongodbAdapter(getClient()),
  plugins: [
    jwt({
      jwt: {
        expirationTime: "7d",
        definePayload: ({ user }) => ({
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
          role: user.role,
        }),
      },
    }),
  ],
  socialProviders: {
    google: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    },
  },
  user: {
    additionalFields: {
      role: { defaultValue: "customer", input: false },
      phone: { input: false },
      address: { input: false },
      businessName: { input: false },
      businessDescription: { input: false },
      businessImage: { input: false },
      managerRequest: { input: false },
      status: { defaultValue: "active", input: false },
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30, // 30 days cookie session
    updateAge: 60 * 60 * 24,
  },
});

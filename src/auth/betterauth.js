/**
 * BetterAuth instance (CONTRACT Â§3).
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
import { env } from "../config/env.js";

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,

  // Pass MongoDB Db instance, not MongoClient.
  // Uses the same shared MongoClient.
  database: mongodbAdapter(getClient().db()),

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

  // Browser requests arrive with the CLIENT's origin (the Next.js app proxies
  // /api/* to us), so the client origin must be trusted for BetterAuth's
  // CSRF/origin checks â€” otherwise sign-in with a session cookie 403s.
  trustedOrigins: [
    env.AUTH_ORIGIN,
    env.CLIENT_URL,
    ...(Array.isArray(env.EXTRA_TRUSTED_ORIGINS) ? env.EXTRA_TRUSTED_ORIGINS : []),
  ],

  // Email/password sign-in + sign-up (README: email/password + Google login).
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
  },

  // Google is only registered when credentials exist â€” otherwise BetterAuth
  // warns at boot and the button would hit an unconfigured provider.
  ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? {
        socialProviders: {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
          },
        },
      }
    : {}),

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
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
});



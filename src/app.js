import express from "express";
import { connectDB } from "./config/db.js";
import { createApp } from "./index.js";

// Connect MongoDB before handling requests.
await connectDB();

// Export Express app for Vercel.
const app = createApp();

export default app;

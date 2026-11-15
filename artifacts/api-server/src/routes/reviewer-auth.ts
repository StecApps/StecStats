import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type IRouter } from "express";
import { clerkClient } from "@clerk/express";
import { logger } from "../lib/logger";

export const GOOGLE_PLAY_REVIEWER_EMAIL = "googlereviewer@stecstats.com";
const FAILURE_LIMIT = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const TOKEN_LIFETIME_SECONDS = 5 * 60;

type FailureState = { count: number; lockedUntil: number };
const failedAttempts = new Map<string, FailureState>();

function sameSecret(candidate: string, expected: string): boolean {
  const candidateDigest = createHash("sha256").update(candidate, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}

function getFailureState(key: string, now: number): FailureState | undefined {
  const state = failedAttempts.get(key);
  if (!state) return undefined;
  if (state.lockedUntil <= now) {
    failedAttempts.delete(key);
    return undefined;
  }
  return state;
}

const router: IRouter = Router();

router.post("/auth/google-play-reviewer", async (req, res) => {
  const configuredPassword = process.env.REVIEWER_PASSWORD;
  if (!configuredPassword) {
    res.status(503).json({ error: "Reviewer sign-in is not configured." });
    return;
  }

  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!email || email.length > 320 || !password || password.length > 1024) {
    res.status(401).json({ error: "Invalid reviewer credentials." });
    return;
  }

  const key = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const previous = getFailureState(key, now);
  if (previous && previous.count >= FAILURE_LIMIT) {
    res.setHeader("Retry-After", String(Math.ceil((previous.lockedUntil - now) / 1000)));
    res.status(429).json({ error: "Too many attempts. Please try again later." });
    return;
  }

  const matches =
    email === GOOGLE_PLAY_REVIEWER_EMAIL &&
    sameSecret(password, configuredPassword);
  if (!matches) {
    const nextCount = (previous?.count ?? 0) + 1;
    failedAttempts.set(key, {
      count: nextCount,
      lockedUntil: nextCount >= FAILURE_LIMIT ? now + LOCKOUT_MS : now + LOCKOUT_MS,
    });
    if (nextCount >= FAILURE_LIMIT) {
      res.setHeader("Retry-After", String(Math.ceil(LOCKOUT_MS / 1000)));
      res.status(429).json({ error: "Too many attempts. Please try again later." });
      return;
    }
    res.status(401).json({ error: "Invalid reviewer credentials." });
    return;
  }

  failedAttempts.delete(key);
  try {
    const listed = await clerkClient.users.getUserList({
      emailAddress: [GOOGLE_PLAY_REVIEWER_EMAIL],
      limit: 1,
    });
    const existingUser = listed.data.find((user) =>
      user.emailAddresses.some(
        (address) => address.emailAddress.toLowerCase() === GOOGLE_PLAY_REVIEWER_EMAIL,
      ),
    );
    const user = existingUser ?? await clerkClient.users.createUser({
      emailAddress: [GOOGLE_PLAY_REVIEWER_EMAIL],
      skipPasswordRequirement: true,
    });
    const signInToken = await clerkClient.signInTokens.createSignInToken({
      userId: user.id,
      expiresInSeconds: TOKEN_LIFETIME_SECONDS,
    });
    res.json({ ticket: signInToken.token });
  } catch {
    // Never include request bodies, passwords, or Clerk token material in logs.
    logger.error("Google Play reviewer sign-in could not be completed by Clerk");
    res.status(503).json({ error: "Reviewer sign-in is temporarily unavailable." });
  }
});

export function resetReviewerAuthRateLimitForTests() {
  failedAttempts.clear();
}

export default router;

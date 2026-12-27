import { createHmac, timingSafeEqual } from "node:crypto";

export type SeasonExportRequest = { ownerId: number; seasonYear?: number; teamId?: number; playerId?: number };

const LIFETIME_MS = 10 * 60 * 1000;

function sign(payload: string): string {
  // SESSION_SECRET is required at startup in production (see index.ts).
  const secret = process.env["SESSION_SECRET"];
  if (!secret) throw new Error("SESSION_SECRET is required to make a download link");
  return createHmac("sha256", secret).update(`season-export:${payload}`).digest("base64url");
}

/**
 * The phone opens the file in its browser, which has no StecStats sign-in. The
 * link carries what was asked for, signed, and stops working after ten minutes.
 */
export function createSeasonExportToken(request: SeasonExportRequest, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ ...request, exp: now + LIFETIME_MS })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readSeasonExportToken(token: string, now = Date.now()): SeasonExportRequest | null {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const given = Buffer.from(signature);
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const { exp, ...request } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SeasonExportRequest & { exp: number };
  return exp > now ? request : null;
}

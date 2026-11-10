import type { RequestHandler } from "express";

const MAX_EVENT_TIMESTAMP_MS = 2_147_483_647;

/**
 * Older native builds persist fractional milliseconds from their capture clock.
 * Accept those queued games without passing a decimal to PostgreSQL's integer
 * column. This belongs at ingress, before validation, assessment, and writes.
 */
export const normalizeGameEventTimestamps: RequestHandler = (req, res, next) => {
  const events: unknown = req.body?.events;
  if (!Array.isArray(events)) {
    next(); // Leave missing/wrong-shaped bodies to the existing schema validator.
    return;
  }
  const normalized = [];
  for (const event of events) {
    const timestamp: unknown = event?.videoTimestampMs;
    if (
      typeof timestamp !== "number" ||
      !Number.isFinite(timestamp) ||
      timestamp < 0 ||
      timestamp > MAX_EVENT_TIMESTAMP_MS
    ) {
      res.status(400).json({
        error: `Play video timestamps must be finite milliseconds between 0 and ${MAX_EVENT_TIMESTAMP_MS}.`,
      });
      return;
    }
    normalized.push({ ...event, videoTimestampMs: Math.round(timestamp) });
  }
  req.body = { ...req.body, events: normalized };
  next();
};

import { describe, expect, it, vi } from "vitest";
import express, { type Request, type Response } from "express";
import request from "supertest";
import { readFileSync } from "node:fs";
import { normalizeGameEventTimestamps } from "../normalizeGameEventTimestamps";

function app() {
  const server = express();
  server.use(express.json());
  const persist = vi.fn((req: Request, res: Response) => {
    res.status(req.method === "POST" ? 201 : 200).json(req.body);
  });
  server.post("/api/games", normalizeGameEventTimestamps, persist);
  server.patch("/api/games/42", normalizeGameEventTimestamps, persist);
  return { server, persist };
}

describe.each(["post", "patch"] as const)("%s game timestamp compatibility", method => {
  const url = method === "post" ? "/api/games" : "/api/games/42";

  it("accepts the old native queued payload, preserving its idempotency key and plays", async () => {
    const { server, persist } = app();
    const payload = {
      clientId: "same-queued-game", videoObjectPath: "/objects/original.mov",
      stats: [{ playerId: 5, ftMade: 1 }],
      events: [
        { playerId: 5, statField: "threeMade", delta: 1, videoTimestampMs: 1195889.814453125 },
        { playerId: 5, statField: "ftMade", delta: 1, videoTimestampMs: 1197956.814453125 },
      ],
    };
    const response = await request(server)[method](url).send(payload);
    expect(response.status).toBe(method === "post" ? 201 : 200);
    expect(response.body).toEqual({
      ...payload, events: payload.events.map((event) => ({
        ...event, videoTimestampMs: Math.round(event.videoTimestampMs),
      })),
    });
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1234, 2_147_483_647])("leaves valid integer timestamp %i unchanged", async timestamp => {
    const { server } = app();
    const response = await request(server)[method](url).send({ events: [{ videoTimestampMs: timestamp }] });
    expect(response.body.events[0].videoTimestampMs).toBe(timestamp);
  });

  it.each([-1, 2_147_483_648, "1195889.814453125", null])("rejects invalid timestamp %s before persistence", async timestamp => {
    const { server, persist } = app();
    const response = await request(server)[method](url).send({ events: [{ videoTimestampMs: timestamp }] });
    expect(response.status).toBe(400);
    expect(persist).not.toHaveBeenCalled();
  });

  it("preserves a stats-only game's empty events", async () => {
    const { server } = app();
    expect((await request(server)[method](url).send({ events: [] })).body.events).toEqual([]);
  });
});

it.each([NaN, Infinity, -Infinity])("rejects non-finite in-memory timestamp %s", timestamp => {
  const status = vi.fn().mockReturnThis();
  const json = vi.fn();
  const next = vi.fn();
  normalizeGameEventTimestamps(
    { body: { events: [{ videoTimestampMs: timestamp }] } } as Request,
    { status, json } as unknown as Response,
    next,
  );
  expect(status).toHaveBeenCalledWith(400);
  expect(next).not.toHaveBeenCalled();
});

it("wires normalization after authentication and before both real game handlers", () => {
  const source = readFileSync(new URL("../../routes/games.ts", import.meta.url), "utf8");
  expect(source).toContain('router.post("/games", requireAuth, normalizeGameEventTimestamps,');
  expect(source).toContain('router.patch("/games/:gameId", requireAuth, normalizeGameEventTimestamps,');
});

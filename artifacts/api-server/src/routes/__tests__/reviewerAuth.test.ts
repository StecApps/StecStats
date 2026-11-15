import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  users: [] as Array<{ id: string; emailAddresses: Array<{ emailAddress: string }> }>,
  getUserList: vi.fn(),
  createUser: vi.fn(),
  createSignInToken: vi.fn(),
}));

vi.mock("@clerk/express", () => ({
  clerkClient: {
    users: {
      getUserList: state.getUserList,
      createUser: state.createUser,
    },
    signInTokens: {
      createSignInToken: state.createSignInToken,
    },
  },
}));

import reviewerAuthRouter, {
  GOOGLE_PLAY_REVIEWER_EMAIL,
  resetReviewerAuthRateLimitForTests,
} from "../reviewer-auth";

const app = express();
app.use(express.json());
app.use(reviewerAuthRouter);

describe("Google Play reviewer sign-in", () => {
  beforeEach(() => {
    process.env.REVIEWER_PASSWORD = "a-very-long-test-only-reviewer-password";
    state.users = [{ id: "clerk_reviewer_user", emailAddresses: [{ emailAddress: GOOGLE_PLAY_REVIEWER_EMAIL }] }];
    state.getUserList.mockReset().mockImplementation(async () => ({ data: state.users }));
    state.createUser.mockReset().mockImplementation(async () => state.users[0]);
    state.createSignInToken.mockReset().mockResolvedValue({
      token: "one-time-ticket",
      userId: "clerk_reviewer_user",
    });
    resetReviewerAuthRateLimitForTests();
  });

  afterEach(() => {
    delete process.env.REVIEWER_PASSWORD;
  });

  it("returns a short-lived Clerk ticket only for the configured reviewer credentials", async () => {
    const response = await request(app)
      .post("/auth/google-play-reviewer")
      .send({ email: GOOGLE_PLAY_REVIEWER_EMAIL.toUpperCase(), password: process.env.REVIEWER_PASSWORD });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ticket: "one-time-ticket" });
    expect(state.getUserList).toHaveBeenCalledWith({
      emailAddress: [GOOGLE_PLAY_REVIEWER_EMAIL],
      limit: 1,
    });
    expect(state.createSignInToken).toHaveBeenCalledWith({
      userId: "clerk_reviewer_user",
      expiresInSeconds: 300,
    });
  });

  it("provisions the dedicated Clerk user after credentials are verified", async () => {
    state.users = [];
    state.getUserList.mockResolvedValueOnce({ data: [] });
    state.createUser.mockResolvedValueOnce({
      id: "new_reviewer_user",
      emailAddresses: [{ emailAddress: GOOGLE_PLAY_REVIEWER_EMAIL }],
    });

    const response = await request(app)
      .post("/auth/google-play-reviewer")
      .send({ email: GOOGLE_PLAY_REVIEWER_EMAIL, password: process.env.REVIEWER_PASSWORD });

    expect(response.status).toBe(200);
    expect(state.createUser).toHaveBeenCalledWith({
      emailAddress: [GOOGLE_PLAY_REVIEWER_EMAIL],
      skipPasswordRequirement: true,
    });
    expect(state.createSignInToken).toHaveBeenCalledWith({
      userId: "new_reviewer_user",
      expiresInSeconds: 300,
    });
  });

  it("rejects other emails and locks out repeated wrong passwords", async () => {
    const wrongEmail = await request(app)
      .post("/auth/google-play-reviewer")
      .send({ email: "someone-else@example.com", password: process.env.REVIEWER_PASSWORD });
    expect(wrongEmail.status).toBe(401);
    expect(state.getUserList).not.toHaveBeenCalled();

    resetReviewerAuthRateLimitForTests();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await request(app)
        .post("/auth/google-play-reviewer")
        .send({ email: GOOGLE_PLAY_REVIEWER_EMAIL, password: "wrong-password" });
      expect(response.status).toBe(401);
      expect(response.text).not.toContain("wrong-password");
    }

    const locked = await request(app)
      .post("/auth/google-play-reviewer")
      .send({ email: GOOGLE_PLAY_REVIEWER_EMAIL, password: "wrong-password" });
    expect(locked.status).toBe(429);
    expect(locked.headers["retry-after"]).toBeDefined();

    const afterLock = await request(app)
      .post("/auth/google-play-reviewer")
      .send({ email: GOOGLE_PLAY_REVIEWER_EMAIL, password: process.env.REVIEWER_PASSWORD });
    expect(afterLock.status).toBe(429);
    expect(state.createSignInToken).not.toHaveBeenCalled();
  });

  it("fails closed when the reviewer password secret is missing", async () => {
    delete process.env.REVIEWER_PASSWORD;
    const response = await request(app)
      .post("/auth/google-play-reviewer")
      .send({ email: GOOGLE_PLAY_REVIEWER_EMAIL, password: "anything" });

    expect(response.status).toBe(503);
    expect(state.getUserList).not.toHaveBeenCalled();
  });
});

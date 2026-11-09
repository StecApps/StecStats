import { describe, it, expect, vi } from "vitest";
import { uploadResumable, youtubeFailure, YouTubeUploadError } from "../youtubeResumable";
import { YouTubeAuthError } from "../youtubeClient";

const session = "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test";
function options(overrides = {}) {
  return {
    request: vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "done" }), { status: 200 })),
    size: 8, mimeType: "video/webm", title: "Game", description: "Stats", privacyStatus: "unlisted",
    sessionUrl: null, saveSession: vi.fn(), read: vi.fn(async (start: number, end: number) => Buffer.alloc(end - start + 1)),
    progress: vi.fn(), ...overrides,
  };
}
describe("YouTube resumable uploads", () => {
  it("persists the session before sending media, and preserves the real format", async () => {
    const input = options();
    input.request.mockResolvedValueOnce(new Response(null, { status: 200, headers: { location: session } }));
    await expect(uploadResumable(input)).resolves.toContain("watch?v=done");
    expect(input.request.mock.calls[0][1].headers["X-Upload-Content-Type"]).toBe("video/webm");
    expect(input.request.mock.calls[1][1].headers["Content-Range"]).toBe("bytes 0-7/8");
    expect(input.saveSession.mock.invocationCallOrder[0]).toBeLessThan(input.read.mock.invocationCallOrder[0]);
    expect(input.progress).toHaveBeenLastCalledWith(8);
  });
  it("resumes at Google's offset rather than sending already accepted bytes", async () => {
    const input = options({ sessionUrl: session });
    input.request.mockResolvedValueOnce(new Response(null, { status: 308, headers: { range: "bytes=0-3" } }));
    await uploadResumable(input);
    expect(input.read).toHaveBeenCalledWith(4, 7);
    expect(input.saveSession).not.toHaveBeenCalled();
  });
  it("recovers a completed upload whose final response was lost without duplicating it", async () => {
    const input = options({ sessionUrl: session });
    await uploadResumable(input);
    expect(input.read).not.toHaveBeenCalled();
    expect(input.request).toHaveBeenCalledTimes(1);
  });
  it("restarts only when Google says the session expired", async () => {
    const input = options({ sessionUrl: session });
    input.request.mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { location: session } }));
    await uploadResumable(input);
    expect(input.read).toHaveBeenCalledWith(0, 7);
  });
  it("rejects a session URL outside Google's domain", async () => {
    const input = options();
    input.request.mockResolvedValueOnce(new Response(null, { headers: { location: "https://evil.test/steal" } }));
    await expect(uploadResumable(input)).rejects.toThrow("secure resumable");
    expect(input.read).not.toHaveBeenCalled();
  });
  it.each(["quotaExceeded", "uploadLimitExceeded", "videoTooLong", "youtubeSignupRequired", "forbidden", "insufficientPermissions"])("keeps a %s rejection distinct from expired login", async reason => {
    const response = new Response(JSON.stringify({ error: { message: "YouTube explanation", errors: [{ reason }] } }), { status: 403 });
    const error = await youtubeFailure(response).catch(error => error);
    expect(error).toBeInstanceOf(YouTubeUploadError);
    expect(error).not.toBeInstanceOf(YouTubeAuthError);
    expect(error.message).toContain("YouTube explanation");
    expect(error.message).toContain(reason);
  });
  it.each([401, 403])("recognizes a real auth failure (%s)", async status => {
    await expect(youtubeFailure(new Response(JSON.stringify({ error: { errors: [{ reason: "authError" }] } }), { status }))).rejects.toBeInstanceOf(YouTubeAuthError);
  });
  it("marks server errors retryable", async () => {
    const error = await youtubeFailure(new Response("{}", { status: 503 })).catch(error => error);
    expect(error.retryable).toBe(true);
  });
});

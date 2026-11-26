import { describe, expect, it } from "vitest";
import {
  CANONICAL_PUBLIC_SITE_ORIGIN,
  getPublicSiteOrigin,
  getYouTubeCallbackUrl,
} from "../publicSiteUrl";

describe("public site URLs", () => {
  it("uses the canonical host in production even when Replit domains or request hosts differ", () => {
    expect(getPublicSiteOrigin({
      nodeEnv: "production",
      replitDomains: "stec-stats.replit.app,stecstats.com",
      requestProtocol: "https",
      requestHost: "stec-stats.replit.app",
    })).toBe(CANONICAL_PUBLIC_SITE_ORIGIN);
  });

  it("keeps the Replit host for non-production requests", () => {
    expect(getPublicSiteOrigin({
      nodeEnv: "development",
      replitDomains: "workspace.replit.dev,stecstats.com",
      requestProtocol: "http",
      requestHost: "localhost:5000",
    })).toBe("https://workspace.replit.dev");
  });

  it("uses the request origin when no Replit domain is configured", () => {
    expect(getPublicSiteOrigin({
      nodeEnv: "test",
      requestProtocol: "http",
      requestHost: "localhost:5000",
    })).toBe("http://localhost:5000");
  });

  it("forces the canonical callback in production, ignoring a stale callback override", () => {
    expect(getYouTubeCallbackUrl({
      nodeEnv: "production",
      replitDomains: "stec-stats.replit.app",
      configuredCallbackUrl: "https://stec-stats.replit.app/api/auth/youtube/callback",
    })).toBe("https://stecstats.com/api/auth/youtube/callback");
  });

  it("preserves an explicit callback override outside production", () => {
    expect(getYouTubeCallbackUrl({
      nodeEnv: "development",
      replitDomains: "workspace.replit.dev",
      configuredCallbackUrl: "https://local.example.test/youtube/callback",
    })).toBe("https://local.example.test/youtube/callback");
  });
});

export const CANONICAL_PUBLIC_SITE_ORIGIN = "https://stecstats.com";

export interface PublicSiteOriginOptions {
  nodeEnv?: string;
  replitDomains?: string;
  requestProtocol?: string;
  requestHost?: string;
}

export function getPublicSiteOrigin(options: PublicSiteOriginOptions): string {
  if (options.nodeEnv === "production") return CANONICAL_PUBLIC_SITE_ORIGIN;

  const replitDomain = options.replitDomains
    ?.split(",")
    .map(domain => domain.trim())
    .find(Boolean);
  if (replitDomain) return `https://${replitDomain}`;

  if (options.requestProtocol && options.requestHost) {
    return `${options.requestProtocol}://${options.requestHost}`;
  }

  return CANONICAL_PUBLIC_SITE_ORIGIN;
}

export function getYouTubeCallbackUrl(
  options: PublicSiteOriginOptions & { configuredCallbackUrl?: string },
): string {
  if (options.nodeEnv !== "production" && options.configuredCallbackUrl?.trim()) {
    return options.configuredCallbackUrl.trim();
  }

  return `${getPublicSiteOrigin(options)}/api/auth/youtube/callback`;
}

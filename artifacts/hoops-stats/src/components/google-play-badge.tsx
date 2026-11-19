import { trackEvent } from "@/lib/analytics";

export const GOOGLE_PLAY_LISTING_URL =
  "https://play.google.com/store/apps/details?id=com.hoopsstats.coach";

export function trackGooglePlayBadgeClick() {
  trackEvent("store_badge_clicked", {
    store: "google_play",
    location: "home_hero",
  });
}

export function GooglePlayBadge() {
  return (
    <div className="sf-store-badges">
      <a
        className="sf-google-play-badge"
        href={GOOGLE_PLAY_LISTING_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Get it on Google Play"
        onClick={trackGooglePlayBadgeClick}
      >
        <img
          src="/images/google-play-badge-en.png"
          width="646"
          height="250"
          alt="Get it on Google Play"
        />
      </a>
    </div>
  );
}

export function GooglePlayTrademark() {
  return <span className="sf-google-play-trademark">Google Play is a trademark of Google LLC.</span>;
}

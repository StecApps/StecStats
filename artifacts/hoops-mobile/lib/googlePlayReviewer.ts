export const GOOGLE_PLAY_REVIEWER_EMAIL = 'googlereviewer@stecstats.com';

export function isGooglePlayReviewerEmail(email: string): boolean {
  return email.trim().toLowerCase() === GOOGLE_PLAY_REVIEWER_EMAIL;
}

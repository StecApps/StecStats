import { Share } from 'react-native';
import { linkShareContent } from './linkShareContent';
import { LOWLIGHT_SHARE_UNAVAILABLE } from './serverFeatureCompatibility';

const base = process.env.EXPO_PUBLIC_DOMAIN ? `https://${process.env.EXPO_PUBLIC_DOMAIN}` : '';
const webBase = base || 'https://stecstats.com';

export async function getPublicReelUrl(gameId: number, type: 'highlight' | 'lowlight', getToken: () => Promise<string | null>) {
  const token = await getToken();
  if (!token) throw new Error('Your session expired. Please sign in again.');
  const response = await fetch(`${base}/api/games/${gameId}/share-token`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error('Could not create the video share link. Please try again.');
  const { shareToken } = await response.json();
  if (typeof shareToken !== 'string' || !shareToken) throw new Error('The video share link is not ready.');
  if (type === 'lowlight') {
    // Sharing a token successfully does not mean an older server can serve
    // lowlights. Validate the public reel before sending anyone a broken link.
    const reel = await fetch(`${base}/api/games/public/${encodeURIComponent(shareToken)}/lowlight`);
    if (reel.status === 404 || reel.status === 405 || reel.status === 501) {
      throw new Error(LOWLIGHT_SHARE_UNAVAILABLE);
    }
    if (!reel.ok) throw new Error('Could not check the lowlight share link. Please try again.');
    const data = await reel.json();
    if (typeof data.videoUrl !== 'string' || !data.videoUrl) {
      throw new Error('The lowlight share link is not ready. You can still save and share the video file.');
    }
  }
  return `${webBase}/${type}/${encodeURIComponent(shareToken)}`;
}

export async function sharePublicReel(gameId: number, type: 'highlight' | 'lowlight', getToken: () => Promise<string | null>) {
  const url = await getPublicReelUrl(gameId, type, getToken);
  await Share.share(linkShareContent(url, `Watch our game ${type}s:`, type === 'highlight' ? 'Game Highlights' : 'Game Lowlights'));
}

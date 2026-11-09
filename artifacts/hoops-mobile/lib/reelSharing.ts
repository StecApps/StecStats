import { Share } from 'react-native';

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
  return `${webBase}/${type}/${encodeURIComponent(shareToken)}`;
}

export async function sharePublicReel(gameId: number, type: 'highlight' | 'lowlight', getToken: () => Promise<string | null>) {
  const url = await getPublicReelUrl(gameId, type, getToken);
  await Share.share({ title: type === 'highlight' ? 'Game Highlights' : 'Game Lowlights', message: `Watch our game ${type}s: ${url}`, url });
}

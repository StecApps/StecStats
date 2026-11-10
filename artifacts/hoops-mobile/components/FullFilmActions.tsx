import { useState } from 'react';
import { ActivityIndicator, Alert, Share, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { getFullFilmDownload, shareFullFilm, disableFullFilmSharing } from '@workspace/api-client-react';
import { reelDownloadManager, useReelDownloads } from '@/lib/reelDownloadManager';
import { saveReviewVideo } from '@/lib/saveReviewVideo';
import { linkShareContent } from '@/lib/linkShareContent';

const base = process.env.EXPO_PUBLIC_DOMAIN ? `https://${process.env.EXPO_PUBLIC_DOMAIN}` : '';

export function FullFilmActions({ gameId, objectPath, opponent, colors }: {
  gameId: number; objectPath: string; opponent: string; colors: any;
}) {
  const { downloads, downloadManagerReady } = useReelDownloads();
  const entry = downloads.find(item => item.gameId === gameId && item.type === 'video' && item.objectPath === objectPath);
  const [busy, setBusy] = useState<string | null>(null);
  const title = `Full Game — vs ${opponent}`;

  async function download() {
    if (busy || !downloadManagerReady) return;
    setBusy('download');
    try {
      if (entry?.status === 'downloaded' && entry.uri) {
        await saveReviewVideo(entry.uri, title);
        return;
      }
      const info = await getFullFilmDownload(gameId);
      await reelDownloadManager.enqueue({
        gameId, type: 'video', objectPath: info.objectPath,
        url: `${base}${info.url}`,
        fileExtension: info.fileName.endsWith('.webm') ? 'webm' : info.fileName.endsWith('.mov') ? 'mov' : 'mp4',
      }, true);
      Alert.alert('Full Video Download Queued', 'Keep StecStats open while the full recording downloads on Wi-Fi. When it finishes, tap Save Full Video to export it to Photos or Files.');
    } catch (error: any) {
      Alert.alert('Download Failed', error?.message ?? 'Please check your connection and try again.');
    } finally { setBusy(null); }
  }
  async function share() {
    setBusy('share');
    try {
      const result = await shareFullFilm(gameId);
      const url = `${base}/film/${result.shareToken}`;
      await Share.share(linkShareContent(url, undefined, title));
    } catch (error: any) {
      if (error?.message !== 'User did not share') Alert.alert('Share Failed', error?.message ?? 'Please try again.');
    } finally { setBusy(null); }
  }
  const buttons = [
    { id: 'save-full-game', icon: 'download' as const, label: entry?.status === 'downloaded' ? 'Save Full Video' : 'Download Full Video', action: download },
    { id: 'share-full-game', icon: 'share-2' as const, label: 'Share Full Video', action: () => Alert.alert('Share full recording?', 'Anyone with this separate film link can watch the full recording. Your box-score links remain separate.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Share', onPress: () => void share() }]) },
  ];
  return <View style={{ margin: 16, gap: 10 }}>
    {buttons.map(button => <TouchableOpacity key={button.id} testID={button.id} disabled={!!busy || !downloadManagerReady} onPress={button.action}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
      {busy ? <ActivityIndicator color={colors.primary} /> : <Feather name={button.icon} size={16} color={colors.primary} />}
      <Text style={{ color: colors.primary }}>{button.label}</Text>
    </TouchableOpacity>)}
    {entry && <Text accessibilityLiveRegion="polite" style={{ color: colors.mutedForeground }}>
      {entry.status === 'downloaded' ? 'Full video available on this device' : entry.status === 'failed' ? `Download failed: ${entry.error ?? 'Try again'}` :
        entry.status === 'downloading' ? `Downloading full video${entry.expectedBytes ? ` · ${Math.round((entry.bytesWritten ?? 0) / entry.expectedBytes * 100)}%` : ''}` : 'Queued for download'}
    </Text>}
    <TouchableOpacity disabled={!!busy} onPress={async () => {
      setBusy('revoke');
      try { await disableFullFilmSharing(gameId); Alert.alert('Sharing Stopped', 'The shared page is disabled. An already-open video may remain accessible for up to one hour.'); }
      catch { Alert.alert('Could Not Stop Sharing', 'Please try again.'); }
      finally { setBusy(null); }
    }}><Text style={{ color: colors.mutedForeground }}>Stop sharing full video</Text></TouchableOpacity>
  </View>;
}
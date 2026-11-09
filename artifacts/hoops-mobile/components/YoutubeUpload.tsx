import React, { useState } from 'react';
import { View, Text, TouchableOpacity, TextInput, Alert, Linking } from 'react-native';
import { useGetGameYoutubeUploads, useQueueGameYoutubeUpload, getGetGameYoutubeUploadsQueryKey } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { isMissingServerFeature, requireYoutubeBackgroundUploads, YOUTUBE_SERVER_UNAVAILABLE } from '@/lib/serverFeatureCompatibility';

export function YoutubeUpload({ gameId, kind, showButton = true }: {
  gameId: number; kind: 'highlight' | 'lowlight' | 'film'; showButton?: boolean;
}) {
  const colors = useColors();
  const router = useRouter();
  const client = useQueryClient();
  const [unsupported, setUnsupported] = useState(false);
  const jobs = useGetGameYoutubeUploads(gameId, { query: {
    queryKey: getGetGameYoutubeUploadsQueryKey(gameId),
    enabled: !unsupported,
    retry: (count, error) => !isMissingServerFeature(error) && count < 2,
    refetchInterval: query => isMissingServerFeature(query.state.error) ? false : 3000,
  } });
  const queue = useQueueGameYoutubeUpload();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(`StecStats ${kind === 'film' ? 'Full Game' : kind === 'lowlight' ? 'Lowlights' : 'Highlights'}`);
  const [privacy, setPrivacy] = useState<'public' | 'unlisted' | 'private'>('unlisted');
  const job = jobs.data?.find(j => j.kind === kind);
  const active = job?.status === 'queued' || job?.status === 'uploading';
  const unavailable = unsupported || isMissingServerFeature(jobs.error);
  async function submit() {
    if (queue.isPending || !title.trim()) return;
    try {
      await requireYoutubeBackgroundUploads(gameId);
      await queue.mutateAsync({ gameId, mediaKind: kind, data: { title: title.trim(), privacyStatus: privacy } });
      await client.invalidateQueries({ queryKey: getGetGameYoutubeUploadsQueryKey(gameId) });
      setOpen(false);
    } catch (err: any) {
      if (isMissingServerFeature(err)) {
        setUnsupported(true);
        setOpen(false);
        Alert.alert('YouTube upload unavailable', YOUTUBE_SERVER_UNAVAILABLE);
        return;
      }
      const data = err?.data;
      if (data?.error === 'YOUTUBE_NOT_CONNECTED') {
        Alert.alert('Connect YouTube', data.message, [{ text: 'Cancel' }, { text: 'Profile', onPress: () => router.push('/(tabs)/profile') }]);
      } else Alert.alert('YouTube upload', data?.message ?? data?.error ?? err?.message ?? 'Could not queue the upload.');
    }
  }
  return <View style={{ padding: 12, gap: 10 }}>
    {showButton && <TouchableOpacity testID={`youtube-${kind}`} disabled={active || queue.isPending || unavailable}
      onPress={() => setOpen(value => !value)} accessibilityRole="button" style={{ padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 8 }}>
      <Text style={{ color: colors.text }}>Upload {kind === 'film' ? 'full game' : kind === 'lowlight' ? 'lowlights' : 'highlights'} to YouTube</Text>
    </TouchableOpacity>}
    {active && <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>YouTube: {job.status} — {job.progress}%. You can leave this screen.</Text>}
    {job?.error && <Text style={{ color: colors.text }}>{job.error}</Text>}
    {job?.youtubeUrl && <TouchableOpacity onPress={() => void Linking.openURL(job.youtubeUrl!)} accessibilityRole="link"><Text style={{ color: colors.primary }}>Watch on YouTube</Text></TouchableOpacity>}
    {unavailable && <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{YOUTUBE_SERVER_UNAVAILABLE}</Text>}
    {jobs.isError && !unavailable && <Text style={{ color: colors.text }}>Upload status unavailable. Queued uploads are not cancelled.</Text>}
    {open && !unavailable && <>
      <Text style={{ color: colors.text }}>Videos over 15 minutes require a phone-verified YouTube channel. Verify at youtube.com/verify first. Uploading continues on our server after you leave this screen.</Text>
      <TextInput testID={`youtube-title-${kind}`} accessibilityLabel="YouTube video title" maxLength={100} value={title}
        onChangeText={setTitle} style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, padding: 10 }} />
      <View style={{ flexDirection: 'row', gap: 12 }}>{(['unlisted', 'private', 'public'] as const).map(value =>
        <TouchableOpacity key={value} onPress={() => setPrivacy(value)} accessibilityRole="radio" accessibilityState={{ selected: privacy === value }} style={{ padding: 8 }}>
          <Text style={{ color: privacy === value ? colors.primary : colors.text }}>{value}</Text>
        </TouchableOpacity>)}</View>
      <TouchableOpacity testID={`youtube-submit-${kind}`} onPress={() => void submit()} disabled={queue.isPending || !title.trim()} style={{ padding: 12 }}><Text style={{ color: colors.primary }}>{queue.isPending ? 'Queueing…' : 'Queue upload'}</Text></TouchableOpacity>
    </>}
  </View>;
}

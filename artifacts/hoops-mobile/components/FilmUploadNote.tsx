import React, { useEffect, useSyncExternalStore } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useColors } from '@/hooks/useColors';
import { masterUploadProgress } from '@/lib/masterUploadProgress';

const AWAKE_TAG = 'game-film-upload';

/**
 * Android stops a long upload once the phone sleeps or the app is closed, so
 * say how far along it is and keep the screen on while someone waits here.
 */
export function FilmUploadNote() {
  const colors = useColors();
  const upload = useSyncExternalStore(masterUploadProgress.subscribe, masterUploadProgress.getSnapshot, () => null);
  const active = Platform.OS === 'android' && upload !== null;

  useEffect(() => {
    if (!active) return;
    void activateKeepAwakeAsync(AWAKE_TAG).catch(() => {});
    return () => { void deactivateKeepAwake(AWAKE_TAG).catch(() => {}); };
  }, [active]);

  if (!active || !upload) return null;
  return (
    <View style={[styles.note, { backgroundColor: colors.card, borderColor: colors.border }]} accessibilityLiveRegion="polite" testID="film-upload-note">
      <Text style={[styles.title, { color: colors.foreground }]} numberOfLines={1}>Uploading film vs {upload.opponent}: {upload.percent}%</Text>
      <View style={[styles.track, { backgroundColor: colors.border }]}>
        <View style={{ height: 5, borderRadius: 3, width: `${upload.percent}%`, backgroundColor: colors.primary }} />
      </View>
      <Text style={[styles.text, { color: colors.mutedForeground }]}>Keep StecStats open until it finishes.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  note: { marginHorizontal: 16, marginBottom: 10, padding: 14, borderRadius: 12, borderWidth: 1, gap: 8 },
  title: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  track: { height: 5, borderRadius: 3, overflow: 'hidden' },
  text: { fontSize: 14, fontFamily: 'Inter_400Regular' },
});

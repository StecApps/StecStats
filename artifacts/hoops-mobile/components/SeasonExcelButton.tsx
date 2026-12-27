import React, { useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { createSeasonExport } from '@workspace/api-client-react';
import { useColors } from '@/hooks/useColors';
import type { SeasonSelection } from '@/lib/gameSeasons';

const API_BASE = `https://${process.env.EXPO_PUBLIC_DOMAIN ?? 'stecstats.com'}`;

/** Opens the season as an Excel file in the phone's browser, which saves it to Downloads. */
export function SeasonExcelButton({ season, teamId, playerId }: {
  season: SeasonSelection;
  teamId?: number;
  playerId: number | null;
}) {
  const colors = useColors();
  const [busy, setBusy] = useState(false);

  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { path } = await createSeasonExport({
        ...(season === 'all' ? {} : { seasonYear: season }),
        ...(teamId === undefined ? {} : { teamId }),
        ...(playerId === null ? {} : { playerId }),
      });
      await Linking.openURL(`${API_BASE}${path}`);
    } catch {
      Alert.alert("Couldn't make the Excel file", 'Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <TouchableOpacity
      testID="season-excel-button"
      accessibilityRole="button"
      accessibilityLabel="Download these stats for Excel"
      accessibilityState={{ busy }}
      onPress={() => { void download(); }}
      disabled={busy}
      style={[styles.button, { borderLeftColor: colors.border }]}
    >
      {busy
        ? <ActivityIndicator size="small" color={colors.primary} />
        : <Feather name="download" size={14} color={colors.primary} />}
      <Text style={[styles.label, { color: colors.foreground }]}>Excel</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderLeftWidth: 1 },
  label: { fontSize: 12, fontFamily: 'Inter_700Bold' },
});

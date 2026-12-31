import { useQuery, useQueryClient } from "@tanstack/react-query";

export type Corner = [number, number];
export type FilmZoomSettings = { filmed: "stand"; outline: Corner[] } | { filmed: "hand"; teams: string[] };
export type FilmZoom = {
  status: "none" | "queued" | "processing" | "ready" | "failed";
  progress: number;
  settings: FilmZoomSettings | null;
  note: string | null;
  error: string | null;
  url: string | null;
};

/** Same names as the server's TEAM_COLORS. */
export const TEAM_COLORS: Array<{ name: string; swatch: string }> = [
  { name: "white", swatch: "#f8fafc" }, { name: "gray", swatch: "#9ca3af" }, { name: "black", swatch: "#111827" },
  { name: "red", swatch: "#dc2626" }, { name: "orange", swatch: "#f97316" }, { name: "gold", swatch: "#eab308" },
  { name: "green", swatch: "#16a34a" }, { name: "teal", swatch: "#0d9488" }, { name: "light blue", swatch: "#7dd3fc" },
  { name: "blue", swatch: "#2563eb" }, { name: "navy", swatch: "#1e3a8a" }, { name: "purple", swatch: "#7e22ce" },
  { name: "pink", swatch: "#ec4899" },
];

export const MIN_CORNERS = 3;
export const MAX_CORNERS = 8;

/** Picking a third color drops the first one, because a game has two teams. */
export function toggleTeam(picked: string[], name: string): string[] {
  return picked.includes(name) ? picked.filter((t) => t !== name) : [...picked, name].slice(-2);
}

/** Where a tap landed on the picture, as shares of its width and height. */
export function cornerFromTap(tap: { clientX: number; clientY: number }, box: { left: number; top: number; width: number; height: number }): Corner {
  const share = (at: number, from: number, size: number) => Math.round(Math.min(1, Math.max(0, (at - from) / size)) * 1000) / 1000;
  return [share(tap.clientX, box.left, box.width), share(tap.clientY, box.top, box.height)];
}

/** Puts corners in order around the court, so taps in any order never cross. */
export function aroundTheCourt(corners: Corner[]): Corner[] {
  const x = corners.reduce((sum, c) => sum + c[0], 0) / (corners.length || 1);
  const y = corners.reduce((sum, c) => sum + c[1], 0) / (corners.length || 1);
  return [...corners].sort((a, b) => Math.atan2(a[1] - y, a[0] - x) - Math.atan2(b[1] - y, b[0] - x));
}

/** Null when zoomed copies are switched off or this account can't make them, so the page shows nothing. */
export async function fetchFilmZoom(gameId: number): Promise<FilmZoom | null> {
  const response = await fetch(`/api/games/${gameId}/film-zoom`);
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error("The zoomed copy could not be checked.");
  return response.json() as Promise<FilmZoom>;
}

export async function requestFilmZoom(gameId: number, settings: FilmZoomSettings): Promise<FilmZoom> {
  const response = await fetch(`/api/games/${gameId}/film-zoom`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
  });
  const body = await response.json().catch(() => null) as (FilmZoom & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error || "The zoomed copy could not be started. Please try again.");
  return body;
}

export function useFilmZoom(gameId: number | null | undefined, enabled: boolean) {
  const queryClient = useQueryClient();
  const key = ["film-zoom", gameId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchFilmZoom(gameId!),
    enabled: enabled && !!gameId,
    retry: false,
    // The link to the copy works for four hours.
    staleTime: 60 * 60 * 1000,
    refetchInterval: (q) => (["queued", "processing"].includes(q.state.data?.status ?? "") ? 15_000 : false),
  });
  return {
    zoom: query.data ?? null,
    refresh: () => void query.refetch(),
    request: async (settings: FilmZoomSettings) => { queryClient.setQueryData(key, await requestFilmZoom(gameId!, settings)); },
  };
}

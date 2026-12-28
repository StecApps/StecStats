import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchCombines, type CombinedGame } from "./combineGames";

export const combinesQueryKey = ["game-combines"] as const;

/** Combined games and how far their videos are. Refreshes itself while one is being joined. */
export function useCombinedGames({ enabled = true, refreshWhenJoined = true } = {}): { combined: CombinedGame[]; refresh: () => void } {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: combinesQueryKey,
    queryFn: fetchCombines,
    enabled,
    refetchOnMount: "always",
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "joining") ? 10_000 : false),
  });
  const combined = query.data ?? [];
  const joining = combined.filter((c) => c.status === "joining").map((c) => c.gameId).join();
  const before = useRef(joining);
  // Everything that shows a game reads other queries; a finished join, a new
  // combine or a separation changes all of them.
  const refresh = () => { void queryClient.invalidateQueries(); };
  useEffect(() => {
    if (refreshWhenJoined && before.current && before.current !== joining) refresh();
    before.current = joining;
  });
  return { combined, refresh };
}

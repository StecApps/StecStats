---
name: Siblings in one merged game
description: Same-team siblings should share a game while keeping individual stat and film views.
---

When two children play on the same team, preserve one merged game and shared recording. Scope player tabs, game stats, and Film Room event markers by stable player ID; never split or delete the underlying game to create separate views.

**Why:** The owner explicitly wants each child's stats on their own tab/page after merging a game with both siblings. The merge preserves distinct player IDs and one film timeline, so separating the persisted game would risk losing shared context or duplicating scores.

**How to apply:** Carry the chosen player across navigation into game details, offer an All players view for the shared game, and make counts/timeline/list reflect the same player selection. Existing game-wide reels are not automatically player-specific; label that distinction rather than implying the player filter changes reel generation.
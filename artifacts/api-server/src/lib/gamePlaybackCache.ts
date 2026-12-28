import {
  PROXY_VERSION,
  makeHlsChunkGcsPath,
  makeHlsSegmentMetadataGcsPath,
  makeHlsSentinelGcsPath,
} from "./highlightGenerator";
import { ObjectStorageService } from "./objectStorage";

const storage = new ObjectStorageService();

async function present(objectPath: string): Promise<boolean> {
  try {
    const file = await storage.getObjectEntityFile(objectPath);
    const [metadata] = await file.getMetadata();
    return Number(metadata?.size ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Remove the small MP4 pieces used to build reels. They are named by game, not by film. */
export async function clearProxyChunks(ownerId: number, gameId: number): Promise<number> {
  for (let i = 0; ; i++) {
    const path = `/objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${i}`;
    if (!await present(path)) return i;
    await storage.deleteObjectEntity(path);
  }
}

/** Remove the streaming copy of a game's film (Safari and the phone apps play it). */
export async function clearPlaybackHls(ownerId: number, gameId: number): Promise<number> {
  // Remove the "complete" marker first: without it a player asks for a rebuild
  // instead of being handed the old film's list of pieces.
  await storage.deleteObjectEntity(makeHlsSentinelGcsPath(ownerId, gameId)).catch(() => {});
  for (let i = 0; ; i++) {
    const chunk = makeHlsChunkGcsPath(ownerId, gameId, i);
    if (!await present(chunk)) return i;
    await Promise.all([
      storage.deleteObjectEntity(chunk),
      storage.deleteObjectEntity(makeHlsSegmentMetadataGcsPath(ownerId, gameId, i)).catch(() => {}),
    ]);
  }
}

/**
 * Must run whenever a game starts using a different film. These copies are
 * named by game id, so the old film would otherwise keep playing.
 */
export async function clearGamePlaybackCache(ownerId: number, gameId: number): Promise<void> {
  await Promise.all([clearPlaybackHls(ownerId, gameId), clearProxyChunks(ownerId, gameId)]);
}

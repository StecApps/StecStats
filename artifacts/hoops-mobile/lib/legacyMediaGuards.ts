type TrackLike = {
  readyState?: string;
  stop?: () => void;
};

type StreamLike = {
  getTracks?: () => TrackLike[];
};

type PeerConnectionLike = {
  connectionState?: string;
  signalingState?: string;
  close?: () => void;
};

export function stopLiveMediaTracks(stream: StreamLike | null | undefined): void {
  let tracks: TrackLike[] = [];
  try {
    tracks = stream?.getTracks?.() ?? [];
  } catch (error) {
    console.warn('[WebRTC] Could not read media tracks during cleanup:', error);
    return;
  }

  for (const track of tracks) {
    if (track.readyState === 'ended' || typeof track.stop !== 'function') continue;
    try {
      track.stop();
    } catch (error) {
      console.warn('[WebRTC] Media track cleanup failed:', error);
    }
  }
}

export function closePeerConnectionIfOpen(connection: PeerConnectionLike | null | undefined): void {
  if (!connection || typeof connection.close !== 'function') return;
  if (connection.signalingState === 'closed' || connection.connectionState === 'closed') return;
  try {
    connection.close();
  } catch (error) {
    console.warn('[WebRTC] Peer connection cleanup failed:', error);
  }
}

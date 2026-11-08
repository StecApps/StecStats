type RecordingState = {
  recordingStatus?: string;
  recordingMessage?: string | null;
};

/** Never hides a warning merely because a reel encode or upload finished. */
export default function RecordingIntegrityNotice({ recordingStatus, recordingMessage }: RecordingState) {
  if (recordingStatus === "verified" || recordingStatus === "none") return null;
  return (
    <p role="status" className="my-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200" data-testid="recording-integrity-notice">
      {recordingMessage || "Recording unverified — full-game footage and reels may be incomplete. Source footage and stats are retained."}
    </p>
  );
}

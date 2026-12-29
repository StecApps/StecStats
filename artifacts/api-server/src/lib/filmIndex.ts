/**
 * Joined films are written straight to storage as fragmented MP4, whose header
 * can't say where anything is. Finding one moment then means one request per
 * fragment, thousands for a full game: clips never finish and skipping in a
 * browser crawls. ffmpeg does leave a table of the fragments at the very end,
 * so this turns it into an index at the front. No video is read or changed:
 * the original file sits between a new head and tail, its old header wrapped
 * in a "free" box that players skip.
 */
export type ByteReader = (start: number, end: number) => Promise<Buffer>;

type Box = { type: string; start: number; body: number; end: number };

function boxes(buf: Buffer, from: number, to: number): Box[] {
  const found: Box[] = [];
  for (let at = from; at + 8 <= to;) {
    let size = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    let body = at + 8;
    if (size === 1 && at + 16 <= to) { size = Number(buf.readBigUInt64BE(at + 8)); body = at + 16; }
    if (size < body - at) break;
    found.push({ type, start: at, body, end: at + size });
    at += size;
  }
  return found;
}
const child = (buf: Buffer, box: Box | undefined, type: string) => box && boxes(buf, box.body, box.end).find((b) => b.type === type);

function makeBox(type: string, ...body: Buffer[]): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.reduce((n, b) => n + b.length, 0));
  head.write(type, 4, "latin1");
  return Buffer.concat([head, ...body]);
}

/** Track id and ticks per second of the picture. */
function videoTrack(buf: Buffer, moov: Box): { id: number; timescale: number } | null {
  for (const trak of boxes(buf, moov.body, moov.end).filter((b) => b.type === "trak")) {
    const tkhd = child(buf, trak, "tkhd");
    const mdia = child(buf, trak, "mdia");
    const mdhd = child(buf, mdia, "mdhd");
    const hdlr = child(buf, mdia, "hdlr");
    if (!tkhd || !mdhd || !hdlr || buf.toString("latin1", hdlr.body + 8, hdlr.body + 12) !== "vide") continue;
    const wide = (box: Box) => (buf[box.body] === 1 ? 20 : 12);
    return { id: buf.readUInt32BE(tkhd.body + wide(tkhd)), timescale: buf.readUInt32BE(mdhd.body + wide(mdhd)) };
  }
  return null;
}

function fragmentTable(mfra: Buffer, trackId: number): Array<{ time: number; offset: number }> {
  for (const tfra of boxes(mfra, 8, mfra.length).filter((b) => b.type === "tfra")) {
    if (mfra.readUInt32BE(tfra.body + 4) !== trackId) continue;
    const v1 = mfra[tfra.body] === 1;
    const lengths = mfra.readUInt32BE(tfra.body + 8);
    const step = (v1 ? 16 : 8) + 3 + ((lengths >> 4) & 3) + ((lengths >> 2) & 3) + (lengths & 3);
    return Array.from({ length: mfra.readUInt32BE(tfra.body + 12) }, (_, i) => {
      const at = tfra.body + 16 + i * step;
      return v1
        ? { time: Number(mfra.readBigUInt64BE(at)), offset: Number(mfra.readBigUInt64BE(at + 8)) }
        : { time: mfra.readUInt32BE(at), offset: mfra.readUInt32BE(at + 4) };
    });
  }
  return [];
}

/** The same table, for a file that starts `by` bytes later. */
function shiftTable(mfra: Buffer, by: number): Buffer {
  const out = Buffer.from(mfra);
  for (const tfra of boxes(out, 8, out.length).filter((b) => b.type === "tfra")) {
    const v1 = out[tfra.body] === 1;
    const lengths = out.readUInt32BE(tfra.body + 8);
    const step = (v1 ? 16 : 8) + 3 + ((lengths >> 4) & 3) + ((lengths >> 2) & 3) + (lengths & 3);
    const count = out.readUInt32BE(tfra.body + 12);
    for (let i = 0; i < count; i++) {
      const at = tfra.body + 16 + i * step + (v1 ? 8 : 4);
      if (v1) out.writeBigUInt64BE(out.readBigUInt64BE(at) + BigInt(by), at);
      else out.writeUInt32BE(out.readUInt32BE(at) + by, at);
    }
  }
  return out;
}

/** What to put before and after the film, or null when it needs no index or can't have one. */
export async function buildFilmIndex(size: number, durationMs: number, read: ByteReader): Promise<{ head: Buffer; tail: Buffer } | null> {
  if (size < 1024) return null;
  const start = await read(0, Math.min(size, 65_536) - 1);
  const top = boxes(start, 0, start.length);
  const [ftyp, moov, first] = top;
  // Anything but a plain fragmented MP4 (WebM, already indexed, ordinary MP4) stays as it is.
  if (ftyp?.type !== "ftyp" || moov?.type !== "moov" || moov.end > start.length || first?.type !== "moof") return null;
  const track = videoTrack(start, moov);
  const mfraSize = (await read(size - 4, size - 1)).readUInt32BE(0);
  if (!track?.timescale || mfraSize < 24 || mfraSize > Math.min(size - first.start, 32 * 1024 * 1024)) return null;
  const mfra = await read(size - mfraSize, size - 1);
  if (mfra.toString("latin1", 4, 8) !== "mfra" || mfra.readUInt32BE(0) !== mfraSize) return null;
  const fragments = fragmentTable(mfra, track.id);
  const ordered = fragments.every((f, i) => (i === 0 ? f.offset === first.start : f.offset > fragments[i - 1].offset && f.time > fragments[i - 1].time));
  if (!fragments.length || fragments.length > 65_535 || !ordered) return null;

  const endTime = Math.max(fragments.at(-1)!.time + 1, fragments[0].time + Math.round((durationMs * track.timescale) / 1000));
  const entries = Buffer.alloc(fragments.length * 12);
  for (const [i, f] of fragments.entries()) {
    // The last one runs to the end of the film, so its old table is covered too.
    // The first one starts at the wrapped old header: players that read the
    // index's own "skip this much" field instead go back to scanning the file.
    const bytes = (fragments[i + 1]?.offset ?? size) - (i === 0 ? -8 : f.offset);
    if (bytes >= 2 ** 31) return null;
    entries.writeUInt32BE(bytes, i * 12);
    entries.writeUInt32BE((fragments[i + 1]?.time ?? endTime) - f.time, i * 12 + 4);
    entries.writeUInt32BE(0x90000000, i * 12 + 8); // starts with a keyframe
  }
  const fixed = Buffer.alloc(32);
  fixed.writeUInt32BE(0x01000000, 0);
  fixed.writeUInt32BE(track.id, 4);
  fixed.writeUInt32BE(track.timescale, 8);
  fixed.writeBigUInt64BE(BigInt(fragments[0].time), 12);
  fixed.writeUInt16BE(fragments.length, 30);
  const wrap = Buffer.alloc(8);
  wrap.writeUInt32BE(8 + first.start);
  wrap.write("free", 4, "latin1");
  const head = Buffer.concat([start.subarray(0, first.start), makeBox("sidx", fixed, entries), wrap]);
  return { head, tail: shiftTable(mfra, head.length) };
}

/** From a file's first bytes: is it an MP4 a player can jump around in? A WebM or a fragmented MP4 without an index is not. */
export function hasMp4Index(start: Buffer): boolean {
  const types = boxes(start, 0, start.length).map((b) => b.type);
  if (types[0] !== "ftyp") return false;
  const decides = types.find((t) => t === "sidx" || t === "moof" || t === "mdat");
  // An ordinary MP4's own header can be longer than what was read.
  return decides ? decides !== "moof" : types.includes("moov");
}

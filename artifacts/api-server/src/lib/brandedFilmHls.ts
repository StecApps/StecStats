import type { Readable } from "node:stream";

type Box = { start: number; end: number; data: number; type: string };
type ReadRange = (start: number, end: number) => Readable;

function boxes(bytes: Buffer, start = 0, end = bytes.length): Box[] {
  const result: Box[] = [];
  while (start + 8 <= end) {
    let size = bytes.readUInt32BE(start), header = 8;
    if (size === 1) {
      if (start + 16 > end) break;
      size = Number(bytes.readBigUInt64BE(start + 8)); header = 16;
    }
    if (!Number.isSafeInteger(size) || size < header || start + size > end) break;
    result.push({ start, end: start + size, data: start + header, type: bytes.toString("ascii", start + 4, start + 8) });
    start += size;
  }
  return result;
}

async function readBytes(read: ReadRange, start: number, end: number): Promise<Buffer> {
  if (end < start || end - start > 2_000_000) throw new Error("Invalid movie index range");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of read(start, end)) {
    length += chunk.length;
    if (length > end - start + 1) throw new Error("Movie range exceeded its bound");
    chunks.push(Buffer.from(chunk));
  }
  if (length !== end - start + 1) throw new Error("Incomplete movie index range");
  return Buffer.concat(chunks);
}

function tracks(header: Buffer): Map<number, { scale: number; video: boolean }> {
  const moov = boxes(header).find(box => box.type === "moov");
  if (!moov) throw new Error("Movie initialization not found");
  const result = new Map<number, { scale: number; video: boolean }>();
  for (const trak of boxes(header, moov.data, moov.end).filter(box => box.type === "trak")) {
    const children = boxes(header, trak.data, trak.end);
    const tkhd = children.find(box => box.type === "tkhd"), mdia = children.find(box => box.type === "mdia");
    if (!tkhd || !mdia) continue;
    const media = boxes(header, mdia.data, mdia.end);
    const mdhd = media.find(box => box.type === "mdhd"), hdlr = media.find(box => box.type === "hdlr");
    if (!mdhd || !hdlr) continue;
    const id = header.readUInt32BE(tkhd.data + (header[tkhd.data] === 1 ? 20 : 12));
    const scale = header.readUInt32BE(mdhd.data + (header[mdhd.data] === 1 ? 20 : 12));
    if (!scale) throw new Error("Invalid movie timescale");
    result.set(id, { scale, video: header.toString("ascii", hdlr.data + 8, hdlr.data + 12) === "vide" });
  }
  return result;
}

function finalTime(moofBytes: Buffer, scales: ReturnType<typeof tracks>): number {
  const moof = boxes(moofBytes).find(box => box.type === "moof");
  if (!moof) throw new Error("Final movie fragment not found");
  let endTime = 0;
  for (const traf of boxes(moofBytes, moof.data, moof.end).filter(box => box.type === "traf")) {
    const children = boxes(moofBytes, traf.data, traf.end);
    const tfhd = children.find(box => box.type === "tfhd"), tfdt = children.find(box => box.type === "tfdt");
    if (!tfhd || !tfdt) throw new Error("Fragment timing not found");
    const flags = moofBytes.readUIntBE(tfhd.data + 1, 3);
    if (!(flags & 0x020000) || flags & 1) throw new Error("Fragment does not use relative addressing");
    const track = scales.get(moofBytes.readUInt32BE(tfhd.data + 4));
    if (!track) throw new Error("Unknown movie track");
    let cursor = tfhd.data + 8;
    if (flags & 2) cursor += 4;
    const defaultDuration = flags & 8 ? moofBytes.readUInt32BE(cursor) : 0;
    const base = moofBytes[tfdt.data] === 1
      ? Number(moofBytes.readBigUInt64BE(tfdt.data + 4)) : moofBytes.readUInt32BE(tfdt.data + 4);
    let duration = 0;
    for (const trun of children.filter(box => box.type === "trun")) {
      const runFlags = moofBytes.readUIntBE(trun.data + 1, 3), count = moofBytes.readUInt32BE(trun.data + 4);
      if (count > 100_000) throw new Error("Oversized movie fragment");
      cursor = trun.data + 8 + (runFlags & 1 ? 4 : 0) + (runFlags & 4 ? 4 : 0);
      for (let i = 0; i < count; i++) {
        const delta = runFlags & 0x100 ? moofBytes.readUInt32BE(cursor) : defaultDuration;
        if (!delta) throw new Error("Missing sample duration");
        duration += delta;
        cursor += (runFlags & 0x100 ? 4 : 0) + (runFlags & 0x200 ? 4 : 0) +
          (runFlags & 0x400 ? 4 : 0) + (runFlags & 0x800 ? 4 : 0);
        if (cursor > trun.end) throw new Error("Invalid sample table");
      }
    }
    endTime = Math.max(endTime, (base + duration) / track.scale);
  }
  return endTime;
}

/** Virtual byte-range HLS over the existing branded fMP4. No encode or storage mutation. */
export async function buildBrandedHls(size: number, read: ReadRange): Promise<string> {
  if (!Number.isSafeInteger(size) || size < 32) throw new Error("Movie is too small");
  const footer = await readBytes(read, size - 16, size - 1);
  if (footer.toString("ascii", 4, 8) !== "mfro") throw new Error("Fragmented movie index not found");
  const indexSize = footer.readUInt32BE(12), indexStart = size - indexSize;
  if (indexSize < 32 || indexSize > 2_000_000 || indexStart <= 0) throw new Error("Invalid fragmented movie index");
  const [header, index] = await Promise.all([
    readBytes(read, 0, Math.min(size - 1, 65_535)),
    readBytes(read, indexStart, size - 1),
  ]);
  const scales = tracks(header), video = [...scales].find(([, track]) => track.video);
  if (!video || index.toString("ascii", 4, 8) !== "mfra") throw new Error("Video index not found");
  const tfra = boxes(index, 8).find(box => box.type === "tfra" && index.readUInt32BE(box.data + 4) === video[0]);
  if (!tfra) throw new Error("Video seek table not found");
  const version = index[tfra.data], fields = index.readUInt32BE(tfra.data + 8), count = index.readUInt32BE(tfra.data + 12);
  if (version > 1 || !count || count > 100_000) throw new Error("Invalid video seek table");
  const width = version === 1 ? 16 : 8;
  const extra = ((fields >> 4) & 3) + ((fields >> 2) & 3) + (fields & 3) + 3;
  const entries: { time: number; offset: number }[] = [];
  for (let i = 0, cursor = tfra.data + 16; i < count; i++, cursor += width + extra) {
    if (cursor + width + extra > tfra.end) throw new Error("Truncated video seek table");
    const time = (version === 1 ? Number(index.readBigUInt64BE(cursor)) : index.readUInt32BE(cursor)) / video[1].scale;
    const offset = version === 1 ? Number(index.readBigUInt64BE(cursor + 8)) : index.readUInt32BE(cursor + 4);
    if (!Number.isSafeInteger(offset) || offset < 8 || offset >= indexStart || !Number.isFinite(time)) throw new Error("Invalid fragment address");
    if (entries.at(-1)?.offset === offset) continue;
    const prior = entries.at(-1);
    if (prior && (time <= prior.time || offset <= prior.offset)) throw new Error("Non-monotonic movie fragments");
    entries.push({ time, offset });
  }
  const last = entries.at(-1)!;
  const endTime = finalTime(await readBytes(read, last.offset, Math.min(indexStart - 1, last.offset + 65_535)), scales);
  const segments = entries.map((entry, i) => ({
    ...entry, length: (entries[i + 1]?.offset ?? indexStart) - entry.offset,
    duration: (entries[i + 1]?.time ?? endTime) - entry.time,
  }));
  if (segments.some(segment => segment.duration <= 0 || !Number.isFinite(segment.duration))) throw new Error("Invalid fragment duration");
  return [
    "#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-PLAYLIST-TYPE:VOD",
    `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segments.map(segment => segment.duration)))}`,
    "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-INDEPENDENT-SEGMENTS",
    '#EXT-X-MAP:URI="film-init.mp4"',
    ...segments.flatMap(segment => [`#EXTINF:${segment.duration.toFixed(6)},`,
      `#EXT-X-BYTERANGE:${segment.length}@${segment.offset}`, "film-stream.mp4"]),
    "#EXT-X-ENDLIST", "",
  ].join("\n");
}

const cache = new Map<string, { expires: number; playlist: string }>();
export async function getBrandedHls(key: string, size: number, read: ReadRange): Promise<string> {
  const prior = cache.get(key);
  if (prior && prior.expires > Date.now()) return prior.playlist;
  const playlist = await buildBrandedHls(size, read);
  // Bound RAM; only small indexes/manifests are cached, never footage.
  let total = playlist.length;
  for (const [entryKey, entry] of [...cache].reverse()) {
    total += entry.playlist.length;
    if (entry.expires <= Date.now() || total > 8_000_000) cache.delete(entryKey);
  }
  if (playlist.length <= 1_000_000) cache.set(key, { expires: Date.now() + 300_000, playlist });
  return playlist;
}

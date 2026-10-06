import { Transform, type Readable } from "node:stream";

export interface HeaderPatch { offset: number; before: number; after: number }

/** Legacy VFR exports incorrectly declared level 6.2 despite ordinary 1080p footage.
 * Correct only that known baseline header, without altering media bytes or file offsets. */
export function legacyBrandedHeaderPatches(header: Buffer): HeaderPatch[] {
  const patches: HeaderPatch[] = [];
  function boxes(start: number, end: number) {
    for (let pos = start; pos + 8 <= end;) {
      const size = header.readUInt32BE(pos);
      if (size < 8 || pos + size > end) break;
      const type = header.toString("ascii", pos + 4, pos + 8);
      if (["moov", "trak", "mdia", "minf", "stbl"].includes(type)) boxes(pos + 8, pos + size);
      else if (type === "stsd" && size >= 16) boxes(pos + 16, pos + size);
      else if (type === "avc1" && size >= 86) {
        const width = header.readUInt16BE(pos + 32), height = header.readUInt16BE(pos + 34);
        // Level 4.2 permits at most 8704 macroblocks per frame; do not relabel 4K.
        if (width > 0 && height > 0 && Math.ceil(width / 16) * Math.ceil(height / 16) <= 8704) {
          boxes(pos + 86, pos + size);
        }
      } else if (type === "avcC" && size >= 15) {
        const config = pos + 8;
        if (header[config] === 1 && header[config + 1] === 66 && header[config + 3] === 62) {
          const local: HeaderPatch[] = [{ offset: config + 3, before: 62, after: 42 }];
          let cursor = config + 6;
          const count = header[config + 5] & 31;
          let valid = count > 0;
          for (let i = 0; i < count; i++) {
            if (cursor + 2 > pos + size) { valid = false; break; }
            const length = header.readUInt16BE(cursor); cursor += 2;
            if (length < 4 || cursor + length > pos + size ||
              (header[cursor] & 31) !== 7 || header[cursor + 1] !== 66 || header[cursor + 3] !== 62) {
              valid = false; break;
            }
            local.push({ offset: cursor + 3, before: 62, after: 42 });
            cursor += length;
          }
          if (valid) patches.push(...local);
        }
      }
      pos += size;
    }
  }
  boxes(0, header.length);
  return patches;
}

/** Apply absolute file offsets even when Safari requests a small range or splits a header. */
export function brandedHeaderTransform(start: number, patches: HeaderPatch[]): Transform {
  let cursor = start;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      let output = chunk;
      for (const patch of patches) {
        const index = patch.offset - cursor;
        if (index >= 0 && index < chunk.length && chunk[index] === patch.before) {
          if (output === chunk) output = Buffer.from(chunk);
          output[index] = patch.after;
        }
      }
      cursor += chunk.length;
      callback(null, output);
    },
  });
}

const cached = new Map<string, { expires: number; patches: HeaderPatch[] }>();

export async function getBrandedHeaderPatches(
  key: string, size: number, read: (start: number, end: number) => Readable,
  normalize?: (header: Buffer) => Promise<Buffer>,
): Promise<HeaderPatch[]> {
  const prior = cached.get(key);
  if (prior && prior.expires > Date.now()) return prior.patches;
  const chunks: Buffer[] = [];
  for await (const chunk of read(0, Math.min(size - 1, 65_535))) chunks.push(Buffer.from(chunk));
  const header = Buffer.concat(chunks);
  let patches = legacyBrandedHeaderPatches(header);
  if (patches.length && normalize) {
    const init = await normalize(header);
    const moov = header.indexOf(Buffer.from("moov")) - 4;
    // Progressive byte ranges cannot change offsets. HLS uses its separate init
    // even when normalization changes header length.
    if (moov >= 0 && moov + header.readUInt32BE(moov) === init.length) {
      patches = [];
      for (let offset = 0; offset < init.length; offset++) {
        if (header[offset] !== init[offset]) patches.push({ offset, before: header[offset], after: init[offset] });
      }
    }
  }
  if (cached.size >= 256) cached.delete(cached.keys().next().value!);
  cached.set(key, { expires: Date.now() + 300_000, patches });
  return patches;
}

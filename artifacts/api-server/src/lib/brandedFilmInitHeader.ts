/** H.264 SPS metadata rewrite. No decoder, subprocess, or media-frame changes. */
class Bits {
  position = 0;
  constructor(readonly bytes: Buffer) {}
  read(count: number): number {
    if (this.position + count > this.bytes.length * 8) throw new Error("Truncated SPS");
    let value = 0;
    for (let i = 0; i < count; i++, this.position++) {
      value = value * 2 + ((this.bytes[this.position >> 3] >> (7 - (this.position & 7))) & 1);
    }
    return value;
  }
  ue(): number {
    let zeros = 0;
    while (this.read(1) === 0) if (++zeros > 30) throw new Error("Invalid SPS integer");
    return 2 ** zeros - 1 + this.read(zeros);
  }
  se(): number { const value = this.ue(); return value & 1 ? (value + 1) / 2 : -value / 2; }
  write32(position: number, value: number) {
    for (let i = 0; i < 32; i++) {
      const bit = position + i, mask = 1 << (7 - (bit & 7));
      this.bytes[bit >> 3] = (this.bytes[bit >> 3] & ~mask) |
        (Math.floor(value / 2 ** (31 - i)) % 2 ? mask : 0);
    }
  }
}

function normalizeSps(nal: Buffer, correctLevel: boolean): Buffer {
  if (nal.length < 4 || (nal[0] & 31) !== 7) throw new Error("Invalid SPS");
  const raw: number[] = [];
  // Strip emulation-prevention bytes before parsing bit fields.
  for (let i = 1; i < nal.length; i++) {
    if (i >= 3 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0 && nal[i + 1] <= 3) continue;
    raw.push(nal[i]);
  }
  const rbsp = Buffer.from(raw), bits = new Bits(rbsp);
  const profile = bits.read(8); bits.read(8); const level = bits.read(8); bits.ue();
  let changed = false;
  if (correctLevel && profile === 66 && level === 62) { rbsp[2] = 42; changed = true; }
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    const chroma = bits.ue();
    if (chroma > 3) throw new Error("Invalid SPS chroma format");
    if (chroma === 3) bits.read(1);
    bits.ue(); bits.ue(); bits.read(1);
    if (bits.read(1)) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (!bits.read(1)) continue;
        let last = 8, next = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next) next = (last + bits.se() + 256) % 256;
          last = next || last;
        }
      }
    }
  }
  bits.ue();
  const order = bits.ue();
  if (order === 0) bits.ue();
  else if (order === 1) {
    bits.read(1); bits.se(); bits.se();
    const count = bits.ue();
    if (count > 255) throw new Error("Invalid SPS order cycle");
    for (let i = 0; i < count; i++) bits.se();
  } else if (order !== 2) throw new Error("Invalid SPS order");
  bits.ue(); bits.read(1); bits.ue(); bits.ue();
  if (!bits.read(1)) bits.read(1);
  bits.read(1);
  if (bits.read(1)) { bits.ue(); bits.ue(); bits.ue(); bits.ue(); }
  if (bits.read(1)) {
    if (bits.read(1) && bits.read(8) === 255) { bits.read(16); bits.read(16); }
    if (bits.read(1)) bits.read(1);
    if (bits.read(1)) {
      bits.read(3); bits.read(1);
      if (bits.read(1)) { bits.read(8); bits.read(8); bits.read(8); }
    }
    if (bits.read(1)) { bits.ue(); bits.ue(); }
    if (bits.read(1)) {
      const units = bits.read(32), clockPosition = bits.position, clock = bits.read(32);
      // Leave valid 24/25/30/60fps declarations intact. Only the known
      // unrealistic legacy clock is changed; fragment timestamps remain exact.
      if (units > 0 && clock / (2 * units) > 120) {
        const corrected = units * 60;
        if (corrected > 0xffffffff) throw new Error("Invalid SPS clock");
        bits.write32(clockPosition, corrected); changed = true;
      }
    }
  }
  if (!changed) return nal;
  const escaped: number[] = [nal[0]];
  let zeros = 0;
  for (const byte of rbsp) {
    if (zeros >= 2 && byte <= 3) { escaped.push(3); zeros = 0; }
    escaped.push(byte); zeros = byte === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(escaped);
}

function rewriteConfig(box: Buffer, eligible: boolean): Buffer {
  if (box.length < 15 || box[8] !== 1) throw new Error("Invalid AVC configuration");
  const prefix = Buffer.from(box.subarray(0, 14));
  const correctLevel = eligible && box[9] === 66 && box[11] === 62;
  if (correctLevel) prefix[11] = 42;
  const parts: Buffer[] = [prefix];
  let cursor = 14;
  for (let i = 0; i < (box[13] & 31); i++) {
    if (cursor + 2 > box.length) throw new Error("Truncated AVC configuration");
    const size = box.readUInt16BE(cursor); cursor += 2;
    if (cursor + size > box.length) throw new Error("Truncated SPS configuration");
    const nal = normalizeSps(box.subarray(cursor, cursor + size), correctLevel);
    const length = Buffer.alloc(2); length.writeUInt16BE(nal.length);
    parts.push(length, nal); cursor += size;
  }
  parts.push(box.subarray(cursor)); // PPS and profile extensions are unchanged.
  const result = Buffer.concat(parts); result.writeUInt32BE(result.length);
  return result;
}

function rewriteBoxes(bytes: Buffer, eligible = false): Buffer {
  const result: Buffer[] = [];
  for (let pos = 0; pos < bytes.length;) {
    if (pos + 8 > bytes.length) throw new Error("Truncated initialization box");
    const size = bytes.readUInt32BE(pos), type = bytes.toString("ascii", pos + 4, pos + 8);
    if (size < 8 || pos + size > bytes.length) throw new Error("Invalid initialization box");
    const box = bytes.subarray(pos, pos + size);
    let prefix = 0, scoped = eligible;
    if (["moov", "trak", "mdia", "minf", "stbl"].includes(type)) prefix = 8;
    else if (type === "stsd") prefix = 16;
    else if (type === "avc1" || type === "avc3") {
      prefix = 86;
      if (size < prefix) throw new Error("Invalid AVC sample entry");
      const width = box.readUInt16BE(32), height = box.readUInt16BE(34);
      scoped = width > 0 && height > 0 && Math.ceil(width / 16) * Math.ceil(height / 16) <= 8704;
    }
    let rewritten = box;
    if (type === "avcC") rewritten = rewriteConfig(box, scoped);
    else if (prefix) {
      if (size < prefix) throw new Error("Invalid initialization container");
      rewritten = Buffer.concat([box.subarray(0, prefix), rewriteBoxes(box.subarray(prefix), scoped)]);
      rewritten.writeUInt32BE(rewritten.length);
    }
    result.push(rewritten); pos += size;
  }
  return Buffer.concat(result);
}

export function brandedInitHeader(header: Buffer): Buffer {
  for (let pos = 0; pos + 8 <= header.length;) {
    const size = header.readUInt32BE(pos);
    if (size < 8 || pos + size > header.length) throw new Error("Movie initialization truncated");
    if (header.toString("ascii", pos + 4, pos + 8) === "moov") {
      return rewriteBoxes(header.subarray(0, pos + size));
    }
    pos += size;
  }
  throw new Error("Movie initialization missing");
}

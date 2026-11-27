import { zstdDecompressSync } from 'node:zlib';
import { SourceFault } from './contracts.mjs';

// Frame walker adapted from Seroliya/session-history (MIT), scripts/lib/zstd.mjs.
// See THIRD_PARTY_NOTICES.md. Node's synchronous decoder consumes one frame only.
export function decodeZstdFrames(input: Buffer, limit: number) {
  const frames: Buffer[] = [];
  let cursor = 0;
  let total = 0;
  let partial = false;
  while (cursor < input.length) {
    if (cursor + 4 > input.length) { partial = true; break; }
    const magic = input.readUInt32LE(cursor);
    if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
      if (cursor + 8 > input.length) { partial = true; break; }
      const end = cursor + 8 + input.readUInt32LE(cursor + 4);
      if (end > input.length) { partial = true; break; }
      cursor = end;
      continue;
    }
    if (magic !== 0xfd2fb528 || cursor + 5 > input.length) { partial = true; break; }
    const descriptor = input[cursor + 4];
    const oneSegment = (descriptor >> 5) & 1;
    const sizeFlag = descriptor >> 6;
    let end = cursor + 5 + (oneSegment ? 0 : 1) + [0, 1, 2, 4][descriptor & 3]
      + (sizeFlag === 0 ? oneSegment : [0, 2, 4, 8][sizeFlag]);
    let finished = false;
    while (end + 3 <= input.length) {
      const block = input.readUIntLE(end, 3);
      const type = (block >> 1) & 3;
      if (type === 3) break;
      end += 3 + (type === 1 ? 1 : block >>> 3);
      if (block & 1) {
        if (descriptor & 4) end += 4;
        finished = end <= input.length;
        break;
      }
    }
    if (!finished) { partial = true; break; }
    if (total >= limit || frames.length >= 250_000) throw new SourceFault('decoded_limit');
    let decoded: Buffer;
    try {
      decoded = zstdDecompressSync(input.subarray(cursor, end), { maxOutputLength: limit - total });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new SourceFault('decoded_limit');
      partial = true;
      break;
    }
    frames.push(decoded);
    total += decoded.length;
    cursor = end;
  }
  if (!frames.length) throw new SourceFault('invalid_zstd');
  return { bytes: Buffer.concat(frames, total), partial };
}

// Server-side image checks. The browser's word is never taken for what a file is: the declared type must match the file's
// signature, and the pixel dimensions are read from the file itself (JPEG SOF, PNG IHDR, WebP VP8/VP8L/VP8X headers).
import crypto from 'node:crypto';
import { bad } from './util.ts';

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
export interface CheckedImage { mime: ImageMime; buf: Buffer; width: number; height: number; size: number; sha256: string }

const MIMES: ImageMime[] = ['image/jpeg', 'image/png', 'image/webp'];

/** what the file's own bytes say it is */
export function sniff(buf: Buffer): ImageMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function dimensions(buf: Buffer, mime: ImageMime): { width: number; height: number } | null {
  try {
    if (mime === 'image/png') {
      if (buf.toString('latin1', 12, 16) !== 'IHDR') return null;
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mime === 'image/webp') {
      const kind = buf.toString('latin1', 12, 16);
      if (kind === 'VP8 ') {   // lossy: frame tag (3 bytes) + start code 9d 01 2a + 14-bit width/height
        if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (kind === 'VP8L') {   // lossless: signature 0x2f, then 14-bit (width-1) and (height-1)
        if (buf[20] !== 0x2f) return null;
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      return null;
    }
    // JPEG: walk the segments to the first start-of-frame marker
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return null;
  } catch { return null; }
}

export interface ImageLimits { maxBytes: number; minSide: number; maxSide: number; label: string }

/** accepts a data URL (data:image/jpeg;base64,…) and returns the checked bytes, or answers 400 */
export function checkImage(dataUrl: unknown, lim: ImageLimits): CheckedImage {
  if (typeof dataUrl !== 'string') bad(`${lim.label}: no image was received.`);
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl as string);
  if (!m) bad(`${lim.label} must be a JPEG, PNG or WebP image.`);
  const declared = m![1] as ImageMime;
  const buf = Buffer.from(m![2], 'base64');
  if (!buf.length) bad(`${lim.label} is empty.`);
  if (buf.length > lim.maxBytes) bad(`${lim.label} is too large (${Math.ceil(buf.length / 1024)} KB; the limit is ${Math.floor(lim.maxBytes / 1024)} KB).`);
  const actual = sniff(buf);
  if (!actual || !MIMES.includes(actual)) bad(`${lim.label} is not a valid JPEG, PNG or WebP image.`);
  if (actual !== declared) bad(`${lim.label} says it is ${declared} but the file is ${actual}.`);
  const d = dimensions(buf, actual!);
  if (!d || !d.width || !d.height) bad(`${lim.label} could not be read as an image.`);
  if (Math.min(d!.width, d!.height) < lim.minSide) bad(`${lim.label} is too small (${d!.width}×${d!.height}; at least ${lim.minSide} pixels on each side).`);
  if (Math.max(d!.width, d!.height) > lim.maxSide) bad(`${lim.label} is too large (${d!.width}×${d!.height}; at most ${lim.maxSide} pixels on each side).`);
  return { mime: actual!, buf, width: d!.width, height: d!.height, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

export const LIMITS = {
  profile: { maxBytes: 1024 * 1024, minSide: 128, maxSide: 2048, label: 'Profile photo' },
  selfie: { maxBytes: 600 * 1024, minSide: 160, maxSide: 1600, label: 'Selfie' },
  thumb: { maxBytes: 64 * 1024, minSide: 32, maxSide: 320, label: 'Thumbnail' },
} satisfies Record<string, ImageLimits>;

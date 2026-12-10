import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { md5 } from '@noble/hashes/legacy.js';
import { hmac } from '@noble/hashes/hmac.js';
import { scrypt } from '@noble/hashes/scrypt.js';

const algos: Record<string, any> = { sha256, md5 };
const bytes = (d: string | Uint8Array) => (typeof d === 'string' ? new TextEncoder().encode(d) : d);
const digester = (h: any) => {
  const api = { update(d: string | Uint8Array) { h.update(bytes(d)); return api; }, digest(enc?: string): any { const b = Buffer.from(h.digest()); return enc ? b.toString(enc as any) : b; } };
  return api;
};
const crypto = {
  randomBytes: (n: number) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n))),
  createHash: (a: string) => digester(algos[a].create()),
  createHmac: (a: string, key: string | Uint8Array) => digester(hmac.create(algos[a], bytes(key))),
  scryptSync: (pw: string, salt: Uint8Array, len: number, o: { N: number; r: number; p: number }) => Buffer.from(scrypt(bytes(pw), salt, { N: o.N, r: o.r, p: o.p, dkLen: len })),
  timingSafeEqual: (a: Uint8Array, b: Uint8Array) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; },
};
export default crypto;

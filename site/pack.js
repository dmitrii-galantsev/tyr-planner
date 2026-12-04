// Bit packing for share links: numbers in as few bits as they need, text in 6 bits a character when it
// can be, repeated text written once. Used by build links (sharing.js) and replay links (share-code.js).
export const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
// The characters text is written in; anything else goes out as an escape and its code point.
const TEXT6 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 _-.'*|[]!?()~^:,&#+=@/";
const ESC = TEXT6.length;

// Names are mostly letters, and some letters far more than others: a fixed prefix code built from English
// letter frequencies (capitals a third as common, digits and space in between) makes "e" 3 bits and "Q" 12.
// The weights are part of the link format: don't change them.
const LOWER = { e: 127, t: 91, a: 82, o: 75, i: 70, n: 67, s: 63, h: 61, r: 60, d: 43, l: 40, c: 28, u: 28, m: 24, w: 24, f: 22, g: 20, y: 20, p: 19, b: 15, v: 10, k: 8, j: 2, x: 2, q: 1, z: 1 };
const WEIGHTS = [...TEXT6, ''].map((c) => (LOWER[c] ?? (LOWER[c.toLowerCase()] != null ? LOWER[c.toLowerCase()] / 3 : c === ' ' ? 40 : /\d/.test(c) ? 8 : 2)) + 1);
const CODE = (() => {
  // Huffman lengths, then canonical codes (shortest first, ties in TEXT6 order)
  let nodes = WEIGHTS.map((w, i) => ({ w, syms: [i] }));
  const len = new Array(WEIGHTS.length).fill(0);
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.w - b.w || a.syms[0] - b.syms[0]);
    const [a, b] = nodes.splice(0, 2);
    for (const i of [...a.syms, ...b.syms]) len[i]++;
    nodes.push({ w: a.w + b.w, syms: [...a.syms, ...b.syms].sort((x, y) => x - y) });
  }
  const order = WEIGHTS.map((_, i) => i).sort((a, b) => len[a] - len[b] || a - b);
  const enc = new Array(WEIGHTS.length), dec = new Map();
  let code = 0, prev = len[order[0]];
  for (const i of order) { code <<= len[i] - prev; prev = len[i]; enc[i] = [code, len[i]]; dec.set(`${len[i]}:${code}`, i); code++; }
  return { enc, dec };
})();

export class BitWriter {
  constructor() { this.out = []; this.acc = 0; this.n = 0; this.seen = new Map(); }
  bits(value, count) {
    if (this.tally) this.tally[this.mark] = (this.tally[this.mark] ?? 0) + count; // optional: bits per label, for measuring
    for (let i = count - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | (Math.floor(value / 2 ** i) & 1);
      if (++this.n === 8) { this.out.push(this.acc); this.acc = 0; this.n = 0; }
    }
    return this;
  }
  bit(on) { return this.bits(on ? 1 : 0, 1); }
  /** a non-negative integer: groups of `k` bits, each followed by a "more" bit */
  u(value, k = 4) {
    let v = Math.max(0, Math.round(Number(value) || 0));
    const groups = [];
    do { groups.push(v % 2 ** k); v = Math.floor(v / 2 ** k); } while (v > 0);
    groups.forEach((g, i) => { this.bits(g, k); this.bit(i < groups.length - 1); });
    return this;
  }
  /** a signed integer */
  s(value, k = 4) { const v = Math.round(Number(value) || 0); return this.u(v < 0 ? -2 * v - 1 : 2 * v, k); }
  /** text: each character in the prefix code above, or an escape and its code point */
  text(value) {
    const chars = [...String(value ?? '')];
    this.u(chars.length);
    for (const c of chars) {
      const i = TEXT6.indexOf(c);
      if (i >= 0) this.bits(...CODE.enc[i]);
      else this.bits(...CODE.enc[ESC]).u(c.codePointAt(0), 7);
    }
    return this;
  }
  /** text that may come up again in the same link (clan names, map names): later copies cost a few bits */
  str(value, dict = []) {
    const str = String(value ?? '');
    const known = dict.indexOf(str);
    if (known >= 0) return this.u(known + 1, 3).bit(0);
    const seen = this.seen.get(str);
    if (seen != null) return this.u(seen + 1, 3).bit(1);
    this.seen.set(str, this.seen.size);
    return this.u(0, 3).text(str);
  }
  bytes() { return Uint8Array.from(this.n ? [...this.out, this.acc << (8 - this.n)] : this.out); }
}

export class BitReader {
  constructor(bytes) { this.bytesIn = bytes; this.pos = 0; this.seen = []; }
  get left() { return this.bytesIn.length * 8 - this.pos; }
  bits(count) {
    if (count > this.left) throw new Error('share code ends early');
    let v = 0;
    for (let i = 0; i < count; i++, this.pos++) v = v * 2 + ((this.bytesIn[this.pos >> 3] >> (7 - (this.pos & 7))) & 1);
    return v;
  }
  bit() { return this.bits(1) === 1; }
  u(k = 4) {
    let v = 0, scale = 1, more = true;
    for (let i = 0; more; i++) {
      if (i > 12) throw new Error('bad number');
      v += this.bits(k) * scale; scale *= 2 ** k; more = this.bit();
    }
    return v;
  }
  s(k = 4) { const v = this.u(k); return v % 2 ? -(v + 1) / 2 : v / 2; }
  text() {
    const n = this.u();
    if (n > 4000) throw new Error('bad text');
    let s = '';
    for (let i = 0; i < n; i++) {
      let code = 0, len = 0, sym;
      while ((sym = CODE.dec.get(`${len}:${code}`)) == null) { if (++len > 24) throw new Error('bad text'); code = code * 2 + this.bits(1); }
      if (sym !== ESC) { s += TEXT6[sym]; continue; }
      const cp = this.u(7);
      if (cp > 0x10ffff) throw new Error('bad text');
      s += String.fromCodePoint(cp);
    }
    return s;
  }
  str(dict = []) {
    const i = this.u(3);
    if (i === 0) { const s = this.text(); this.seen.push(s); return s; }
    const from = this.bit() ? this.seen : dict;
    if (from[i - 1] == null) throw new Error('bad text reference');
    return from[i - 1];
  }
}

/** Bytes as base64url without padding: as many characters as the bits need, no more. */
export function toB64(bytes, bitLength = bytes.length * 8) {
  let s = '';
  for (let pos = 0; pos < bitLength; pos += 6) {
    let v = 0;
    for (let i = 0; i < 6; i++) { const p = pos + i; v = v * 2 + (p < bytes.length * 8 ? (bytes[p >> 3] >> (7 - (p & 7))) & 1 : 0); }
    s += B64[v];
  }
  return s;
}

export function fromB64(s) {
  const out = new Uint8Array(Math.ceil((s.length * 6) / 8));
  let pos = 0;
  for (const ch of s) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error('bad share code');
    for (let i = 5; i >= 0; i--, pos++) if ((v >> i) & 1) out[pos >> 3] |= 1 << (7 - (pos & 7));
  }
  return out;
}

/** The writer's bits as base64url, trimmed to the bits actually written. */
export function writerToB64(w) { return toB64(w.bytes(), w.out.length * 8 + w.n); }

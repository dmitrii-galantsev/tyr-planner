// Reading Unreal's bit streams: bits come least significant first, multi-byte values are little-endian.

export class ReplayError extends Error {}

const utf16 = new TextDecoder('utf-16le');
const utf8 = new TextDecoder('utf-8');
const MAX_STRING = 1 << 20; // characters; longer means the stream is misread
// Reinterprets 32 bits as a float (both views share the platform's byte order, so any order works).
const word = new Uint32Array(1);
const float = new Float32Array(word.buffer);

export class BitReader {
  constructor(buf, start = 0, end = buf.length * 8) {
    this.buf = buf; this.pos = start; this.end = end;
  }
  get left() { return this.end - this.pos; }
  atEnd() { return this.pos >= this.end; }
  need(n) { if (this.pos + n > this.end) throw new ReplayError('read past end'); }
  bit() {
    if (this.pos >= this.end) throw new ReplayError('read past end');
    const b = (this.buf[this.pos >> 3] >> (this.pos & 7)) & 1;
    this.pos++;
    return b;
  }
  // n <= 32 bits as an unsigned number. Up to 24 bits come from one 4-byte window (bytes past the buffer read as 0).
  bits(n) {
    this.need(n);
    if (n > 24) return this.bits(16) + this.bits(n - 16) * 65536;
    const buf = this.buf, i = this.pos >> 3;
    const window = buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24);
    const v = (window >>> (this.pos & 7)) & ((1 << n) - 1);
    this.pos += n;
    return v;
  }
  byte() { return this.bits(8); }
  u16() { return this.bits(16); }
  u32() { return this.bits(32); }
  i32() { return this.bits(32) | 0; }
  u64() { const lo = this.u32(); const hi = this.u32(); return hi * 2 ** 32 + lo; }
  f32() { word[0] = this.bits(32); return float[0]; }
  bytes(n) {
    this.need(n * 8);
    if ((this.pos & 7) === 0) {
      const s = this.pos >> 3; this.pos += n * 8;
      return this.buf.subarray(s, s + n);
    }
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = this.bits(8);
    return out;
  }
  skip(n) { this.need(n); this.pos += n; }
  // FArchive::SerializeIntPacked: 7 bits per byte, the low bit says another byte follows.
  intPacked() {
    let v = 0, mul = 1;
    for (let i = 0; i < 6; i++) {
      const b = this.byte();
      v += (b >> 1) * mul; mul *= 128;
      if (!(b & 1)) return v;
    }
    throw new ReplayError('bad packed int');
  }
  // FArchive::SerializeInt: a value below max in as few bits as max needs, stopping early when the next bit would pass it.
  serInt(max) {
    let v = 0;
    for (let mask = 1; v + mask < max && mask < 2 ** 32; mask *= 2) {
      if (this.bit()) v += mask;
    }
    return v;
  }
  // FString: an i32 length including the terminator, negative for UTF-16.
  string() {
    const n = this.i32();
    if (n === 0) return '';
    if (n < 0) {
      const len = -n;
      if (len > MAX_STRING) throw new ReplayError('bad string');
      return utf16.decode(this.bytes(len * 2).subarray(0, len * 2 - 2));
    }
    if (n > MAX_STRING) throw new ReplayError('bad string');
    return utf8.decode(this.bytes(n).subarray(0, n - 1));
  }
  // The next nbits as their own reader, skipped here.
  sub(nbits) { this.need(nbits); const r = new BitReader(this.buf, this.pos, this.pos + nbits); this.pos += nbits; return r; }
}

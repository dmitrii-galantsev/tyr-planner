// Unreal's local replay format, read far enough to see every actor's replicated properties: the file's chunks,
// the stream's frames, their packets and bunches, the NetGUIDs that name objects and the net field exports that
// name properties. What the properties mean is site/replay/properties.js.
import { BitReader, ReplayError } from './bits.js';
import { onProperty, onRpc } from './properties.js';

const FILE_MAGIC = 0x1CA2E27F; // FLocalFileNetworkReplayStreamer
const HEADER_MAGIC = 0x2CF5A13D; // NETWORK_DEMO_MAGIC
const MIN_HEADER_VERSION = 19; // HISTORY_USE_CUSTOM_VERSION: the oldest network version this reads
const CHUNK = { header: 0, replayData: 1 }; // checkpoints (2) and events (3) are not needed
const CUSTOM_VERSION_BITS = 20 * 8; // a 16-byte GUID and an i32
// EReplayHeaderFlags
const HAS_STREAMING_FIXES = 2; // packets carry the level they were seen in
const GAME_SPECIFIC_FRAME_DATA = 8; // frames carry game data before their packets
const MAX_PACKET = 1 << 16;
const MAX_BUNCH_BITS = 2048 * 8; // a bunch's size is serialized below this
const CLOSE_REASONS = 15; // EChannelCloseReason::MAX
const MAX_GUIDS = 2048; // in one NetGUID bunch
const MAX_OUTER_DEPTH = 16;
// FNames sent as an EName index instead of a string; only the channel names matter here.
const ENAMES = { 102: 'Actor', 255: 'Control', 256: 'Voice' };
// NetGUID 1 means "the object's export follows here".
const DEFAULT_GUID = 1;
// NetGUID export flags
const HAS_PATH = 1;
const HAS_CHECKSUM = 4;

// The file: its magic, info (length, changelist, start time, compression) and the chunks that follow.
function readChunks(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length < 64 || dv.getUint32(0, true) !== FILE_MAGIC) throw new ReplayError('not a UE replay file');
  const r = new BitReader(buf, 8 * 8); // after the magic and the file version
  r.skip(r.i32() * CUSTOM_VERSION_BITS);
  const info = {};
  info.lengthMs = r.u32(); r.u32(); /* network version */ info.changelist = r.u32();
  r.string(); // friendly name
  r.u32(); /* still recording */ info.timestamp = r.u64();
  info.compressed = r.u32(); info.encrypted = r.u32();
  r.skip(r.u32() * 8); // encryption key
  const chunks = [];
  while (r.left >= 64) {
    const type = r.u32(); const size = r.i32();
    const start = r.pos >> 3;
    if (size < 0 || start + size > buf.length) throw new ReplayError('truncated chunk');
    chunks.push({ type, start, size });
    r.pos += size * 8;
  }
  return { info, chunks };
}

// FNetworkDemoHeader: the levels played and the flags that shape every frame.
function readHeader(r) {
  if (r.u32() !== HEADER_MAGIC) throw new ReplayError('bad replay header magic');
  const version = r.u32();
  if (version < MIN_HEADER_VERSION) throw new ReplayError('unsupported replay header version ' + version);
  r.skip(r.i32() * CUSTOM_VERSION_BITS);
  r.skip(3 * 32); // network checksum, engine and game network versions
  r.skip(128); // GUID
  r.skip(32); r.u16(); r.u32(); r.string(); // engine version: major, minor, patch, changelist, branch
  r.skip(96); // package file versions (UE4, UE5) and licensee version
  const levels = [];
  for (let i = r.u32(); i > 0; i--) levels.push([r.string(), r.u32()]);
  const flags = r.u32();
  for (let i = r.u32(); i > 0; i--) r.string(); // game-specific data
  return { levels, flags };
}

/** The stream's actors with their decoded properties (site/replay/properties.js), plus the header and file info. */
export function readStream(buf) {
  const { info, chunks } = readChunks(buf);
  if (info.compressed || info.encrypted) throw new ReplayError('compressed/encrypted replays are not supported');
  const hc = chunks.find((c) => c.type === CHUNK.header);
  if (!hc) throw new ReplayError('replay has no header chunk');
  const header = readHeader(new BitReader(buf, hc.start * 8, (hc.start + hc.size) * 8));
  const st = {
    header, info, time: undefined, stats: { frames: 0, packets: 0, bunchErrors: 0, packetErrors: 0 },
    groupByPath: new Map(), groupByIdx: new Map(), guidPath: new Map(), guidGroup: new Map(),
    channels: new Map(), actors: [],
  };
  for (const c of chunks) {
    if (c.type !== CHUNK.replayData) continue;
    const r = new BitReader(buf, c.start * 8, (c.start + c.size) * 8);
    r.skip(64); // start and end time
    const len = r.u32();
    r.skip(32); // uncompressed size
    if (r.pos + len * 8 > r.end) throw new ReplayError('truncated replay data chunk');
    const dr = new BitReader(buf, r.pos, r.pos + len * 8);
    while (!dr.atEnd()) readFrame(dr, st);
  }
  if (!st.stats.frames) throw new ReplayError('replay contains no frames');
  return st;
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------
function readFrame(r, st) {
  const flags = st.header.flags;
  r.i32(); // level index
  st.time = r.f32();
  st.stats.frames++;
  readNetFieldExports(r, st);
  readNetExportGuids(r, st);
  for (let i = r.intPacked(); i > 0; i--) { r.string(); r.string(); r.skip(10 * 64); } // streamed levels: name, name to load, FTransform (doubles)
  for (;;) { // external data: bit count, NetGUID, bits
    const nb = r.intPacked(); if (!nb) break;
    r.intPacked(); r.skip(Math.ceil(nb / 8) * 8);
  }
  if (flags & GAME_SPECIFIC_FRAME_DATA) { const skip = r.u64(); if (skip > 0) r.skip(skip * 8); }
  for (;;) {
    if (flags & HAS_STREAMING_FIXES) r.intPacked(); // seen level index
    const size = r.i32();
    if (size === 0) break;
    if (size < 0 || size > MAX_PACKET) throw new ReplayError('bad packet size ' + size);
    const pk = r.sub(size * 8);
    st.stats.packets++;
    try { readPacket(pk, st); } catch (e) { if (!(e instanceof ReplayError)) throw e; st.stats.packetErrors++; }
  }
}

// ---------------------------------------------------------------------------
// Net field exports: a property group per class (path), and its properties' names by handle
// ---------------------------------------------------------------------------
const leafName = (path) => path.slice(Math.max(path.lastIndexOf('.'), path.lastIndexOf('/')) + 1);

// The group with index idx: a new one when it comes with its path, else one announced before.
function fieldGroup(st, idx, path) {
  if (path == null) return st.groupByIdx.get(idx);
  let g = st.groupByPath.get(path);
  if (!g) { g = { path, fields: [], leaf: leafName(path) }; st.groupByPath.set(path, g); }
  st.groupByIdx.set(idx, g);
  return g;
}

// One FNetFieldExport: handle, compatible checksum, name (an EName index or a string and its number).
function readFieldExport(r, g) {
  if (!r.byte()) return; // not exported
  const handle = r.intPacked(); r.u32();
  let name;
  if (r.byte()) name = 'hc' + r.intPacked(); else { name = r.string(); r.skip(32); }
  if (g) g.fields[handle] = name;
}

function readNetFieldExports(r, st) {
  for (let n = r.intPacked(); n > 0; n--) {
    const idx = r.intPacked();
    let path = null;
    let count = null;
    if (r.intPacked() === 1) { path = r.string(); count = r.intPacked(); } // path and export count
    const g = fieldGroup(st, idx, path);
    if (g && count != null) g.count = count; // RPC field headers are bounded by it
    readFieldExport(r, g);
  }
}

// ---------------------------------------------------------------------------
// NetGUIDs: objects by number; an export gives a number its path (and its outer's)
// ---------------------------------------------------------------------------
function readObject(r, st, exporting, depth = 0) {
  if (depth > MAX_OUTER_DEPTH) return 0;
  const guid = r.intPacked();
  if (guid === 0) return 0;
  if (guid === DEFAULT_GUID || exporting) {
    const flags = r.byte();
    if (flags & HAS_PATH) {
      readObject(r, st, true, depth + 1); // outer
      const path = r.string();
      if (flags & HAS_CHECKSUM) r.u32();
      if (exporting) st.guidPath.set(guid, path);
    }
  }
  return guid;
}

function readNetExportGuids(r, st) {
  for (let n = r.intPacked(); n > 0; n--) readObject(r.sub(r.i32() * 8), st, true);
}

// A bunch's exports: NetGUIDs, or net field exports in the same format as in frames but sized differently.
function readBunchExports(r, st) {
  if (r.bit()) {
    for (let n = r.u32(); n > 0; n--) {
      const idx = r.intPacked();
      let path = null;
      if (r.bit()) { path = r.string(); r.u32(); }
      readFieldExport(r, fieldGroup(st, idx, path));
    }
    return;
  }
  const n = r.i32();
  if (n > MAX_GUIDS) return;
  for (let i = 0; i < n; i++) readObject(r, st, true);
}

// ---------------------------------------------------------------------------
// Packets and bunches
// ---------------------------------------------------------------------------
function readFName(r) {
  if (r.bit()) { const idx = r.intPacked(); return ENAMES[idx] ?? 'n' + idx; }
  const s = r.string(); r.skip(32); return s;
}

// A packet's last byte holds a 1 bit after the data: everything after it is padding.
function readPacket(pk, st) {
  let last = pk.buf[(pk.end >> 3) - 1];
  if (!last) throw new ReplayError('packet with zero last byte');
  let bits = pk.end - pk.pos - 1;
  while (!(last & 0x80)) { last = (last << 1) & 0xff; bits--; }
  const r = new BitReader(pk.buf, pk.pos, pk.pos + bits);
  while (!r.atEnd()) {
    const b = {};
    const control = r.bit();
    b.open = control ? r.bit() : 0;
    b.close = control ? r.bit() : 0;
    if (b.close) r.serInt(CLOSE_REASONS);
    r.bit(); // replication paused
    b.reliable = r.bit();
    b.ch = r.intPacked();
    b.hasExports = r.bit();
    b.hasMustMap = r.bit();
    b.partial = r.bit();
    b.partialInit = b.partial ? r.bit() : 0;
    b.partialFinal = b.partial ? r.bit() : 0;
    if (b.reliable || b.open) b.chName = readFName(r);
    const data = r.sub(r.serInt(MAX_BUNCH_BITS));
    try { readBunch(b, data, st); } catch (e) {
      if (!(e instanceof ReplayError)) throw e;
      st.stats.bunchErrors++;
    }
  }
}

function copyBits(src, srcBit, n, dst, dstBit) {
  for (let i = 0; i < n; i++) {
    if ((src[(srcBit + i) >> 3] >> ((srcBit + i) & 7)) & 1) dst[(dstBit + i) >> 3] |= 1 << ((dstBit + i) & 7);
  }
}

// Opens and closes channels, and joins partial bunches (a large one split over packets) before reading them.
function readBunch(b, data, st) {
  if (b.hasExports) readBunchExports(data, st);
  let chan = st.channels.get(b.ch);
  if ((b.open && (!b.partial || b.partialInit)) || (!chan && b.reliable)) {
    chan = { name: b.chName, actor: null, partial: null };
    st.channels.set(b.ch, chan);
  } else if (!chan) return;
  if (b.partial) {
    if (b.partialInit) chan.partial = { segs: [], bits: 0 };
    const p = chan.partial;
    if (!p) return;
    p.segs.push([data.buf, data.pos, data.left]); p.bits += data.left;
    if (!b.partialFinal) return;
    const out = new Uint8Array((p.bits + 7) >> 3); let o = 0;
    for (const [sb, pos, len] of p.segs) { copyBits(sb, pos, len, out, o); o += len; }
    chan.partial = null;
    data = new BitReader(out, 0, p.bits);
  }
  try { readActorBunch(b, data, chan, st); } finally {
    if (b.close) st.channels.delete(b.ch);
  }
}

// An optional FVector_NetQuantize of a spawn (location, scale, velocity), skipped: quantized with a bit count
// per component (0 meaning full doubles or floats), or full doubles.
function skipSpawnVector(r) {
  if (!r.bit()) return;
  if (r.bit()) {
    const info = r.serInt(128); const componentBits = info & 63;
    r.skip(componentBits > 0 ? componentBits * 3 : ((info >> 6) ? 3 * 64 : 3 * 32));
  } else r.skip(3 * 64);
}

// The first bunch of an actor channel spawns the actor: its NetGUID and, for dynamic actors, archetype and spawn info.
function spawnActor(r, st) {
  const a = { guid: readObject(r, st, false), arch: 0, props: {}, tags: new Set(), ammo: [] };
  const dynamic = a.guid > 0 && !(a.guid & 1); // static (level-placed) NetGUIDs are odd
  if (r.atEnd() && dynamic) return null;
  if (dynamic) {
    a.arch = readObject(r, st, false);
    readObject(r, st, false); // level
    skipSpawnVector(r); // location
    if (r.bit()) { for (let i = 0; i < 3; i++) if (r.bit()) r.skip(16); } // rotation: pitch, yaw, roll, each optional
    skipSpawnVector(r); skipSpawnVector(r); // scale, velocity
  }
  let p = st.guidPath.get(a.arch) || st.guidPath.get(a.guid) || '';
  if (p.startsWith('Default__')) p = p.slice(9);
  a.cls = p;
  return a;
}

// An actor bunch: content blocks, each the actor's own properties or one of its subobjects'.
function readActorBunch(b, r, chan, st) {
  if (chan.name !== 'Actor') return;
  if (b.hasMustMap) for (let n = r.u16(); n > 0; n--) r.intPacked(); // NetGUIDs the client must load first
  if (!chan.actor) {
    if (!b.open) return;
    const a = spawnActor(r, st);
    if (!a) return;
    chan.actor = a;
    st.actors.push(a);
  }
  while (!r.atEnd()) {
    const hasRepLayout = r.bit();
    const isActor = r.bit();
    let classGuid;
    if (isActor) classGuid = chan.actor.arch || chan.actor.guid;
    else {
      const g = readObject(r, st, false);
      if (r.bit()) classGuid = g; // stably named subobject
      else {
        let deleted = false;
        if (r.bit()) { deleted = true; r.skip(8); } // destroy flags
        let cls = 0;
        if (!deleted) { cls = readObject(r, st, false); if (!cls) deleted = true; }
        if (deleted) continue;
        if (!r.bit()) readObject(r, st, false); // outer, unless it is the actor
        classGuid = cls;
      }
    }
    const nb = r.intPacked();
    if (nb === 0) continue;
    const pr = r.sub(nb);
    if (hasRepLayout) readProperties(pr, classGuid, chan.actor, st);
    readRpcs(pr, classGuid, chan.actor, st);
  }
}

// ---------------------------------------------------------------------------
// Properties: handle, bit count and value, named by the class's net field export group
// ---------------------------------------------------------------------------
// The group for an object's class. Groups are named after classes (and Default__ objects after theirs).
function groupForGuid(guid, st) {
  const hit = st.guidGroup.get(guid);
  if (hit && (hit.g || hit.groups === st.groupByPath.size)) return hit.g; // misses are retried once new groups arrive
  const path = st.guidPath.get(guid);
  let g = null;
  if (path) {
    let want = leafName(path);
    if (want.startsWith('Default__')) want = want.slice(9);
    for (const gg of st.groupByPath.values()) if (gg.leaf === want) { g = gg; break; }
    // Attribute sets are named after what they hold (VehicleStatsAttributeSet), their classes the other way round (TyrAttributeSetVehicleStats).
    if (!g && want.endsWith('AttributeSet')) g = st.groupByPath.get('/Script/Tyr.TyrAttributeSet' + want.slice(0, -'AttributeSet'.length)) ?? null;
    if (!g) { // e.g. ASC sub-object named "AbilitySystemComponent" whose class is a derived group
      for (const gg of st.groupByPath.values()) if (gg.leaf.endsWith(want) && gg.leaf !== want && gg.path.startsWith('/Script')) { g = gg; break; }
    }
  }
  st.guidGroup.set(guid, { g, groups: st.groupByPath.size });
  return g;
}

// A handle's name; derived classes share their parent's layout, so a sibling group may name it.
function fieldName(st, g, h) {
  if (g.fields[h]) return g.fields[h];
  if (!g.alias) {
    g.alias = [];
    for (const o of st.groupByPath.values()) if (o !== g && o.leaf !== g.leaf && (o.leaf.endsWith(g.leaf) || g.leaf.endsWith(o.leaf)) && o.path.startsWith('/Script')) g.alias.push(o);
  }
  for (const o of g.alias) if (o.fields[h]) return o.fields[h];
  return null;
}

// Remote calls after the properties: field headers into the class's ClassNetCache (a bounded int, then the
// payload's bit count). Only the calls properties.js wants are decoded; a bad one ends this object's calls.
function readRpcs(r, classGuid, actor, st) {
  if (r.atEnd()) return;
  const g = groupForGuid(classGuid, st);
  const cache = g && st.groupByPath.get(g.path + '_ClassNetCache');
  if (!cache) return;
  try {
    while (!r.atEnd()) {
      const name = cache.fields[r.serInt(Math.max(cache.count ?? cache.fields.length, 2))];
      const pr = r.sub(r.intPacked());
      const fn = name && st.groupByPath.get(`${g.path}:${name}`);
      if (fn) onRpc(st, actor, g.leaf, name, pr, fn);
    }
  } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    st.stats.rpcErrors = (st.stats.rpcErrors ?? 0) + 1;
  }
}

function readProperties(r, classGuid, actor, st) {
  const g = groupForGuid(classGuid, st);
  if (!g) return;
  r.bit(); // checksum flag
  for (;;) {
    const h = r.intPacked() - 1; // handles start at 1; 0 ends the list
    if (h < 0) break;
    const nbits = r.intPacked();
    if (nbits === 0) continue;
    const pr = r.sub(nbits);
    const name = fieldName(st, g, h);
    if (name) onProperty(st, actor, g.leaf, name, h, pr);
  }
}

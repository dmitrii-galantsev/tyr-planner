// What the replicated properties of Tyr's actors mean: player records and states (name, team, tank, keystone,
// shells, party, deaths), the game state (match id, mode, phases), team health pools, attribute sets (every
// stat's base and current value) and ability systems (gameplay tags: talents taken, components).
import { ReplayError } from './bits.js';

const TAG_NODE_GROUP = 'NetworkGameplayTagNodeIndex'; // its field names are the gameplay tags, by net index
const NO_TAG = 0xFFFF; // INDEX_NONE as a 16-bit net index
const ATTRIBUTE_SET = 'TyrAttributeSet';
const MAX_VALUES = 24; // distinct current values kept per attribute
const TAG_COUNT_BITS = 5; // FMinimalReplicationTagCountMap's tag count
const MAX_TAG_ARRAY = 64;
const DISCONNECTED = 2; // EConnectionState
const PING_SCALE = 4; // CompressedPing is the ping / 4

// FGameplayTag: a valid bit and its packed net index; -1 for none.
function tagIndex(r) {
  if (!r.bit()) return -1;
  const i = r.intPacked();
  return i === NO_TAG ? -1 : i;
}

export function tagName(st, i) {
  if (i < 0) return null;
  const g = st.groupByPath.get(TAG_NODE_GROUP);
  const n = g && g.fields[i];
  return n || 'unknown-tag-' + i;
}

/**
 * Records one property on its actor. `group` is the class's net field export group name, `h` the property's handle.
 * Player records and states keep what the match result needs in a.props; series (pings, phases, health) keep times.
 */
export function onProperty(st, a, group, name, h, pr) {
  if (group === 'BP_PlayerRecord_C' || group === 'BP_LobbyPlayerRecord_C') {
    a.kind = 'record'; a.lobby = group === 'BP_LobbyPlayerRecord_C';
    if (name === 'Owner') a.props.isRecorder = true; // only the recording client owns its record
    else if (name === 'PlayerName') a.props.name = pr.string();
    else if (name === 'TeamId') a.props.team = pr.byte();
    else if (name === 'VehicleTag') a.props.vehicle = tagName(st, tagIndex(pr));
    else if (name === 'Keystonetalenttag') a.props.keystone = tagName(st, tagIndex(pr));
    else if (name === 'AmmunitionTagContainer') readTagArray(st, a, pr);
    else if (name === 'PartyId') a.props.party = pr.string() || null;
    else if (name === 'PlayerClan') a.props.clan = pr.string() || null;
    else if (name === 'PlayerTitle') a.props.title = tagIndex(pr); // resolved at the end: its name may come later
    else if (name === 'PlayerTitleMasteryLevel' && pr.left === 32) a.props.titleLevel = pr.u32();
    else if (name === 'bIsAlive') alive(st, a, pr.bit());
    else if (name === 'ConnectionState') { if (pr.bits(pr.left) === DISCONNECTED) a.props.leftAt ??= st.time; }
  } else if (group === 'BP_TyrPlayerState_C' || group === 'BP_TyrLobbyPlayerState_C') {
    a.kind = 'state';
    if (name === 'PlayerNamePrivate') a.props.name = pr.string();
    else if (name === 'TeamId') a.props.team = pr.byte();
    else if (name === 'VehicleTag') a.props.vehicle = tagName(st, tagIndex(pr));
    else if (name === 'PlayerRecord') a.props.recordGuid = pr.intPacked();
    else if (name === 'AmmunitionTagContainer') readTagArray(st, a, pr);
    else if (name === 'PartyId') a.props.party = pr.string() || null;
    else if (name === 'KillerRef') { const k = pr.intPacked(); if (k) a.props.killer = k; }
    else if (name === 'bIsAlive') alive(st, a, pr.bit());
    else if (name === 'CompressedPing') (a.pings ??= []).push(pr.byte() * PING_SCALE);
  } else if (group === 'BP_TyrGameState_C') {
    a.kind = 'game';
    if (name === 'Matchdetailsid') a.props.matchId = pr.string() || null;
    else if (name === 'Gamemodetag') a.props.mode = tagIndex(pr);
    else if (name === 'CurrentMatchPhase') (a.phases ??= []).push([st.time, pr.bits(pr.left)]);
    else if (name === 'bCreatedViaMatchmaking') a.props.matchmade = !!pr.bit();
  } else if (group === 'TyrTeamPublicInfo') {
    a.kind = 'team';
    const int = () => (pr.left === 32 ? pr.i32() : pr.bits(pr.left));
    if (name === 'TeamId') a.props.team = int();
    else if (name === 'CurrentTeamHealth') (a.health ??= []).push([st.time, int()]);
    else if (name === 'MaxTeamHealth') (a.maxHealth ??= []).push([st.time, int()]);
  } else if (group.startsWith(ATTRIBUTE_SET) && pr.left === 32 && (name === 'BaseValue' || name === 'CurrentValue')) {
    // FGameplayAttributeData is replicated as two fields, so attribute k of a set has handles 2k (base) and 2k+1 (current).
    const key = group.slice(ATTRIBUTE_SET.length) + '.' + (h >> 1);
    const v = pr.f32();
    const e = (a.attrs ??= {})[key] ??= { base: null, values: [] };
    if (name === 'BaseValue') e.base ??= v;
    else if (e.values.length < MAX_VALUES && !e.values.includes(v)) e.values.push(v);
  } else if (group.endsWith('AbilitySystemComponent') && name === 'AvatarActor' && pr.left <= 40) {
    (a.tanks ??= new Set()).add(pr.intPacked()); // the tank this player drives (a KillerRef points at it)
  } else if (group.endsWith('AbilitySystemComponent') && name === 'MinimalReplicationTags') {
    for (let n = pr.bits(TAG_COUNT_BITS); n > 0; n--) { const t = tagName(st, tagIndex(pr)); if (t) a.tags.add(t); }
  }
}

// Deaths: bIsAlive starts true (the default, so it is not sent) and is sent false when the tank dies.
function alive(st, a, value) {
  a.props.diedAt = value ? null : a.props.diedAt ?? st.time;
}

// TArray<FGameplayTag> in a RepLayout: the count, then changed elements (1-based index, then handle, bit count and value).
function readTagArray(st, a, pr) {
  if (pr.left < 8) return;
  const count = pr.intPacked();
  if (count > MAX_TAG_ARRAY) throw new ReplayError('bad tag array');
  a.ammo.length = Math.max(a.ammo.length, count);
  for (;;) {
    const idx = pr.intPacked(); if (!idx) break;
    for (;;) {
      if (!pr.intPacked()) break; // handle
      const sp = pr.sub(pr.intPacked());
      if (idx - 1 < MAX_TAG_ARRAY) a.ammo[idx - 1] = tagName(st, tagIndex(sp));
    }
  }
}

// ---------------------------------------------------------------------------
// End of match: the game sends every client the result and a stats row per player (the scoreboard)
// ---------------------------------------------------------------------------
const END_STATS = 'Multicast_SendEndGameStats';
export const END_CONDITIONS = ['eliminated', 'captured', 'time']; // MatchEndCondition: a team wiped, a base captured, time out
const field = (fn, h) => fn.fields[h]?.replace(/_\d+_[0-9A-F]{32}$/, ''); // Blueprint struct names end in _<n>_<GUID>

function readInt32(r) { return r.u32() | 0; }

// One RPC parameter (or array element field) by name: ints, small enums, strings, gameplay tags.
function endValue(st, name, nbits, r) {
  if (name === 'PlayerName' || name === 'MapName') return r.string();
  if (name === 'VehicleTag') return tagName(st, tagIndex(r));
  if (nbits === 32) return readInt32(r);
  if (nbits <= 8) return r.bits(nbits);
  return undefined; // net ids, party ids: not needed
}

// A dynamic array in RPC parameters: its length, then (1-based index, handle-tagged fields until 0) per element.
function endArray(st, fn, r) {
  r.intPacked(); // element count
  const out = [];
  for (let i = r.intPacked(); i; i = r.intPacked()) {
    const el = {};
    for (let h = r.intPacked(); h; h = r.intPacked()) {
      const name = field(fn, h - 1), nbits = r.intPacked(), v = endValue(st, name, nbits, r.sub(nbits));
      if (v !== undefined) el[name] = v;
    }
    out[i - 1] = el;
  }
  return out;
}

/** Remote calls (site/replay/stream.js): only the end-of-match stats are kept, in st.endStats. */
export function onRpc(st, a, group, name, pr, fn) {
  if (name !== END_STATS) return;
  pr.bit(); // checksum flag
  const p = {};
  for (let h = pr.intPacked(); h; h = pr.intPacked()) {
    const key = field(fn, h - 1), nbits = pr.intPacked(), r = pr.sub(nbits);
    p[key] = key === 'PlayerStats' || key === 'KillsPerTeam' ? endArray(st, fn, r) : endValue(st, key, nbits, r);
  }
  st.endStats = {
    winner: p.WinningTeamIndex ?? null,
    condition: END_CONDITIONS[p.MatchEndCondition] ?? null,
    seconds: p.MatchLength ?? null,
    players: (p.PlayerStats ?? []).filter(Boolean).map((s) => ({
      name: s.PlayerName ?? '', team: s.TeamId ?? null, vehicle: s.VehicleTag ?? null,
      damage: s.DamageStat ?? 0, spotting: s.SpottingAssistStat ?? 0, blocked: s.BlockedStat ?? 0,
      kills: s.DestroyedStat ?? 0, alive: !!s.bIsAlive,
    })),
  };
}

// The match a replay's actors describe: every player (record and states joined), deaths and killers, the
// teams' health pools, the map, mode and start time.
import { ReplayError } from './bits.js';
import { tagName } from './properties.js';

const TALENT = /^Gameplay\.TalentTree\.([^.]+)\.Talent\d+$/;
const COMPONENT = /^Gameplay\.Components\.[^.]+$/;
const TICKS_PER_MS = 1e4; // the file's timestamp is .NET ticks (100 ns) since 0001-01-01
const EPOCH_IN_TICK_MS = 62135596800000; // 1970-01-01 in milliseconds since 0001-01-01
const AMMO_SLOTS = 3;

// Wall-clock milliseconds (a date and time with no zone) as an instant in this computer's time zone.
export function wallClock(ms) {
  const d = new Date(ms);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()).toISOString();
}

// The tank's tree: from its VehicleTag, or, when that never replicated (the class default; observed: the Drone),
// from the keystone's tree or the tree most talents come from.
function vehicleOf(p, mine, tags) {
  const vehicle = p.vehicle || mine.find((s) => s.props.vehicle)?.props.vehicle;
  if (vehicle) return { vehicle, inferred: false };
  const fromKeystone = p.keystone && TALENT.exec(p.keystone);
  if (fromKeystone) return { vehicle: 'Gameplay.Vehicle.' + fromKeystone[1], inferred: true };
  const trees = {};
  for (const t of tags) { const m = TALENT.exec(t); if (m) trees[m[1]] = (trees[m[1]] || 0) + 1; }
  const best = Object.entries(trees).sort((x, y) => y[1] - x[1])[0];
  return best ? { vehicle: 'Gameplay.Vehicle.' + best[0], inferred: true } : { vehicle: null, inferred: false };
}

// Attributes over a player's states: the first base seen, and every distinct value.
function mergeAttributes(states) {
  const attributes = {};
  for (const s of states) for (const [k, e] of Object.entries(s.attrs ?? {})) {
    const o = attributes[k] ??= { base: e.base, values: [] };
    o.base ??= e.base;
    for (const v of e.values) if (!o.values.includes(v)) o.values.push(v);
  }
  return attributes;
}

// One entry per player: their record (match records, or lobby ones when there are none) joined with their states.
function readPlayers(st, states) {
  const records = st.actors.filter((a) => a.kind === 'record');
  const matchRecords = records.filter((a) => !a.lobby);
  const use = matchRecords.length ? matchRecords : records;
  if (!use.length) throw new ReplayError('no player records found in replay (unsupported or empty replay)');
  const byGuid = new Map(states.filter((s) => s.props.recordGuid).map((s) => [s.props.recordGuid, s]));
  const players = [];
  const deathState = new Map(); // player -> the state that holds their death
  const seen = new Set();
  for (const rec of use) {
    const p = rec.props;
    if (!p.name) continue;
    const mine = states.filter((s) => s === byGuid.get(rec.guid) || (s.props.recordGuid === undefined && s.props.name === p.name && !s.lobby));
    const tags = new Set(); for (const s of mine) for (const t of s.tags) tags.add(t);
    const { vehicle, inferred } = vehicleOf(p, mine, tags);
    const key = p.name + '|' + vehicle;
    if (seen.has(key)) continue; seen.add(key);
    const tree = vehicle ? vehicle.split('.').pop() : null;
    const talents = {};
    for (const t of [...tags].sort()) { const m = TALENT.exec(t); if (m && m[1] === tree) talents[t] = null; }
    const ammo = rec.ammo.length ? rec.ammo : mine.find((s) => s.ammo.length)?.ammo ?? [];
    const state = mine.find((s) => s.props.diedAt != null) ?? mine[0];
    // KillerRef is the killing tank; the killer is whoever's ability system drives it
    const killer = state?.props.killer && states.find((s) => s.tanks?.has(state.props.killer));
    const pings = mine.flatMap((s) => s.pings ?? []);
    const player = {
      name: p.name,
      isRecorder: !!p.isRecorder, // the player who recorded the replay: their own ASC/talent data is never in the file
      hasLoadoutTags: tags.size > 0,
      team: p.team ?? (mine[0] && mine[0].props.team) ?? null,
      vehicleTag: vehicle,
      vehicleInferred: inferred, // true when the VehicleTag was not replicated and was derived from the talent tree
      talents, // talent tag -> rank. Ranks are NOT replicated in replays, so every value is null
      keystoneTag: p.keystone || null,
      componentTags: [...tags].filter((t) => COMPONENT.test(t)).sort(),
      ammoTags: Array.from({ length: AMMO_SLOTS }, (_, i) => ammo[i] || null),
      attributes: mergeAttributes(mine), // 'VehicleStats.5' -> { base, values: distinct current values in the order seen }
      party: p.party ?? mine.find((s) => s.props.party)?.props.party ?? null, // players who queued together share it
      clan: p.clan ?? null,
      title: tagName(st, p.title ?? -1),
      titleLevel: p.titleLevel ?? null,
      diedAt: state?.props.diedAt ?? p.diedAt ?? null, // seconds into the replay; null: alive at the end
      killedBy: killer && killer !== state ? killer.props.name ?? null : null,
      leftAt: p.leftAt ?? null,
      ping: pings.length ? Math.round(pings.reduce((a, b) => a + b, 0) / pings.length) : null,
    };
    players.push(player);
    deathState.set(player, state);
  }
  creditRecorderKills(st, states, players, deathState);
  return players;
}

// A KillerRef no ability system drives is the recorder's tank (theirs is never written): their kill.
function creditRecorderKills(st, states, players, deathState) {
  const recorder = players.find((q) => q.isRecorder);
  const recorderTank = recorder?.vehicleTag?.split('.').pop()?.toLowerCase();
  if (!recorderTank) return;
  for (const q of players) {
    const killer = deathState.get(q)?.props.killer;
    if (q.killedBy || !killer) continue;
    const tank = st.actors.find((x) => x.guid === killer);
    if (tank?.cls?.toLowerCase().includes(`bp_${recorderTank}`) && !states.some((x) => x.tanks?.has(killer))) q.killedBy = recorder.name;
  }
}

// Two teams share a health pool each; the team whose pool runs dry loses.
function readTeams(st) {
  return st.actors.filter((a) => a.kind === 'team' && a.props.team != null).map((a) => ({
    team: a.props.team,
    health: a.health?.at(-1)?.[1] ?? null,
    // the pool's size: its largest value (the first ones come before every player has loaded)
    maxHealth: a.maxHealth?.length ? Math.max(...a.maxHealth.map(([, v]) => v), ...(a.health ?? []).map(([, v]) => v)) : null,
    healthOverTime: (a.health ?? []).map(([t, v]) => [Math.round(t * 10) / 10, v]),
  })).sort((x, y) => x.team - y.team);
}

// The game writes its computer's wall-clock time (no time zone): read it as this computer's local time.
function startTime(ticks) {
  if (!ticks) return null;
  const ms = ticks / TICKS_PER_MS - EPOCH_IN_TICK_MS;
  return ms > 0 && ms < 4e12 ? wallClock(ms) : null;
}

/** The match from a read stream (site/replay/stream.js). */
export function matchResult(st) {
  const states = st.actors.filter((a) => a.kind === 'state');
  const players = readPlayers(st, states);
  const game = st.actors.find((a) => a.kind === 'game');
  const level = st.header.levels[0]?.[0];
  return {
    map: level ? level.slice(level.lastIndexOf('/') + 1) : null,
    startedAt: startTime(st.info.timestamp),
    durationMs: st.info.lengthMs,
    changelist: st.info.changelist,
    matchId: game?.props.matchId ?? null,
    mode: tagName(st, game?.props.mode ?? -1),
    matchmade: game?.props.matchmade ?? null,
    phases: game?.phases ?? [],
    teams: readTeams(st),
    endTime: st.time ?? 0,
    end: st.endStats ?? null, // the scoreboard, when the recorder stayed to the end: winner, how, stats per player
    ranksAvailable: false,
    players,
    stats: st.stats,
  };
}

// How the match went for the recorder's team: the scoreboard's winner when the replay reaches it; else 'win' or
// 'loss' when a team's health pool ran dry before the
// replay ended, otherwise 'ahead' or 'behind' on health (share of the pool left) when the recording stopped,
// which is when the recorder left. null when the recorder or the teams are not known.
export function outcome(replay) {
  const team = replay.players.find((p) => p.isRecorder)?.team;
  // the game's own verdict, when the replay runs to the scoreboard (base captures and time outs included)
  if (replay.end?.winner != null && team != null) return replay.end.winner === team ? 'win' : 'loss';
  const mine = replay.teams.find((t) => t.team === team);
  const theirs = replay.teams.find((t) => t.team !== team);
  if (team == null || !mine || !theirs || mine.health == null || theirs.health == null) return null;
  if (theirs.health <= 0 && mine.health > 0) return 'win';
  if (mine.health <= 0) return 'loss';
  const share = (t) => t.health / Math.max(1, t.maxHealth ?? t.health);
  return share(mine) >= share(theirs) ? 'ahead' : 'behind';
}

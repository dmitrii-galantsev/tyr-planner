// Builds from Tyr match replays (%LOCALAPPDATA%\Tyr\Saved\Demos\TyrReplay*.replay, which the game keeps
// for the last 100 matches). Reads Unreal's local replay format far enough to follow each player's
// BP_PlayerRecord (name, team, tank, keystone, shells), the tags their ability system replicates (talents taken,
// components) and their attribute sets (every stat's base and current value). Replays have no talent ranks, so
// replayBuilds() solves them: the ranks that make the stat engine reproduce the recorded stats. The player who
// recorded the replay is not in it (their ability system is never written). No DOM; uses the vendored stat engine.
//   replay/bits.js        bit reader
//   replay/stream.js      chunks, frames, packets, bunches, NetGUIDs, net field exports
//   replay/properties.js  what Tyr's replicated properties mean
//   replay/match.js       players, deaths and killers, teams, outcome
//   replay/solve.js       talent ranks from recorded stats
import { readStream } from './replay/stream.js';
import { matchResult, outcome } from './replay/match.js';
import { solveBuild, rankPriors } from './replay/solve.js';

export { ReplayError } from './replay/bits.js';
export { wallClock, outcome } from './replay/match.js';
export { solveBuild, rankPriors, recordedBuild } from './replay/solve.js';

/**
 * Read all player loadouts from a Tyr .replay file.
 * @param {ArrayBuffer|Uint8Array} arrayBuffer
 * @returns {Promise<{map:string|null, startedAt:string|null, durationMs:number, ranksAvailable:boolean, players:Array}>}
 */
export async function readReplayLoadouts(arrayBuffer) {
  const buf = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  return matchResult(readStream(buf));
}

const statLabel = (key) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/Ability Resource/, 'Energy').toLowerCase();
const list = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// The catalog's tanks, talents, components and shells by gameplay tag.
const tagMaps = new WeakMap();
function byTag(index) {
  let maps = tagMaps.get(index);
  if (!maps) {
    const byKey = (items) => new Map(items.map((x) => [x.key, x]));
    maps = { vehicles: byKey(index.vehicles), talents: byKey([...index.talentById.values()]), components: byKey(index.components), ammo: byKey(index.ammo) };
    tagMaps.set(index, maps);
  }
  return maps;
}

// What a solved build's reader should know: guessed ranks first (the import dialog shows the first warning), then
// `others` (shells left out), talents and components found without tags, stats off.
function solveWarnings(index, vehicle, keystone, solved, others) {
  const warnings = [];
  const tree = index.talentTreeById.get(vehicle.id).nodes;
  const name = (id) => { // two talents can share a name (Atlas's Max Health): add the tier
    const t = index.talentById.get(id)?.name ?? id;
    const twins = tree.filter((n) => index.talentById.get(n.talentId)?.name === t);
    return twins.length > 1 ? `${t} (tier ${tree.find((n) => n.talentId === id).tier + 1})` : t;
  };
  const by = (s) => Object.entries(solved.talentSources).filter(([, v]) => v === s).map(([id]) => name(id));
  const guessed = by('guessed');
  if (guessed.length) {
    const why = keystone ? 'no recorded stat shows their ranks, so the points left are split' : 'no recorded stat shows their ranks, and without a keystone the point total is unknown';
    warnings.push(`${list(guessed)} ${guessed.length > 1 ? 'are' : 'is'} guessed: ${guessed.length > 1 ? why : why.replace('their ranks', 'its rank')}`);
  }
  warnings.push(...others);
  for (const n of by('found')) warnings.push(`${n} had no tag in the replay; the stats show it was taken`);
  for (const c of solved.foundComponents) warnings.push(`${c.name} had no tag in the replay; the stats show it was equipped`);
  if (solved.unmatched.length) warnings.push(`${list(solved.unmatched.map(statLabel))} did not match the recorded value${solved.unmatched.length > 1 ? 's' : ''}`);
  if (solved.short) warnings.push('some talents were not in the replay (lower tiers are short of points)');
  const components = solved.selection.componentIds.filter((id) => index.componentById.get(id));
  if (components.length < vehicle.loadout.componentSlotCount) warnings.push('a component slot is empty: a component that never took effect leaves no trace');
  return { warnings, exact: !guessed.length && !solved.unmatched.length && !solved.short };
}

// Every player in a replay as a planner build: { map, startedAt, durationMs, players: [{ name, team, isRecorder,
// vehicle, keystone, components, selection, talentSources, exact, warnings }] }. The recorder has no selection.
// `builds` (community builds) make guesses follow the ranks players usually pick.
export async function replayBuilds(index, buffer, { builds } = {}) {
  const replay = await readReplayLoadouts(buffer);
  const priors = rankPriors(builds);
  const tags = byTag(index);
  const players = replay.players.map((p) => {
    const vehicle = tags.vehicles.get(p.vehicleTag) ?? null;
    const componentList = p.componentTags.map((tag) => tags.components.get(tag)).filter(Boolean);
    const keystone = p.keystoneTag ? tags.talents.get(p.keystoneTag) ?? null : null;
    const entry = {
      name: p.name,
      team: p.team,
      isRecorder: p.isRecorder,
      vehicle,
      keystone,
      components: componentList,
      selection: null,
      talentSources: {},
      exact: false,
      warnings: [],
      party: p.party,
      clan: p.clan,
      title: p.title,
      diedAt: p.diedAt,
      killedBy: p.killedBy,
      leftAt: p.leftAt,
      ping: p.ping,
    };
    if (!vehicle || p.isRecorder || !p.hasLoadoutTags) return entry;
    const solved = solveBuild(index, vehicle, {
      taken: Object.keys(p.talents).map((tag) => tags.talents.get(tag)?.id).filter(Boolean),
      keystone: keystone?.id,
      components: componentList.map((c) => c.id),
      attributes: p.attributes,
      priors,
    });
    const shellWarnings = [];
    const shell = (i) => {
      const a = p.ammoTags[i] && index.ammoById.get(tags.ammo.get(p.ammoTags[i])?.id);
      if (!a) return vehicle.loadout.defaultAmmoIds[i];
      if (i === 1 && a.id !== 'standard' && !a.canLoadSecondary) {
        shellWarnings.push(`${a.displayName} is not a secondary shell in the game data, so it was left out`);
        return vehicle.loadout.defaultAmmoIds[i];
      }
      return a.id;
    };
    entry.selection = { ...solved.selection, ammoIds: [vehicle.loadout.defaultAmmoIds[0], shell(1), shell(2)] };
    entry.components = solved.selection.componentIds.map((id) => index.componentById.get(id)).filter(Boolean);
    entry.talentSources = solved.talentSources;
    Object.assign(entry, solveWarnings(index, vehicle, keystone, solved, shellWarnings));
    entry.stats = { measured: solved.measuredStats, skipped: solved.skippedStats };
    return entry;
  });
  const { map, startedAt, durationMs, changelist, matchId, mode, matchmade, teams, endTime, end } = replay;
  return { map, startedAt, durationMs, changelist, matchId, mode, matchmade, teams, endTime, end, outcome: outcome(replay), players };
}

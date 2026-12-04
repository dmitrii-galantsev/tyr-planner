// Solving a build from what a replay records. Replays have no talent ranks, but they do have every player's
// attributes (base and current value), and that is where talents and components land. So each build is solved:
// talent ranks are fitted until the stat engine gives the values the replay recorded. What no recorded stat shows
// (Max Speed, for one) is counted from the points left.
import { computeBuild, getDefaultSelection } from '../vendor/tyrhq-engine.js';

// Where a replicated attribute sits: 'Set.k' is attribute k of TyrAttributeSet<Set>, found by matching 1,495
// players' base values to their tanks' stock stats. Stats the engine computes are used only when the replay's base
// value equals the tank's stock value, so if a game update reorders them they are skipped, not misread.
const STATS = {
  'Health.0': 'MaxHealth',
  'AbilityResource.0': 'MaxAbilityResource',
  'AbilityResource.2': 'InitialAbilityResource',
  'Damage.1': 'ExtraDamageToModulesPercent',
  'VehicleStats.1': 'MaxReverseSpeed',
  'VehicleStats.2': 'MaxStrafingSpeed',
  'VehicleStats.3': 'AccelerationTime',
  'VehicleStats.5': 'ReloadTime',
  'VehicleStats.6': 'ClipSize',
  'VehicleStats.7': 'IntraClipReloadTime',
  'VehicleStats.9': 'AbilityWindUpTime',
  'VehicleStats.10': 'AbilityWindDownTime',
  'VehicleStats.11': 'AbilityCost',
  'VehicleStats.13': 'AbilityCooldown', // AbilityCooldownTwo, which the engine shows as Ability Cooldown
  'VehicleStats.14': 'ShellDamage',
  'VehicleStats.15': 'ShellPenetration',
  'VehicleStats.16': 'HullTraverseSpeed',
  'VehicleStats.17': 'TurretTraverseSpeed',
  'VehicleStats.18': 'GunTraverseSpeed',
  'VehicleStats.19': 'GunMaxDepression',
  'VehicleStats.20': 'GunMaxElevation',
  'VehicleStats.21': 'GunMaxHoverTilt',
  'VehicleStats.22': 'ShellVelocity',
  'VehicleStats.24': 'BaseDispersionPenalty',
  'VehicleStats.25': 'MovementDispersionPenalty',
  'VehicleStats.26': 'HullTraverseDispersionPenalty',
  'VehicleStats.27': 'TurretTraverseDispersionPenalty',
  'VehicleStats.28': 'FiringDispersionPenalty',
  'VehicleStats.29': 'DispersionReductionSpeed',
  'VehicleStats.30': 'PreciseDispersionTime',
  'VehicleStats.32': 'CamoPercentage',
  'VehicleStats.35': 'ProxyVisionRadius',
  'VehicleStats.40': 'ShellSwapTime',
  // the shells carried (AltAmmoCountOne, Two): only the first value is the starting count, before any shot
  'VehicleStats.41': 'StartingSecondaryShellsCount',
  'VehicleStats.42': 'StartingTertiaryShellsCount',
};
// Which recorded values to trust: shells carried start at the starting count, then change with every shot;
// Spotted Time only ever dips below its lasting value.
const PICK = {
  StartingSecondaryShellsCount: (values) => values.slice(0, 1),
  StartingTertiaryShellsCount: (values) => values.slice(0, 1),
  SpottedTime: (values) => [Math.max(...values)],
};
const pick = (key, values) => PICK[key]?.(values) ?? values;
// Attributes only talents and components change (energy gains, ability tuning). The engine has no stat for them, so
// effects are applied here: (base + flat) x (1 + sum of (multiplier - 1)), as gameplay effects aggregate. Instant
// effects (Spotting Energy) change the base value itself, from the attribute's default.
const TALENT_ATTRIBUTES = {
  'AbilityResource.3': 'DamageDealtModifier',
  'AbilityResource.4': 'DamageTakenModifier',
  'AbilityResource.5': 'DamageBlockedModifier',
  'AbilityResource.6': 'SpottingModifier',
  'AbilityResource.7': 'SpottingAssistModifier',
  'AbilityResource.8': 'DamageBlockedAssistModifier',
  'AbilityResource.9': 'TrackModuleDamagedAssistModifier',
  'Drone.1': 'DronePlacementRange',
  'Drone.3': 'DroneDuration',
  'Ram.0': 'RamRammingDamageBonus',
  'Sentinel.2': 'HasteMagnitude',
  'Slow.1': 'SlowZoneAbilitySize',
  'Slow.2': 'SlowZoneDuration',
  'VehicleStats.36': 'SpottedTime', // 7 s; flight form, smoke and the like lower it for a while
};
const TALENT_ATTRIBUTE_KEYS = new Set(Object.values(TALENT_ATTRIBUTES));
const DEFAULT_BASE = { SpottingModifier: 0, SpottedTime: 7 };
// Attributes equal to their class default are not replicated at all. For these the default is known (the same on
// every tank), so a player whose set did arrive without them has them at the default. Spotting Energy's is 1, not
// the 0 it starts from: only Ikarus (5 ranks) and Ranger (2 ranks) reach exactly 1, and only they ever lack it.
const ABSENT_IS_DEFAULT = { 'AbilityResource.0': 100, 'AbilityResource.6': 1, 'Damage.1': 0, 'VehicleStats.36': 7 };

const near = (a, b) => Math.abs(a - b) <= 2e-4 * Math.max(Math.abs(a), Math.abs(b), 1e-3);
const ROUNDED = new Set(['MaxHealth']); // the game keeps whole hit points

// Talent points: 31 in all, the keystone takes one, and each tier unlocks with 5 points in the tiers below.
const TOTAL_POINTS = 31;
const KEYSTONE_FREE_POINTS = TOTAL_POINTS - 1;
const POINTS_PER_TIER = 5;
// Search limits, far above what real trees need.
const MAX_CONDITIONS = 5; // conditional bonuses mixed into one stat's possible values
const MAX_COMBOS = 400; // rank combinations of talents fitted together
const MAX_SPREAD_VISITS = 50000;
const FOUND_TALENT_ROUNDS = 3;

// Components whose bonus the engine counts as conditional although part of it always applies (their descriptions):
// what each can add, given the engine's full conditional delta.
const PARTLY_CONDITIONAL = {
  agitator: (d) => [d / 3, d], // the bonus triples after a bounce
  vulnbreaker: (d) => Array.from({ length: 15 }, (_, k) => 0.15 + k * (d - 0.15)), // 15%, then +2.5% per module hit (14)
};
const COMPONENT_SOURCE = 'Component: '; // how the engine's breakdown names a component's bonus
const partlyConditional = (ctx, entry) => entry.source?.startsWith(COMPONENT_SOURCE)
  && PARTLY_CONDITIONAL[ctx.componentByName.get(entry.source.slice(COMPONENT_SOURCE.length))];

// A stat without its conditional bonuses, and those bonuses.
function unconditional(res, key) {
  const entries = (res.breakdown[key] ?? []).filter((b) => b.conditional);
  return { value: (res.stats[key] ?? 0) - entries.reduce((s, e) => s + e.delta, 0), entries };
}

// The values a stat can take: unconditional, plus any mix of its conditional bonuses (at most a few hundred).
function withConditions(ctx, { value, entries }) {
  let out = [value];
  for (const e of entries.slice(0, MAX_CONDITIONS)) {
    const partly = partlyConditional(ctx, e);
    // a partly conditional bonus always adds something; a conditional one may add nothing
    out = (partly ? partly(e.delta) : [0, e.delta]).flatMap((d) => out.map((v) => v + d));
  }
  return out;
}

// A talent attribute (TALENT_ATTRIBUTES) under a build, from `base`: { base, value }, base moved by instant effects.
function talentAttribute(index, ctx, key, base, points, componentIds) {
  let flat = 0, mult = 0;
  const apply = (m, pv) => {
    if (m.attribute !== key || pv == null) return;
    if (m.op === 'AddBase' && m.instant) base += pv;
    else if (m.op === 'AddBase') flat += pv;
    else if (m.op === 'MultiplyAdditive') mult += pv - 1;
  };
  for (const n of ctx.nodes) {
    const rank = points[n.talentId];
    if (rank) for (const m of ctx.effects(n.talentId)) apply(m, index.talentById.get(n.talentId)?.pointValues?.[rank - 1]);
  }
  for (const id of componentIds) for (const m of ctx.componentEffects.get(id) ?? []) apply(m, m.value);
  return { base, value: (base + flat) * (1 + mult) };
}

// One tank's solving context: its stock stats, tree, and which stats each talent moves (its footprint).
const contexts = new WeakMap();
function tankContext(index, vehicle) {
  let byTank = contexts.get(index);
  if (!byTank) contexts.set(index, byTank = new Map());
  if (byTank.has(vehicle.id)) return byTank.get(vehicle.id);
  const stock = getDefaultSelection(index, vehicle.id);
  const noComponents = stock.componentIds.map(() => '');
  const stockStats = computeBuild(index, { ...stock, componentIds: noComponents }).stats;
  const nodes = index.talentTreeById.get(vehicle.id)?.nodes ?? [];
  const effectsOf = (item) => (item?.effectIds ?? []).map((id) => index.effectById.get(id)).filter(Boolean);
  const effects = (talentId) => effectsOf(index.talentById.get(talentId)).flatMap((e) => e.modifiers.map((m) => ({ ...m, instant: e.durationPolicy === 'Instant' })));
  // A talent's tag comes with its lasting (Infinite) effect. Talents with none (instant or event effects: Spotting
  // Energy, Module Damage Energy) never show up in the tags. Those lasting only while something holds (on hard
  // surfaces) show up once it does, which over a match it nearly always does.
  const untagged = new Set(nodes.filter((n) => !n.isKeystone && !effectsOf(index.talentById.get(n.talentId)).some((e) => e.durationPolicy === 'Infinite')));
  const componentEffects = new Map(index.components.map((c) => [c.id, effectsOf(c).flatMap((e) => e.modifiers.map((m) => ({ ...m, value: c.pointValues?.[0] })))]));
  // a talent's footprint: the stats it changes for good (a bonus only while spotted shows in no recorded value)
  const footprint = new Map();
  for (const n of nodes) {
    if (n.isKeystone) continue;
    const keys = new Set();
    const res = computeBuild(index, { ...stock, componentIds: noComponents, talentPoints: { [n.talentId]: n.maxPoints } });
    for (const k of Object.keys(res.stats)) if (!near(unconditional(res, k).value, stockStats[k] ?? 0)) keys.add(k);
    for (const m of effects(n.talentId)) if (TALENT_ATTRIBUTE_KEYS.has(m.attribute)) keys.add(m.attribute);
    footprint.set(n, keys);
  }
  const componentByName = new Map(index.components.map((c) => [c.name, c.id]));
  const ctx = { vehicle, stock, stockStats, nodes, effects, footprint, untagged, componentEffects, componentByName };
  byTank.set(vehicle.id, ctx);
  return ctx;
}

// The recorded values a build has to reproduce. A stat whose base differs from the tank's stock value (another game
// version, or a reordered attribute set) is left out.
function observations(ctx, attributes) {
  const obs = [];
  let skipped = 0;
  attributes = { ...attributes };
  for (const [slot, value] of Object.entries(ABSENT_IS_DEFAULT)) {
    const set = slot.slice(0, slot.indexOf('.') + 1);
    if (!attributes[slot] && Object.keys(attributes).some((k) => k.startsWith(set))) attributes[slot] = { base: value, values: [value] };
  }
  for (const [slot, a] of Object.entries(attributes)) {
    if (!a.values.length) continue;
    const stat = STATS[slot];
    if (stat) {
      const stock = ctx.stockStats[stat] ?? 0;
      // A base equal to the class default is not sent; that is usually the stock value too. Not for Arbalest's
      // penetration, which its siege mode changes.
      if (a.base == null && stat === 'ShellPenetration') continue;
      if (a.base != null && !near(a.base, stock)) { skipped++; continue; }
      obs.push({ key: stat, engine: true, base: stock, values: pick(stat, a.values) });
    } else if (TALENT_ATTRIBUTES[slot]) {
      const key = TALENT_ATTRIBUTES[slot];
      const recordedBase = a.base ?? DEFAULT_BASE[key]; // a base equal to the default is not replicated
      if (recordedBase == null) continue;
      obs.push({ key, engine: false, base: DEFAULT_BASE[key] ?? recordedBase, recordedBase, values: pick(key, a.values) });
    }
  }
  return { obs, skipped };
}

// Which recorded values the build fails to reproduce.
function misfits(index, ctx, obs, points, componentIds) {
  const res = computeBuild(index, { ...ctx.stock, componentIds, talentPoints: points });
  const out = [];
  for (const o of obs) {
    let targets;
    if (o.engine) {
      targets = withConditions(ctx, unconditional(res, o.key));
      if (ROUNDED.has(o.key)) targets = targets.map(Math.round);
    } else {
      const { base, value } = talentAttribute(index, ctx, o.key, o.base, points, componentIds);
      targets = near(base, o.recordedBase) ? [value] : [];
    }
    if (!o.values.some((v) => targets.some((t) => near(v, t)))) out.push(o.key);
  }
  return out;
}

// Fits the ranks of talents that move stats no other talent moves, all at once: rank r for every such talent in
// one engine run, so a tank takes at most five runs. Returns the talents whose rank the values pin down.
function fitAlone(index, ctx, obs, points, componentIds, nodes, allowed) {
  const top = Math.max(0, ...nodes.map((n) => n.maxPoints));
  const misses = new Map(nodes.map((n) => [n, []])); // per rank: how many of its recorded stats do not fit
  for (let r = 1; r <= top; r++) {
    const trial = { ...points };
    for (const n of nodes) trial[n.talentId] = Math.min(r, n.maxPoints);
    const off = new Set(misfits(index, ctx, obs, trial, componentIds));
    for (const n of nodes) if (r <= n.maxPoints) misses.get(n)[r] = [...ctx.footprint.get(n)].filter((k) => off.has(k)).length;
  }
  const pinned = [];
  for (const n of nodes) {
    const m = misses.get(n);
    const seen = [...ctx.footprint.get(n)].filter((k) => obs.some((o) => o.key === k)).length;
    const best = Math.min(...m.filter((x) => x !== undefined));
    const ranks = m.flatMap((x, r) => (x === best ? [r] : []));
    points[n.talentId] = ranks[0];
    if (best === seen) continue; // nothing fits: the values say nothing about this talent
    if (ranks.length === 1) pinned.push(n); else allowed.set(n, ranks);
  }
  return pinned;
}

// Fits talents that share a stat (two Max Health talents, say) together, trying every combination of their ranks.
function fitTogether(index, ctx, obs, points, componentIds, nodes, settled) {
  const keys = new Set(nodes.flatMap((n) => [...ctx.footprint.get(n)]));
  const relevant = obs.filter((o) => keys.has(o.key));
  if (!relevant.length || nodes.reduce((p, n) => p * (n.maxPoints + 1), 1) > MAX_COMBOS) return [];
  const combos = [];
  const walk = (i) => {
    if (i === nodes.length) {
      combos.push({ ranks: nodes.map((n) => points[n.talentId]), score: misfits(index, ctx, relevant, points, componentIds).length });
      return;
    }
    for (let r = 1; r <= nodes[i].maxPoints; r++) { points[nodes[i].talentId] = r; walk(i + 1); }
  };
  walk(0);
  const min = Math.min(...combos.map((c) => c.score));
  const best = combos.filter((c) => c.score === min);
  nodes.forEach((n, i) => { points[n.talentId] = best[0].ranks[i]; });
  if (min === relevant.length) return [];
  // several combinations fit (150 + 80 = 30 + 200): the point total and tier unlocks pick one later
  const open = nodes.filter((n, i) => !best.every((c) => c.ranks[i] === best[0].ranks[i]));
  if (open.length) settled.push({ nodes, combos: new Set(best.map((c) => c.ranks.join())) });
  return nodes.filter((n) => !open.includes(n));
}

// Talents grouped so that two talents moving the same stat are fitted together.
function groups(ctx, nodes, obsKeys) {
  const out = [];
  for (const n of nodes) {
    const keys = [...ctx.footprint.get(n)].filter((k) => obsKeys.has(k));
    if (!keys.length) continue;
    const g = out.find((x) => keys.some((k) => x.keys.has(k)));
    if (g) { g.nodes.push(n); keys.forEach((k) => g.keys.add(k)); } else out.push({ nodes: [n], keys: new Set(keys) });
  }
  return out;
}

const below = (nodes, points, tier) => nodes.reduce((s, n) => s + (n.tier < tier ? points[n.talentId] ?? 0 : 0), 0);
// Whether some talent has points while its tier's unlock is not met.
const shortOfPoints = (nodes, points) => nodes.some((n) => points[n.talentId] && below(nodes, points, n.tier) < POINTS_PER_TIER * n.tier);

// How often each rank of each talent appears in a list of builds (community builds): talentId -> counts by rank.
const priorCache = new WeakMap();
export function rankPriors(builds) {
  if (!builds?.length) return null;
  if (priorCache.has(builds)) return priorCache.get(builds);
  const out = new Map();
  for (const b of builds) for (const [id, r] of Object.entries(b.selection?.talentPoints ?? {})) {
    if (!(r > 0)) continue;
    const counts = out.get(id) ?? [];
    counts[r] = (counts[r] ?? 0) + 1;
    out.set(id, counts);
  }
  priorCache.set(builds, out);
  return out;
}

// Spreads `left` points (or up to `left` with `upTo`) over talents whose ranks no stat shows: `taken` ones keep at
// least one point, `hidden` ones (talents that can lack a tag) may get none. Every tier unlock and every `settled`
// group's fitting combinations must hold, and `allowed` ranks. The most likely split under the community's rank
// choices (`priors`) wins; without them, lower tiers fill first. Returns the talents given points, or null if
// nothing fits. With `count`, nothing changes and the number of splits that fit is returned instead.
function spread(ctx, points, { taken, hidden, left, priors = null, allowed, upTo = false, settled = [], count = false }) {
  const pool = [...taken, ...hidden].sort((a, b) => a.tier - b.tier || a.row - b.row);
  const floor = (n) => (taken.includes(n) ? 1 : 0);
  const weight = (n, r) => {
    const counts = priors?.get(n.talentId);
    const lead = (n.maxPoints - n.tier / 10) * r * 1e-6; // tie-break: lower tiers and higher ranks first
    if (!counts) return r === 0 ? 0 : lead;
    const total = counts.reduce((s, c) => s + (c ?? 0), 0);
    if (r === 0) return Math.log(0.5); // a hidden talent left empty
    return Math.log(((counts[r] ?? 0) + 0.5) / (total + 0.5 * n.maxPoints)) + lead;
  };
  let best = null, visits = 0, ways = 0;
  const trial = { ...points };
  const walk = (i, rest, score) => {
    if (++visits > MAX_SPREAD_VISITS) return;
    if (i === pool.length) {
      if ((rest !== 0 && !upTo) || shortOfPoints(ctx.nodes, trial)) return;
      if (settled.some((g) => !g.combos.has(g.nodes.map((n) => trial[n.talentId] ?? 0).join()))) return;
      ways++;
      if (!best || score > best.score) best = { score, ranks: pool.map((n) => trial[n.talentId] ?? 0) };
      return;
    }
    const n = pool[i];
    const roomAfter = pool.slice(i + 1).reduce((s, m) => s + m.maxPoints - floor(m), 0);
    for (let r = n.maxPoints; r >= floor(n); r--) {
      if (allowed.has(n) && !allowed.get(n).includes(r)) continue;
      const used = r - floor(n);
      if (used > rest || (!upTo && rest - used > roomAfter)) continue;
      if (r) trial[n.talentId] = r; else delete trial[n.talentId];
      walk(i + 1, rest - used, score + weight(n, r));
    }
    if (floor(n)) trial[n.talentId] = floor(n); else delete trial[n.talentId];
  };
  walk(0, left, 0);
  if (!best) return null;
  if (count) return visits > MAX_SPREAD_VISITS ? Infinity : ways;
  pool.forEach((n, i) => { if (best.ranks[i]) points[n.talentId] = best.ranks[i]; else delete points[n.talentId]; });
  return pool.filter((n, i) => best.ranks[i] > 0);
}

// Ranks the recorded stats show for the taken talents (into `points`): those pinned to one rank get 'measured' in
// `source`; those allowed a few ranks go to the returned `allowed`, and groups that fit several ways to `settled`.
function measure(index, ctx, obs, points, componentIds, takenNodes, source) {
  const grouped = groups(ctx, takenNodes, new Set(obs.map((o) => o.key)));
  const allowed = new Map(); // talents whose stats allow a few ranks but not one
  const alone = grouped.filter((g) => g.nodes.length === 1).map((g) => g.nodes[0]);
  for (const n of fitAlone(index, ctx, obs, points, componentIds, alone, allowed)) source.set(n, 'measured');
  const settled = []; // talents sharing a stat whose ranks fit in more than one way, with the ways
  for (const g of grouped.filter((x) => x.nodes.length > 1)) {
    for (const n of fitTogether(index, ctx, obs, points, componentIds, g.nodes, settled)) source.set(n, 'measured');
  }
  for (const g of settled) for (const n of g.nodes) {
    if (!source.has(n)) allowed.set(n, [...new Set([...g.combos].map((c) => +c.split(',')[g.nodes.indexOf(n)]))]);
  }
  return { allowed, settled };
}

// The candidate that leaves fewest stats off, if it leaves fewer than `off` and no new ones.
function bestFix(off, best, candidate, left) {
  if (left.length < off.length && left.every((k) => off.includes(k)) && (!best || left.length < best.left.length)) return { ...candidate, left };
  return best;
}

// Stats still off point at a talent whose tag never replicated, or a component that never took effect: those that
// fix them are added (into `points`, `componentIds`). Returns the stats still off and the components found.
function findMissing(index, ctx, obs, points, componentIds, source) {
  let off = misfits(index, ctx, obs, points, componentIds);
  for (let round = 0; off.length && round < FOUND_TALENT_ROUNDS; round++) {
    let best = null;
    for (const n of ctx.nodes) {
      if (n.isKeystone || points[n.talentId] || ![...ctx.footprint.get(n)].some((k) => off.includes(k))) continue;
      for (let r = 1; r <= n.maxPoints; r++) best = bestFix(off, best, { n, r }, misfits(index, ctx, obs, { ...points, [n.talentId]: r }, componentIds));
    }
    if (!best) break;
    points[best.n.talentId] = best.r;
    source.set(best.n, 'found');
    off = best.left;
  }
  const foundComponents = [];
  for (let slot = componentIds.indexOf(''); off.length && slot >= 0; slot = componentIds.indexOf('')) {
    let best = null;
    for (const c of index.components) {
      if (!componentIds.includes(c.id)) best = bestFix(off, best, { c }, misfits(index, ctx, obs, points, componentIds.with(slot, c.id)));
    }
    if (!best) break;
    componentIds[slot] = best.c.id;
    foundComponents.push(best.c);
    off = best.left;
  }
  return foundComponents;
}

// Talents no recorded stat shows share the points left. Under a keystone that is all of them (30 below it).
// Without one the total is unknown, since lower-level players have fewer points: each gets its most common rank.
function shareLeft(ctx, points, { takenNodes, keystoneNode, obsKeys, source, allowed, settled, priors }) {
  const unmeasured = takenNodes.filter((n) => !source.has(n));
  for (const n of unmeasured) points[n.talentId] = allowed.get(n)?.[0] ?? 1;
  const spent = () => Object.entries(points).reduce((s, [id, r]) => s + (id === keystoneNode?.talentId ? 0 : r), 0);
  const seen = (n) => [...ctx.footprint.get(n)].some((k) => obsKeys.has(k)); // a recorded stat would show its points
  // talents that never have a tag (instant or event effects), and that no recorded stat rules out
  const hidden = ctx.nodes.filter((n) => ctx.untagged.has(n) && !points[n.talentId] && !seen(n));
  // last resort: any talent no recorded stat rules out
  const unseen = ctx.nodes.filter((n) => !n.isKeystone && !points[n.talentId] && !seen(n) && !hidden.includes(n));
  for (const n of unmeasured) points[n.talentId] = 1;
  const left = (keystoneNode ? KEYSTONE_FREE_POINTS : TOTAL_POINTS) - spent();
  const before = { ...points };
  let placed = [];
  for (const pool of [[], hidden, [...hidden, ...unseen]]) {
    const fit = left >= 0 && spread(ctx, points, { taken: unmeasured, hidden: pool, left, priors, allowed, upTo: !keystoneNode, settled });
    if (fit) { placed = fit; break; }
  }
  // Under a keystone, when only one split of the points left fits (the talents that never have a tag included),
  // the ranks are counted, not guessed: Max Speed as the one talent left, say.
  const counted = keystoneNode && spent() === KEYSTONE_FREE_POINTS
    && spread(ctx, before, { taken: unmeasured, hidden: hidden.filter((n) => !before[n.talentId]), left, allowed, settled, count: true }) === 1;
  for (const n of placed) source.set(n, counted ? 'counted' : 'guessed');
}

/**
 * Solves one player's build. Returns the selection and, per talent, how its rank is known:
 * 'measured' (the recorded stats pin it), 'counted' (the only talent left, so the points left are its rank),
 * 'guessed' (shares points with other talents no stat shows), 'found' (no tag, but the stats show it).
 */
export function solveBuild(index, vehicle, { taken, keystone, components, attributes, priors = null }) {
  const ctx = tankContext(index, vehicle);
  const nodeOf = new Map(ctx.nodes.map((n) => [n.talentId, n]));
  const keystoneNode = keystone && nodeOf.get(keystone);
  const takenNodes = [...new Set(taken.map((id) => nodeOf.get(id)).filter((n) => n && !n.isKeystone))];
  const componentIds = Array.from({ length: vehicle.loadout.componentSlotCount }, (_, i) => components[i] ?? '');
  const { obs, skipped } = observations(ctx, attributes ?? {});
  const points = {};
  for (const n of takenNodes) points[n.talentId] = 1;
  if (keystoneNode) points[keystoneNode.talentId] = 1;
  const source = new Map();
  const { allowed, settled } = measure(index, ctx, obs, points, componentIds, takenNodes, source);
  const foundComponents = findMissing(index, ctx, obs, points, componentIds, source);
  const obsKeys = new Set(obs.map((o) => o.key));
  shareLeft(ctx, points, { takenNodes, keystoneNode, obsKeys, source, allowed, settled, priors });

  const talentSources = Object.fromEntries([...source].map(([n, s]) => [n.talentId, s]));
  if (keystoneNode) talentSources[keystoneNode.talentId] = 'measured';
  return {
    selection: {
      vehicleId: vehicle.id,
      ammoIds: [...ctx.stock.ammoIds],
      componentIds,
      talentPoints: Object.fromEntries(Object.entries(points).filter(([, r]) => r > 0)),
      previewAmmoSlot: 0,
    },
    talentSources,
    foundComponents,
    unmatched: misfits(index, ctx, obs, points, componentIds),
    measuredStats: obs.length,
    skippedStats: skipped,
    short: shortOfPoints(ctx.nodes, points),
  };
}

// What a replay records for a build: attributes as the replicating client would send them (stats at their
// unconditional values, absent where they sit at the default) and the tags a player's talents carry. Lets the
// checks test the solver against builds whose ranks are known, without real replays (which name real players).
export function recordedBuild(index, selection) {
  const vehicle = index.vehicleById.get(selection.vehicleId);
  const ctx = tankContext(index, vehicle);
  const res = computeBuild(index, selection);
  const attributes = {};
  for (const [slot, key] of Object.entries(STATS)) {
    let { value, entries } = unconditional(res, key);
    for (const e of entries) {
      const partly = partlyConditional(ctx, e);
      if (partly) value += partly(e.delta)[0]; // the part that always applies
    }
    if (ROUNDED.has(key)) value = Math.round(value);
    if (slot in ABSENT_IS_DEFAULT && near(value, ABSENT_IS_DEFAULT[slot])) continue;
    attributes[slot] = { base: ctx.stockStats[key] ?? 0, values: [value] };
  }
  for (const [slot, key] of Object.entries(TALENT_ATTRIBUTES)) {
    // these modifiers scale: any base will do
    const { base, value } = talentAttribute(index, ctx, key, DEFAULT_BASE[key] ?? 1, selection.talentPoints, selection.componentIds);
    if (slot in ABSENT_IS_DEFAULT && near(value, ABSENT_IS_DEFAULT[slot]) && near(base, ABSENT_IS_DEFAULT[slot])) continue;
    attributes[slot] = { base, values: [value] };
  }
  const nodes = ctx.nodes;
  const keystone = nodes.find((n) => n.isKeystone && selection.talentPoints[n.talentId]);
  const taken = nodes.filter((n) => !n.isKeystone && selection.talentPoints[n.talentId] && !ctx.untagged.has(n)).map((n) => n.talentId);
  return { taken, keystone: keystone?.talentId, components: selection.componentIds.filter(Boolean), attributes };
}

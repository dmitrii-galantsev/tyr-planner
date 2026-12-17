// "What changed" in the game data, for the site's footer (META.changes, scripts/build.mjs) and for popi's sync:
//
//   node scripts/datadiff.mjs --from <rev> [--out file]   GameData at <rev> (a commit of the submodule) against
//                                                         the submodule's checkout, both without patch overlays
//   node scripts/datadiff.mjs --overlays [--out file]     the current GameData with PATCHES against without
//   --if-moved: write nothing when both sides have the same changelist (popi's sync keeps the last real update)
//
// Output: {kind, fromCL, toCL, at, tanks, components, talents, added, removed, overlays}. Tanks list stat,
// ability and name changes; components and talents their pointValues and descriptions. Empty lists are left
// out, long texts shortened and long lists cut (with `more`), so the result stays small enough for data.js.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { computeBuild, createPlannerCatalog, getDefaultSelection } from '../site/vendor/tyrhq-engine.js';
import { loadBundle } from './gamedata.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const MAX_ITEMS = 60; // per list
const MAX_TEXT = 240;

// Stats the engine's stat panel does not define, with the labels the planner uses elsewhere.
const EXTRA_LABELS = {
  GunMaxElevation: { label: 'Gun Elevation', unit: 'deg' },
  AbilityDuration: { label: 'Ability Duration', unit: 's' },
  ClipSize: { label: 'Clip Size' },
  AbilityWindUpTime: { label: 'Ability Wind-up', unit: 's' },
};
const SKIP_STATS = new Set(['DifficultyRating', 'FirepowerRating', 'DurabilityRating', 'AbilityRating', 'ScoutingRating']);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const humanize = (key) => key.replace(/([a-z])([A-Z])/g, '$1 $2');
const titleCase = (s) => String(s ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const short = (v) => (typeof v === 'string' && v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT - 1)}…` : v);
// exports carry float32 noise (0.6000000238); four decimals is finer than any stat the site shows
const round = (v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : Array.isArray(v) ? v.map(round) : v);

function statLabels(bundle) {
  const labels = new Map(Object.entries(EXTRA_LABELS));
  try {
    const index = createPlannerCatalog(bundle);
    const v = index.vehicles[0];
    for (const { definition } of computeBuild(index, getDefaultSelection(index, v.id)).statCards) labels.set(definition.key, definition);
  } catch { /* labels fall back to the stat key */ }
  return labels;
}

function cut(list) {
  if (list.length <= MAX_ITEMS) return { list, more: 0 };
  return { list: list.slice(0, MAX_ITEMS), more: list.length - MAX_ITEMS };
}

function fieldChanges(a, b, fields) {
  const out = [];
  for (const f of fields) {
    const [from, to] = [a, b].map((x) => round(f.split('.').reduce((o, k) => o?.[k], x)));
    if (!same(from, to)) out.push({ stat: f, from: short(from ?? null), to: short(to ?? null) });
  }
  return out;
}

/** Changes from bundle `a` to bundle `b` (both from loadBundle). */
export function diffBundles(a, b, { kind = null, at = new Date().toISOString(), overlays = b.metadata?.patchStatus ?? [] } = {}) {
  const labels = statLabels(b);
  const byId = (list) => new Map((list ?? []).map((x) => [x.id, x]));
  const vehicleName = new Map([...(a.vehicles ?? []), ...(b.vehicles ?? [])].map((v) => [v.id, v.name]));
  const added = [];
  const removed = [];
  const compare = (type, listA, listB, describe) => {
    const [ma, mb] = [byId(listA), byId(listB)];
    const out = [];
    for (const [id, x] of mb) {
      if (!ma.has(id)) { added.push({ type, id, name: describe(x).name }); continue; }
      const d = describe(x, ma.get(id));
      if (d.changes.length) out.push({ id, name: d.name, ...d.extra, changes: d.changes });
    }
    for (const [id, x] of ma) if (!mb.has(id)) removed.push({ type, id, name: describe(x).name });
    return out;
  };

  const tanks = compare('tank', a.vehicles, b.vehicles, (v, old) => ({
    name: v.name,
    changes: old ? [
      // a stat only one side has is an export schema change, not a balance change
      ...Object.keys({ ...old.stats, ...v.stats }).filter((k) => !SKIP_STATS.has(k) && typeof old.stats?.[k] === 'number' && typeof v.stats?.[k] === 'number'
        && round(old.stats[k]) !== round(v.stats[k])).map((k) => {
        const def = labels.get(k) ?? {};
        const scale = def.scale ?? 1;
        return { stat: k, label: def.label ?? humanize(k), ...(def.unit ? { unit: def.unit } : {}), from: round(old.stats[k] * scale), to: round(v.stats[k] * scale) };
      }),
      ...fieldChanges(old, v, ['name', 'ability.name', 'ability.description', 'isWorkInProgress']),
    ] : [],
  }));
  const components = compare('component', a.components, b.components, (c, old) => ({
    name: titleCase(c.name),
    changes: old ? fieldChanges(old, c, ['pointValues', 'description']) : [],
  }));
  const talents = compare('talent', a.talents, b.talents, (t, old) => ({
    name: t.name,
    extra: { tank: vehicleName.get(t.id.replace(/-talent\d+$/, '')) ?? null },
    changes: old ? fieldChanges(old, t, ['pointValues', 'maxPoints', 'description']) : [],
  }));
  for (const [type, la, lb] of [['shell', a.ammo, b.ammo]]) {
    const [ma, mb] = [byId(la), byId(lb)];
    for (const [id, x] of mb) if (!ma.has(id)) added.push({ type, id, name: x.name });
    for (const [id, x] of ma) if (!mb.has(id)) removed.push({ type, id, name: x.name });
  }

  // a new tank's talents come with it: list the tank, not each of its talents
  const newTanks = new Set(added.filter((x) => x.type === 'tank').map((x) => x.id));
  for (let i = added.length - 1; i >= 0; i--) {
    if (added[i].type === 'talent' && newTanks.has(added[i].id.replace(/-talent\d+$/, ''))) added.splice(i, 1);
  }

  const out = { kind, fromCL: a.metadata?.sourceChangelist ?? null, toCL: b.metadata?.sourceChangelist ?? null, at };
  for (const [key, list] of Object.entries({ tanks, components, talents, added, removed })) {
    const { list: kept, more } = cut(list);
    if (kept.length) out[key] = kept;
    if (more) out[`${key}More`] = more;
  }
  const summary = overlays.map((p) => ({ name: p.name, state: p.state, late: !!p.late, source: p.source ?? null }));
  if (summary.length) out.overlays = summary;
  return out;
}

/** True when a diff lists no change at all. */
export const isEmptyDiff = (d) => !['tanks', 'components', 'talents', 'added', 'removed'].some((k) => d?.[k]?.length);

/** The current GameData with patch overlays against without them. */
export function overlayDiff(root = ROOT, { live = loadBundle(root), ...options } = {}) {
  return diffBundles(loadBundle(root, { overlays: false }), live, { kind: 'overlays', ...options });
}

/** GameData at submodule commit `rev` against the submodule's checkout, both without overlays. */
export function gameDataDiff(root, rev, options = {}) {
  const runtime = execFileSync('git', ['-C', path.join(root, 'GameData'), 'show', `${rev}:generated/runtime.json`], { encoding: 'utf8', maxBuffer: 512 << 20 });
  const overlays = loadBundle(root).metadata.patchStatus;
  return diffBundles(loadBundle(root, { runtime, overlays: false }), loadBundle(root, { overlays: false }), { kind: 'gameData', overlays, ...options });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const from = opt('--from');
  if (!from && !args.includes('--overlays')) {
    console.error('usage: node scripts/datadiff.mjs --from <GameData rev> | --overlays [--out file] [--if-moved]');
    process.exit(2);
  }
  const diff = from ? gameDataDiff(ROOT, from) : overlayDiff(ROOT);
  const json = JSON.stringify(diff, null, 1) + '\n';
  const out = opt('--out');
  if (args.includes('--if-moved') && diff.fromCL === diff.toCL) {
    console.log(`GameData CL ${diff.toCL} unchanged: ${out ?? 'nothing'} left as it was`);
  } else if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, json);
    console.log(`${out}: CL ${diff.fromCL} -> ${diff.toCL}, ${diff.tanks?.length ?? 0} tanks, ${diff.components?.length ?? 0} components, ` +
      `${diff.talents?.length ?? 0} talents, ${diff.added?.length ?? 0} added, ${diff.removed?.length ?? 0} removed`);
  } else process.stdout.write(json);
}

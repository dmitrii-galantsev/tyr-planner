// Offline checks, run by `npm test` and by the Pages workflow before publishing:
//   1. stat engine parity: the reference build otf4zfz9 ("official costco build") against the numbers
//      tyrhq.com showed for it on 2026-11-11 (GameData CL 37952; other game versions only check that
//      every tank's stats compute, since a balance patch changes the numbers);
//   2. share links and TYR01 game codes: round trips, byte parity with a code exported from tyrhq.com,
//      UTF-16 names, and rejection of malformed codes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';
import { canIncrementTalentPoint, computeBuild, computeBuildFirepower, createPlannerCatalog, getDefaultSelection, getPlannerTalentsForVehicle } from '../site/vendor/tyrhq-engine.js';
import { encodeShare, encodeShareV1, decodeShare, encodeGameCode, decodeGameCode, buildUrl, buildTitle, findBuild, PUBLIC_URL } from '../site/sharing.js';
import { CODE_RE } from '../server/build.mjs';
import { MAX_SAVED, selectionKey, parseSaved, putSaved, renameSaved, removeSaved, snapshotName } from '../site/saved.js';
import { normalizeSelection } from '../site/core.js';
import { loadBundle } from './gamedata.mjs';
import { missingShareIds, appendShareIds, readShareLists, describeMissing, SHARING } from './share-ids.mjs';
import { diffBundles, isEmptyDiff } from './datadiff.mjs';
import { syncStatus, pendingShareIds } from './sync-status.mjs';
import { readPng } from './png.mjs';
import { readScreenshot } from '../site/screenshot.js';
import { SIGNATURES } from '../site/images/signatures.js';
import { replayBuilds, solveBuild, recordedBuild } from '../site/replay.js';
import { summarizeReplay, mapName } from '../site/replay-summary.js';
import { analyze, filterMatches, partyLetters, resultOf } from '../site/replay-stats.js';

const bundle = loadBundle(path.resolve(import.meta.dirname, '..'));
const index = createPlannerCatalog(bundle);
const REFERENCE_CL = 37952; // the game version the expected numbers below were read for

// ---------- 1. engine parity ----------
const reference = {
  ammoIds: ['standard', 'highexplosive', 'abilityresource'],
  vehicleId: 'vanguard',
  componentIds: ['signatureobscurer', 'shiftcloak', 'shellcharger'],
  talentPoints: {
    'vanguard-talent001': 5,
    'vanguard-talent002': 2,
    'vanguard-talent005': 1,
    'vanguard-talent006': 5,
    'vanguard-talent007': 3,
    'vanguard-talent015': 2,
    'vanguard-talent016': 2,
    'vanguard-talent018': 5,
    'vanguard-talent022': 5,
    'vanguard-talent026': 1,
  },
  previewAmmoSlot: 0,
};

const expected = {
  ShellDamage: 233.5,
  CamoPercentage: 56.2,
  MaxSpeed: 75.26,
  StartingSecondaryShellsCount: 12,
  StartingTertiaryShellsCount: 3,
  GunMaxDepression: -11,
  PreciseDispersionTime: 2.5,
  DispersionReductionSpeed: 0.847,
};

for (const v of index.vehicles) {
  const stock = getDefaultSelection(index, v.id);
  assert.ok(computeBuild(index, stock)?.statCards.length, `no stats for ${v.id}`);
  assert.ok(Number.isFinite(computeBuildFirepower(index, stock).guaranteed?.dpm), `no firepower for ${v.id}`);
}
const res = computeBuild(index, reference);
assert.ok(res, 'engine returned no result');
const changelist = bundle.metadata?.sourceChangelist;
if (changelist !== REFERENCE_CL) console.log(`GameData CL ${changelist}: reference numbers are for CL ${REFERENCE_CL}, shown but not enforced`);
let failures = 0;
for (const [key, want] of Object.entries(expected)) {
  const got = res.stats[key];
  const ok = Math.abs(got - want) < 0.01;
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${key.padEnd(32)} ${String(Math.round(got * 1000) / 1000).padStart(9)} expected ${want}`);
}
const fire = computeBuildFirepower(index, reference);
console.log(`     dpm ${fire.guaranteed.dpm.toFixed(2)} / ${fire.withConditional.dpm.toFixed(2)} conditional`);
if (changelist === REFERENCE_CL) assert.equal(failures, 0, `${failures} stat mismatch(es) against tyrhq.com (233.5 damage, 56.2 % camo, 75.26 kph)`);

// Patch overlays: what each did against this GameData (applied, absorbed upstream, or moved on since)
const patchState = (name) => bundle.metadata.patchStatus.find((p) => p.name === name)?.state;
for (const p of bundle.metadata.patchStatus) {
  const n = (st) => p.changes.filter((c) => c.state === st).length;
  console.log(`patch ${p.name}: ${p.state}${p.late ? ' (GameData lags it)' : ''}, ${n('applied')} applied, ${n('absorbed')} absorbed, ${n('moved-on')} moved on`);
}
const patchHolds = (name) => ['applied', 'absorbed'].includes(patchState(name));

if (patchState('11/19/26 balance patch') === 'applied') {
  for (const [id, hp] of [['blink', 1000], ['vtol', 950], ['drone', 1050], ['stealth', 950], ['seeker', 1000], ['vanguard', 1000]]) {
    assert.equal(computeBuild(index, getDefaultSelection(index, id)).stats.MaxHealth, hp, `${id} stock health`);
  }
  const atlas = computeBuild(index, getDefaultSelection(index, 'sonar')).stats;
  assert.equal(atlas.ReloadTime, 14);
  assert.equal(atlas.GunMaxDepression, -7.5);
  assert.equal(index.vehicleById.get('deadeye').stats.AbilityDuration, 17);
  const byComponent = (id) => index.componentById.get(id);
  assert.match(byComponent('weaknessanalyzer').description, /1\.5 seconds/);
  assert.match(byComponent('adaptivehardening').description, /12% cap after 40 seconds/);
  assert.match(byComponent('fabricator').description, /2 Tertiary Shells every 60 seconds/);
  assert.doesNotMatch(byComponent('fabricator').description, /secondary/i);
  assert.match(index.vehicleById.get('seeker').ability.description, /flight speed by 50%/);
  const fixture = structuredClone(bundle);
  fixture.vehicles.find((v) => v.id === 'vanguard').stats.StartingTertiaryShellsCount = 3;
  const fixtureIndex = createPlannerCatalog(fixture);
  const armed = { ...getDefaultSelection(fixtureIndex, 'vanguard'), componentIds: [] };
  const base = computeBuild(fixtureIndex, armed).stats;
  const duplicate = computeBuild(fixtureIndex, { ...armed, componentIds: ['duplicator'] }).stats;
  assert.equal(base.StartingTertiaryShellsCount, 3);
  assert.equal(duplicate.StartingTertiaryShellsCount, base.StartingTertiaryShellsCount);
  assert.equal(duplicate.StartingSecondaryShellsCount, 2 * base.StartingSecondaryShellsCount);
  assert.equal(duplicate.ShellDamage, base.ShellDamage + 5);
  assert.equal(computeBuild(index, { ...armed, componentIds: ['weaknessanalyzer'] }).stats.ActiveReloadReductionTime, 1.5);
  console.log('November 19 overlay ok: light-tank health, Atlas stats, Seeker, and four components');
}

if (patchHolds('12/3/26 balance patch')) {
  const stock = (id) => computeBuild(index, getDefaultSelection(index, id)).stats;
  assert.equal(stock('stealth').GunMaxDepression, -8);
  assert.equal(stock('stealth').GunMaxElevation, 8);
  assert.equal(stock('seeker').AbilityCost, 33);
  assert.equal(stock('recall').AbilityCost, 25);
  assert.equal(stock('sonar').GunMaxDepression, -10);
  assert.deepEqual(index.talentById.get('terrapin-talent027').pointValues, [10]);
  console.log('December 3 overlay ok: Phantom and Atlas gun arcs, Seeker and Tempest ability cost, Shell Break energy');
}

if (patchHolds('12/17/26 Ignite update')) {
  const terrapin = index.vehicleById.get('terrapin');
  assert.equal(terrapin.stats.Mass, 85000);
  assert.equal(terrapin.weightKg, 85000);
  assert.equal(terrapin.stats.AbilityDuration, 15);
  assert.equal(index.vehicleById.get('vanguard').isWorkInProgress, false);
  // Pyre (the client's Burn): CL 43444 stock stats, and the tree as the running client holds it
  const pyre = index.vehicleById.get('burn');
  assert.deepEqual([pyre.name, pyre.slug, pyre.classId, pyre.isWorkInProgress], ['Pyre', 'pyre', 'medium', true]);
  const stockPyre = getDefaultSelection(index, 'burn');
  const stats = computeBuild(index, stockPyre).stats;
  assert.deepEqual([stats.MaxHealth, stats.ShellDamage, stats.ShellPenetration, stats.ReloadTime, stats.GunMaxDepression, stats.CamoPercentage], [1300, 320, 60, 11, -10, 20]);
  const nodes = getPlannerTalentsForVehicle(index, 'burn');
  assert.equal(nodes.length, 20);
  const node = (n) => nodes.find(({ talent }) => talent.id === `burn-talent${n}`);
  assert.deepEqual(node('008').prerequisiteIds, ['burn-talent004']);
  assert.deepEqual(node('010').prerequisiteIds, ['burn-talent006']);
  assert.equal(node('004').maxPoints, 3); // Secondary Shells: five values in the table, three ranks in the tree
  assert.equal(node('009'), undefined); // a talent row the tree does not use
  assert.deepEqual(nodes.filter((n) => n.isKeystone).map((n) => n.talent.name), ['Flashover', 'Endless Scorch']);
  assert.equal(normalizeSelection(index, { ...stockPyre, talentPoints: { 'burn-talent004': 5 } }).talentPoints['burn-talent004'], 3);
  // Flashover: the shot after the ability deals 12.5% more (a conditional effect)
  const flashover = { ...stockPyre, talentPoints: { 'burn-talent026': 1 } };
  assert.equal(computeBuild(index, flashover, { includeConditionalEffects: false }).stats.ShellDamage, 320);
  assert.ok(Math.abs(computeBuild(index, flashover).stats.ShellDamage - 360) < 1e-6);
  // shells: Impact (+7.5% damage) loads only as tertiary, Technical in either slot
  assert.deepEqual(['impact', 'technical'].map((id) => index.ammoById.get(id).canLoadSecondary), [false, true]);
  assert.deepEqual(normalizeSelection(index, { ...stockPyre, ammoIds: ['standard', 'impact', 'impact'] }).ammoIds, ['standard', 'standard', 'impact']);
  const loaded = normalizeSelection(index, { ...stockPyre, ammoIds: ['standard', 'technical', 'impact'], previewAmmoSlot: 2,
    componentIds: ['muzzledamp', 'hotchamber', ''], talentPoints: { 'burn-talent004': 3, 'burn-talent008': 2, 'burn-talent026': 1 } });
  assert.ok(Math.abs(computeBuild(index, loaded, { includeConditionalEffects: false }).stats.ShellDamage - 344) < 1e-3); // 1.075 as a float32
  assert.match(index.componentById.get('muzzledamp').description, /Camouflage drop from firing by 25%/);
  assert.deepEqual(decodeShare(encodeShare(loaded, 'Pyre')), { t: 'Pyre', sel: loaded });
  const game = await decodeGameCode(index, await encodeGameCode(index, loaded, 'Pyre'));
  assert.deepEqual(game.warnings, []);
  assert.deepEqual(game.selection.talentPoints, loaded.talentPoints);
  // a loadout the game exported on 12/17: its tree version (40585) is the one the planner writes
  const exported = await decodeGameCode(index, 'TYR01_AQMAAHicjdC9TsMwEAfwKy0L7J0YKoGEWKwkFS1rqFCR6FRF7E56ak_yl2wHkUfgJXhWTMsQhlRnyYN9P1v_uykArKVGp2Qn3vFAjULx3HoD41S561dXVjtr0MQg3shgpKasg_U1ergZcCvrsdQOZkN1GRq5w7WMCBfJ3PddqXVrKJI1ouocilfaH14-nbKBPhAeztGyJkWx22KwrW8QftdV2hsrd7aNsxymg33_d1_fANfp5rbvK6lS_Mrj6cnfOcuKYxMsOj_Ol0WX_F8XcMmkecYOkC9gwqWP7Kz5EkZc-sTOWszZEyhOAX4ACyzjEg');
  assert.deepEqual(exported.warnings, []);
  assert.equal(exported.selection.vehicleId, 'burn');
  assert.deepEqual(exported.selection.componentIds, ['kineticabsorber', 'coreamp', 'cascadegate']);
  assert.equal(exported.selection.talentPoints['burn-talent027'], 1);
  assert.equal(Object.values(exported.selection.talentPoints).reduce((sum, n) => sum + n, 0), 31);
  assert.deepEqual(await decodeGameCode(index, await encodeGameCode(index, exported.selection, exported.name)), exported);
  console.log('Ignite overlay ok: Terrapin mass, Fuse out of Alpha, Pyre stats, tree, Flashover and a game export at tree version 40585, Impact and Technical shells, Muzzle Damp');
}

if (index.talentTreeById.get('terrapin')?.version === 37081) {
  const terrapin = getDefaultSelection(index, 'terrapin');
  assert.equal(terrapin.vehicleId, 'terrapin');
  assert.equal(computeBuild(index, terrapin).stats.MaxHealth, 1450);
  const nodes = getPlannerTalentsForVehicle(index, terrapin.vehicleId);
  assert.equal(nodes.length, 22);
  const node = (n) => nodes.find(({ talent }) => talent.id === `terrapin-talent${n}`);
  assert.deepEqual(node('007').prerequisiteIds, ['terrapin-talent003']);
  assert.equal(node('006').maxPoints, 2);
  // Shell Swap Time: the game's table has three values, but the tree allows only two ranks.
  assert.deepEqual(node('006').talent.pointValues.slice(0, 2).map((v) => Math.round(v * 100) / 100), [-1.15, -2.3]);
  const overRank = normalizeSelection(index, { ...terrapin, talentPoints: { 'terrapin-talent006': 3 } });
  assert.equal(overRank.talentPoints['terrapin-talent006'], 2);
  assert.ok(Math.abs(computeBuild(index, overRank).stats.ShellSwapTime - 1.7) < 1e-6);
  assert.deepEqual(nodes.filter((n) => n.isKeystone).map((n) => n.talent.name), ['Shelled Reload', 'Shell Break']);
  assert.deepEqual(node('027').talent.pointValues, patchHolds('12/3/26 balance patch') ? [10] : [6]);
  const shelled = { ...terrapin, talentPoints: { 'terrapin-talent026': 1 } };
  assert.equal(computeBuild(index, shelled, { includeConditionalEffects: false }).stats.ReloadTime, 14);
  assert.ok(Math.abs(computeBuild(index, shelled).stats.ReloadTime - 12.6) < 1e-6);
  assert.equal(computeBuild(index, shelled).breakdown.ReloadTime[0].conditional, true);
  assert.equal(canIncrementTalentPoint(node('007'), nodes, { 'terrapin-talent002': 2, 'terrapin-talent003': 3 }, 0, 1, 5), false);
  assert.equal(canIncrementTalentPoint(node('007'), nodes, { 'terrapin-talent003': 5 }, 0, 1, 5), true);
  const gameExports = [
    'TYR01_OQMAAHicldC9asMwEAfwy0enZMuWobSlkGQRsgppMgYPGUuwyS7MpRaVJSHLCX6Lvl7fpqoJ1BkcrEEITr8T9785AOx5gUbymhwxF5lEkqK13AgFI__60haxLoxWqFxJPs5oT1JfkrxSDh471KES2VcitYPnDpHkKGWcc_uJFoYevbbhrigqJZzQiqS1QbL3jitXcdXb_YWY-eOwdE_LWJt6db1gfjf99LYJfr4BJr62aHelXPoYqcX_xmuN0jd4COEbGIfwdxgE8Ig1y-3LGW321vv3KCxq2DB0HcSjbdAwjAUtkq0b_gvhxPpg',
    'TYR01_OQMAAHicldC9bsIwEAfwaylT2dgYKqiQCovluFJpR5QhI0KJ2K3oIFYd2zJOq7wFr8fb1HxIhCFVPFiWzr-z7n8jAEh4iUbymmywELlEkqG13AgFPf_62hSxLo1WqNyerH7QbqX-TYtKOXhpUetK5N-p1A4mLSItUMq44HaHFh49mjbhsiwrJZzQimS1QZJ4x5WruOrsTiGG_jjcu_Es1qaeXy8Y_Zt-cN8ExwPAs6-9NbsyLn2MzOKt8Vqj9B36IfwTnkL4Ah4CeMTOy-3KGT3vrfPvUVjUsGHoRxCPvoKGYSxokeyy9z_hyvph',
  ];
  for (const [i, code] of gameExports.entries()) {
    const decoded = await decodeGameCode(index, code);
    assert.deepEqual(decoded.warnings, []);
    assert.equal(decoded.selection.vehicleId, 'terrapin');
    assert.equal(decoded.selection.talentPoints[`terrapin-talent0${26 + i}`], 1);
    assert.equal(Object.values(decoded.selection.talentPoints).reduce((sum, n) => sum + n, 0), 31);
    const output = await encodeGameCode(index, decoded.selection, decoded.name);
    assert.deepEqual(await decodeGameCode(index, output), decoded);
    assert.deepEqual(decodeShare(encodeShare(decoded.selection, decoded.name)), { t: decoded.name, sel: decoded.selection });
  }
  console.log('Terrapin ok: stock health, tree layout, Shelled Reload, two game exports at tree version 37081');
}

// Module Damage, added by the engine patch in scripts/vendor-engine.mjs: Vuln Breaker's 15% on loadout,
// its +2.5% per module hit at the 14-stack cap, and a tank's Module Damage talent.
{
  const near = (a, b) => Math.abs((a ?? 0) - b) < 1e-6;
  const stock = getDefaultSelection(index, 'vanguard');
  const vuln = { ...stock, componentIds: ['vulnbreaker'] };
  assert.ok(near(computeBuild(index, stock).stats.ExtraDamageToModulesPercent, 0));
  assert.ok(near(computeBuild(index, vuln, { includeConditionalEffects: false }).stats.ExtraDamageToModulesPercent, 0.15));
  assert.ok(near(computeBuild(index, vuln, { assumeMaxStacks: true }).stats.ExtraDamageToModulesPercent, 0.5));
  const talent = { ...getDefaultSelection(index, 'deadeye'), talentPoints: { 'deadeye-talent024': 5 } };
  assert.ok(near(computeBuild(index, talent, { includeConditionalEffects: false }).stats.ExtraDamageToModulesPercent, 0.125));
  console.log('Module Damage ok: Vuln Breaker 15% guaranteed and 50% at 14 stacks, Deadeye talent 12.5%');
}

// ---------- 2. sharing ----------
// Every tank, shell and component GameData has must have a share-code id (scripts/share-ids.mjs appends them).
{
  const source = fs.readFileSync(SHARING, 'utf8');
  const missing = missingShareIds(source, bundle);
  assert.equal(Object.keys(missing).length, 0, `site/sharing.js has no share-code id for ${describeMissing(missing)}: ` +
    'run node scripts/share-ids.mjs (append-only) and commit site/sharing.js');
  // the appender: new ids go on the end in a fixed order, old positions stay, and a full list is refused
  const fixture = structuredClone(bundle);
  fixture.vehicles.push({ ...fixture.vehicles[0], id: 'zz-newtank' });
  fixture.components.push({ ...fixture.components[0], id: 'zzb' }, { ...fixture.components[0], id: 'zza' });
  const before = readShareLists(source);
  const { source: next, missing: added } = appendShareIds(source, fixture);
  const after = readShareLists(next);
  assert.deepEqual(added, { VEHICLES: ['zz-newtank'], COMPONENTS: ['zza', 'zzb'] });
  assert.deepEqual(after.VEHICLES, [...before.VEHICLES, 'zz-newtank']);
  assert.deepEqual(after.COMPONENTS, [...before.COMPONENTS, 'zza', 'zzb']);
  assert.deepEqual(after.AMMO, before.AMMO);
  assert.equal(next.split('\n').length, source.split('\n').length);
  assert.equal(appendShareIds(next, fixture).source, next);
  // ids an earlier run appended keep their places when a later GameData brings one that sorts before them
  const later = structuredClone(fixture);
  later.components.push({ ...later.components[0], id: 'aaa-newer' });
  const again = readShareLists(appendShareIds(source, later, { COMPONENTS: ['zza', 'zzb'], VEHICLES: ['zz-newtank'] }).source);
  assert.deepEqual(again.COMPONENTS.slice(-3), ['zza', 'zzb', 'aaa-newer']);
  assert.deepEqual(pendingShareIds({ COMPONENTS: ['zza', 'adaptivehardening'], AMMO: [] }, source), { COMPONENTS: ['zza'] });
  assert.equal(pendingShareIds({ COMPONENTS: ['adaptivehardening'] }, source), null);
  const crowded = structuredClone(bundle);
  for (let i = 0; i < 70; i++) crowded.components.push({ ...crowded.components[0], id: `extra${i}` });
  assert.throws(() => appendShareIds(source, crowded), /room for 63/);
  console.log('share ids ok: every GameData tank, shell and component has a share-code id; appends keep old positions');
}

// "What changed" (scripts/datadiff.mjs): a stat, a talent value, a description, an added and a removed item.
{
  const a = structuredClone(bundle);
  const b = structuredClone(bundle);
  b.metadata.sourceChangelist = (a.metadata.sourceChangelist ?? 0) + 1;
  const phantom = b.vehicles.find((v) => v.slug === 'phantom');
  phantom.stats.GunMaxDepression -= 2;
  phantom.stats.MaxHealth += 0.00001; // float noise is not a change
  b.talents[0].pointValues = b.talents[0].pointValues.map((v) => v * 2);
  b.components[0].description += ' More.';
  b.components.push({ ...b.components[0], id: 'zznew', name: 'NEW THING' });
  a.vehicles.push({ ...a.vehicles[0], id: 'zzold', name: 'Old Tank' });
  const d = diffBundles(a, b, { at: null });
  assert.equal(d.toCL, d.fromCL + 1);
  assert.deepEqual(d.tanks, [{ id: phantom.id, name: 'Phantom', changes: [{ stat: 'GunMaxDepression', label: 'Gun Depression', unit: 'deg',
    from: a.vehicles.find((v) => v.slug === 'phantom').stats.GunMaxDepression, to: phantom.stats.GunMaxDepression }] }]);
  assert.deepEqual(d.talents.map((t) => [t.id, t.changes.map((c) => c.stat)]), [[b.talents[0].id, ['pointValues']]]);
  assert.deepEqual(d.components.map((c) => [c.id, c.changes.map((x) => x.stat)]), [[b.components[0].id, ['description']]]);
  assert.deepEqual(d.added, [{ type: 'component', id: 'zznew', name: 'New Thing' }]);
  assert.deepEqual(d.removed, [{ type: 'tank', id: 'zzold', name: 'Old Tank' }]);
  assert.ok(isEmptyDiff(diffBundles(a, structuredClone(a), { at: null })));
  // the overlays: what PATCHES changes on top of this GameData, one entry per changed value
  const plain = loadBundle(path.resolve(import.meta.dirname, '..'), { overlays: false });
  assert.deepEqual(plain.metadata.patchStatus, []);
  const overlay = diffBundles(plain, bundle, { at: null });
  // not listed on their own: templates and effect internals, weight (the Mass stat is), art paths
  const unlisted = new Set(['descriptionTemplate', 'modifiers', 'weightKg', 'icon']);
  const applied = bundle.metadata.patchStatus.flatMap((p) => p.changes).filter((c) => c.state === 'applied' && !unlisted.has(c.key));
  const listed = [...['tanks', 'components', 'talents'].flatMap((k) => overlay[k] ?? []).flatMap((x) => x.changes), ...(overlay.added ?? [])];
  assert.ok(listed.length >= applied.length, `overlay diff lists ${listed.length} changes, PATCHES applied ${applied.length}`);
  console.log(`datadiff ok: stats, talents, descriptions, added and removed items; overlays list ${listed.length} change(s)`);
}

// popi's status.json (scripts/sync-status.mjs), from a built site and a failed run's log
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tyr-status-'));
  try {
    const meta = { gameData: { changelist: 123, patchStatus: [{ name: 'p', state: 'applied', late: false }] } };
    fs.writeFileSync(path.join(tmp, 'data.js'), `export const META = ${JSON.stringify(meta)};\nexport const BUNDLE = {};\n`);
    fs.writeFileSync(path.join(tmp, 'deployed'), 'abc def 01\n');
    fs.writeFileSync(path.join(tmp, 'run.log'), Array.from({ length: 60 }, (_, i) => `log ${i}`).join('\n'));
    const env = { SITE_DIR: tmp, STATE: tmp, SYNC_LOG: path.join(tmp, 'run.log'), SYNC_KEY: 'abc ghi 01', UPSTREAM_CL: '124' };
    const failed = syncStatus({ ...env, SYNC_OK: '0', SYNC_FAILED: 'line 9: node scripts/build.mjs' }, new Date(0));
    assert.deepEqual({ ...failed, error: undefined }, { ok: false, at: '1970-01-01T00:00:00.000Z', action: 'failed', key: 'abc ghi 01', deployed: 'abc def 01',
      gamedataCL: 123, upstreamCL: 124, patches: [{ name: 'p', state: 'applied', late: false }], pendingShareIds: null, error: undefined });
    assert.match(failed.error, /^failed: line 9: node scripts\/build\.mjs\nlog 20\n[^]*log 59$/);
    const fine = syncStatus({ ...env, SYNC_OK: '1', SYNC_ACTION: 'up-to-date', UPSTREAM_CL: '' });
    assert.deepEqual([fine.ok, fine.action, fine.upstreamCL, fine.error], [true, 'up-to-date', null, null]);
    assert.equal(syncStatus({ SYNC_OK: '0' }).gamedataCL, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('sync status ok: status.json fields on success and failure');
}

// Share links round-trip for every tank's stock build and for random builds.
let seed = 1;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (list) => list[Math.floor(random() * list.length)];
const shells = index.ammo.filter((a) => a.selectable).map((a) => a.id);
const samples = [];
for (const v of index.vehicles) {
  samples.push(getDefaultSelection(index, v.id));
  for (let k = 0; k < 20; k += 1) {
    const s = getDefaultSelection(index, v.id);
    const comps = [...index.components.map((c) => c.id)].sort(() => random() - 0.5);
    s.componentIds = s.componentIds.map((_, i) => (random() < 0.2 ? '' : comps[i]));
    s.ammoIds = [s.ammoIds[0], pick(shells), pick(shells)];
    s.previewAmmoSlot = Math.floor(random() * 3);
    for (const n of getPlannerTalentsForVehicle(index, v.id)) if (random() < 0.4) s.talentPoints[n.talent.id] = 1 + Math.floor(random() * n.maxPoints);
    samples.push(s);
  }
}
for (const s of samples) assert.deepEqual(decodeShare(encodeShare(s, 'Sample')), { t: 'Sample', sel: s });
// old (version 1) build links still open, and the new ones are shorter
for (const s of samples) {
  for (const title of ['', 'Sample', 'Ünïcode 🚀 [clan] build']) {
    assert.deepEqual(decodeShare(encodeShareV1(s, title)), { t: title, sel: s }, 'version 1 link');
    assert.deepEqual(decodeShare(encodeShare(s, title)), { t: title, sel: s }, 'version 2 link');
    assert.ok(encodeShare(s, title).length < encodeShareV1(s, title).length, 'version 2 is shorter');
    assert.notEqual(encodeShare(s, title)[0], 'A');
  }
}

const imported = { ...reference, talentPoints: { ...reference.talentPoints, 'ram-talent001': 2 } };
const normalized = normalizeSelection(index, imported);
assert.deepEqual(normalized, reference);
const longTitle = '盾'.repeat(47) + '🚀'.repeat(160);
const draftUrl = new URL(buildUrl(PUBLIC_URL, normalized, longTitle));
assert.equal(draftUrl.hash, '');
const draftCode = draftUrl.pathname.split('/').at(-1);
assert.equal(draftUrl.href, `${PUBLIC_URL}b/${draftCode}`);
assert.match(draftCode, CODE_RE);
assert.equal(buildTitle(longTitle), '盾'.repeat(47));
assert.deepEqual(decodeShare(draftCode), { t: buildTitle(longTitle), sel: reference });
assert.equal(buildUrl('https://example.com/planner/', normalized, longTitle), `https://example.com/planner/#s=${draftCode}`);

// Import: a build anywhere in pasted or copied text (site/import.js reads the clipboard with this).
{
  const same = async (text, name) => {
    const found = await findBuild(index, text);
    assert.deepEqual(normalizeSelection(index, found.selection), reference, text.slice(0, 60));
    if (name !== undefined) assert.equal(found.name, name);
  };
  const code = await encodeGameCode(index, reference, 'costco');
  await same(code, 'costco');
  await same(`hey try this:\n\`\`\`\n${code}\n\`\`\` gl hf`);
  await same(`> ${code.replace(/(.{40})/g, '$1\n')}\nthanks!`); // wrapped every 40 characters
  await same(`${code}lol`); // text glued to the end
  await same(`"${code}",`);
  await same(`check out (${buildUrl(PUBLIC_URL, reference, 'costco')}) on discord`, 'costco');
  await same(`see https://example.com/planner/#s=${encodeShare(reference, '')}&v=build`);
  await same(encodeShare(reference, 'bare'), 'bare');
  await same(`notes {"title":"j","selection":${JSON.stringify(reference)}} end`, 'j');
  await assert.rejects(findBuild(index, 'nothing to see here {not json}'), (e) => e.noBuild === true);
  await assert.rejects(findBuild(index, `broken ${code.slice(0, 60)} end`), /Invalid game code/);
  console.log('import ok: game codes, links and JSON found inside surrounding text');
}

// Screenshot import: an Ark loadout on the game's Tech Tree screen, as Windows' Snipping Tool saved it
// (1288 x 811, CL 40397). Checked while Ark's tree still has these talents where they were.
{
  // Two game screenshots of Ark: a 1288 x 811 window and a 1919 x 1079 (16:9) one, where the tiers sit
  // further apart for the same tile size.
  const fixtures = [
    {
      file: 'tech-tree-ark.png',
      componentIds: ['driftsparker', 'phasemodule', 'senseoverdrive'],
      talentPoints: {
        'bush-talent001': 3, 'bush-talent002': 2, 'bush-talent006': 5, 'bush-talent007': 5, 'bush-talent010': 1,
        'bush-talent011': 2, 'bush-talent014': 2, 'bush-talent018': 5, 'bush-talent020': 5, 'bush-talent027': 1,
      },
    },
    {
      file: 'tech-tree-ark-16x9.png',
      componentIds: ['signatureobscurer', 'energyvent', 'senseoverdrive'],
      talentPoints: {
        'bush-talent001': 3, 'bush-talent003': 2, 'bush-talent005': 3, 'bush-talent006': 5, 'bush-talent009': 1,
        'bush-talent010': 5, 'bush-talent014': 1, 'bush-talent018': 5, 'bush-talent019': 2, 'bush-talent021': 3,
        'bush-talent027': 1,
      },
    },
  ];
  const layout = {
    '001': [0, 0], '002': [0, 1], '003': [0, 2], '005': [1, 0], '006': [1, 1], '007': [1, 2], '009': [2, 0], '010': [2, 1],
    '011': [2, 2], '014': [3, 1], '018': [4, 1], '019': [4, 2], '020': [4, 3], '021': [5, 0], '027': [6, 2],
  };
  const ark = index.talentTreeById.get('bush');
  if (Object.entries(layout).every(([n, [tier, row]]) => ark?.nodes.some((node) => node.talentId === `bush-talent${n}` && node.tier === tier && node.row === row))) {
    for (const { file, componentIds, talentPoints } of fixtures) {
      const shot = readScreenshot(index, readPng(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', file))), SIGNATURES);
      assert.deepEqual(shot.warnings, [], file);
      assert.deepEqual(shot.selection, {
        vehicleId: 'bush',
        ammoIds: ['standard', 'highexplosive', 'mobility'],
        componentIds,
        talentPoints,
        previewAmmoSlot: 0,
      }, file);
    }
    console.log('screenshot ok: two Ark tech trees (1288 x 811 and 16:9) read with their ranks, keystone, components and shells');
  } else {
    console.log('screenshot check skipped: Ark tree changed since the fixtures');
  }
  const blank = { width: 320, height: 200, data: new Uint8ClampedArray(320 * 200 * 4).fill(30) };
  assert.throws(() => readScreenshot(index, blank, SIGNATURES), (e) => e.noBuild === true);
}

// Replays. Real replays name other players, so they stay out of the repository; the solver is checked on
// what a replay would record for random valid builds (every rank it calls measured or counted must be right,
// and every build it returns must be legal), and on any replays put in local/replays (git-ignored).
const legal = (selection) => {
  const nodes = index.talentTreeById.get(selection.vehicleId).nodes;
  const tp = selection.talentPoints;
  const total = Object.values(tp).reduce((a, b) => a + b, 0);
  const keystone = nodes.some((n) => n.isKeystone && tp[n.talentId]);
  const gates = nodes.every((n) => !tp[n.talentId] || nodes.reduce((s, m) => s + (m.tier < n.tier ? tp[m.talentId] ?? 0 : 0), 0) >= 5 * n.tier);
  return gates && total <= 31 && (!keystone || total === 31) && nodes.every((n) => (tp[n.talentId] ?? 0) <= n.maxPoints);
};
{
  await assert.rejects(replayBuilds(index, new Uint8Array(100)), /not a UE replay file/);
  let solved = 0, exact = 0, ranks = 0, known = 0;
  for (const v of index.vehicles) {
    const plannerNodes = getPlannerTalentsForVehicle(index, v.id);
    for (let i = 0; i < 20; i++) {
      // a random legal build: points go one at a time to a talent the rules allow, keystone on half of them
      const sel = getDefaultSelection(index, v.id);
      const comps = [...index.components.map((c) => c.id)].sort(() => random() - 0.5);
      sel.componentIds = sel.componentIds.map((_, k) => (random() < 0.3 ? '' : comps[k]));
      sel.talentPoints = {};
      const wantKeystone = i % 2 === 0;
      for (let spent = 0; spent < 31;) {
        const options = plannerNodes.filter((n) => (n.isKeystone ? wantKeystone && !plannerNodes.some((k) => k.isKeystone && sel.talentPoints[k.talent.id]) : spent < 30)
          && canIncrementTalentPoint(n, plannerNodes, sel.talentPoints, sel.talentPoints[n.talent.id] ?? 0, n.maxPoints, spent));
        if (!options.length) break;
        const n = pick(options);
        sel.talentPoints[n.talent.id] = (sel.talentPoints[n.talent.id] ?? 0) + 1;
        spent++;
      }
      if (!wantKeystone) for (const id of Object.keys(sel.talentPoints)) if (random() < 0.1) delete sel.talentPoints[id]; // fewer points
      if (!legal(sel)) continue;
      const out = solveBuild(index, v, recordedBuild(index, sel));
      assert.ok(legal(out.selection), `${v.id} #${i}: solved build is not legal`);
      for (const [id, how] of Object.entries(out.talentSources)) {
        if (how !== 'measured' && how !== 'counted') continue;
        known++;
        assert.equal(out.selection.talentPoints[id], sel.talentPoints[id], `${v.id} #${i}: ${id} was ${how} wrong`);
      }
      ranks += Object.keys(sel.talentPoints).length;
      if (wantKeystone && Object.values(out.talentSources).every((s) => s !== 'guessed')) exact++;
      solved++;
    }
  }
  const dir = path.join(import.meta.dirname, '..', 'local', 'replays');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.replay')) : [];
  const read = (f) => fs.readFileSync(path.join(dir, f));
  let builds = 0, exactReal = 0;
  for (const f of files) {
    const replay = await replayBuilds(index, read(f));
    assert.ok(replay.players.length >= 2, f);
    for (const p of replay.players.filter((q) => q.selection)) {
      assert.deepEqual(normalizeSelection(index, p.selection), p.selection, `${f}: ${p.name}`);
      assert.ok(legal(p.selection), `${f}: ${p.name}'s build is not legal`);
      builds++;
      if (p.exact) exactReal++;
    }
  }
  // match summaries for the Replays view: every local replay, then the statistics over them
  const summaries = [];
  for (const f of files) summaries.push(await summarizeReplay(index, read(f)));
  for (const m of summaries) {
    assert.ok(m.players.filter((p) => p.me).length <= 1 && m.teams.length === 2, `${m.key}: one recorder, two teams`);
    for (const p of m.players) if (p.killedBy) assert.ok(m.players.some((q) => q.name === p.killedBy && q.team !== p.team), `${m.key}: ${p.name} killed by an enemy`);
    if (m.end) { // the scoreboard: a decided match, and a stats row for (nearly) everyone
      assert.ok(['win', 'loss'].includes(m.outcome) && ['eliminated', 'captured', 'time'].includes(m.end.condition), `${m.key}: scoreboard result`);
      assert.ok(m.players.filter((p) => p.score).length >= m.players.length - 2, `${m.key}: scoreboard rows`);
    }
  }
  const scored = summaries.filter((m) => m.end).length;
  if (summaries.length) {
    // share links: a stats snapshot and a match snapshot survive the round trip, and fit Discord's 2,000
    const { encodeShareData, decodeShareData } = await import('../site/share-code.js');
    const { statsSnapshot, matchSnapshot, matchFromSnapshot } = await import('../site/share-stats.js');
    const statsCode = await encodeShareData('r', statsSnapshot(summaries, analyze(summaries, { vehicles: index.vehicleById }), 'All matches'));
    assert.ok(statsCode.length < 400 && (await decodeShareData(statsCode)).data.all[0] === summaries.length, `stats share code is ${statsCode.length} characters`);
    const statsBack = (await decodeShareData(statsCode)).data, statsIn = statsSnapshot(summaries, analyze(summaries, { vehicles: index.vehicleById }), 'All matches');
    assert.deepEqual({ ...statsBack, from: 0, to: 0 }, { ...statsIn, from: 0, to: 0 }, 'stats snapshot round-trips');
    // links from before the packed format still open
    const { encodeLegacyShareData } = await import('../site/share-code.js');
    assert.deepEqual((await decodeShareData(await encodeLegacyShareData('r', statsIn))).data.tanks, statsIn.tanks, 'old stats link');
    for (const m of summaries.filter((x) => x.end).slice(0, 10)) {
      const all = { names: true, clans: true, keystones: true, killers: true, health: true };
      const code = await encodeShareData('m', matchSnapshot(m, all));
      const back = matchFromSnapshot((await decodeShareData(code)).data);
      assert.ok(code.length < 900, `${m.key}: match share code is ${code.length} characters`);
      const rows = (ps) => ps.map((p) => [p.name, p.team, p.score?.damage, !!p.me]).sort((x, y) => x[0].localeCompare(y[0]));
      assert.deepEqual(rows(back.players), rows(m.players), `${m.key}: shared match players`);
      const snap = matchSnapshot(m, all), got = (await decodeShareData(code)).data;
      assert.deepEqual(got.p, snap.p, `${m.key}: shared match rows`);
      assert.deepEqual(got.teams.map((t) => t[2].map((x) => x[0])), snap.teams.map((t) => t[2].map((x) => x[0])), `${m.key}: health curve times`);
      // by default: names only for the sharer's party, no clans, no health curves, and a much shorter link
      const lean = matchSnapshot(m), leanCode = await encodeShareData('m', lean);
      const mine = m.players.find((p) => p.me);
      assert.deepEqual(lean.p.map((r) => r[0]).filter(Boolean).sort(), m.players.filter((p) => p.me || (mine?.party && p.party === mine.party)).map((p) => p.name).sort(), `${m.key}: default names`);
      assert.deepEqual((await decodeShareData(leanCode)).data.p, lean.p, `${m.key}: lean link round-trips`);
      assert.ok(lean.p.every((r) => r[9] === 0 && r[8] === 0 && r[6] === -1) && lean.teams.every((t) => !t[2].length), `${m.key}: no clans, keystones, killers or health by default`);
      assert.ok(leanCode.length < 200, `${m.key}: default match link is ${leanCode.length} characters`);
    }
    assert.equal(await decodeShareData('r-not!a!code'), null);
    const a = analyze(summaries, { vehicles: index.vehicleById });
    assert.equal(a.all.n, summaries.length);
    assert.equal(a.byMap.reduce((s, t) => s + t.n, 0), summaries.length);
  }
  console.log(`replays ok: ${solved} random builds solved, ${known} of ${ranks} ranks measured or counted and all right (${exact} keystone builds exact)`
    + (files.length ? `; ${builds} builds from ${files.length} local replays, all legal, ${exactReal} exact; match summaries consistent, ${scored} with the scoreboard, share links round-trip` : '; non-replays rejected'));
}

// Replay analyzer statistics on two made-up matches: results, likely results, parties, kills, filters.
{
  const player = (name, team, extra = {}) => ({ name, team, tank: 'vanguard', components: [], party: null, diedAt: null, killedBy: null, ...extra });
  const teams = (h0, h1) => [{ team: 0, health: h0, maxHealth: 100, healthOverTime: [[10, h0]] }, { team: 1, health: h1, maxHealth: 100, healthOverTime: [[10, h1]] }];
  const won = { key: 'a', map: 'Divide', startedAt: '2026-12-01T20:00:00Z', seconds: 300, outcome: 'win', teams: teams(40, 0), players: [
    player('me', 0, { me: true, party: 'p1' }), player('friend', 0, { party: 'p1' }), player('foe', 1, { killedBy: 'me', diedAt: 100 }), player('foe2', 1, { tank: 'bush', diedAt: 120, killedBy: 'friend' }),
  ] };
  const left = { key: 'b', map: 'Scorch', startedAt: '2026-12-02T20:00:00Z', seconds: 200, outcome: 'behind', teams: teams(20, 60), players: [
    player('me', 0, { me: true, diedAt: 150, killedBy: 'foe' }), player('foe', 1),
  ] };
  assert.equal(mapName('Map_WindValley'), 'Wind Valley');
  assert.equal(mapName('Map_Core_V2'), 'Core');
  assert.equal(resultOf(left, true), 'loss');
  assert.equal(resultOf(left, false), null);
  const a = analyze([won, left], { vehicles: index.vehicleById });
  assert.deepEqual([a.all.n, a.all.wins, a.all.losses, a.all.likely, a.kills, a.deaths], [2, 1, 1, 1, 1, 1]);
  assert.deepEqual([a.party.n, a.party.wins, a.solo.n, a.solo.losses], [1, 1, 1, 1]);
  assert.equal(a.partners[0].label, 'friend');
  assert.equal(a.foes[0].label, 'foe');
  assert.equal(a.foes[0].killedByMe, 1);
  assert.equal(a.enemyTanks.find((t) => t.id === 'bush').n, 1);
  assert.equal(analyze([won, left], { likely: false }).all.decided, 1);
  assert.deepEqual([...partyLetters(won).values()], ['A']);
  assert.deepEqual(filterMatches([won, left], { party: 'party' }).map((m) => m.key), ['a']);
  assert.deepEqual(filterMatches([won, left], { map: 'Scorch' }).map((m) => m.key), ['b']);
  console.log('replay stats ok: results, likely results, parties, kills and filters');
}

const entry = { title: 'Fuse build', sel: reference };
const oldList = parseSaved(JSON.stringify([entry, { ...entry, title: 'Fuse Build' }]));
assert.equal(snapshotName(oldList, 'Fuse build'), 'Fuse build 2');
assert.equal(renameSaved(oldList, 'Fuse build', 'Fuse Build'), null);
assert.deepEqual(removeSaved(oldList, 'Fuse Build'), [entry]);
assert.equal(renameSaved(oldList, 'Fuse build', 'Flanker')[0].title, 'Flanker');
const revision = { ...entry, sel: { ...reference, previewAmmoSlot: 1 } };
assert.notEqual(selectionKey(revision.sel), selectionKey(reference));
assert.deepEqual(putSaved(oldList, revision), { list: [revision, oldList[1]], replaced: entry, dropped: [] });
const fullList = Array.from({ length: MAX_SAVED }, (_, i) => ({ ...entry, title: String(i) }));
assert.deepEqual(putSaved(fullList, entry).dropped, [fullList.at(-1)]);

const build = { title: 'official costco build', selection: reference };
const originalCode = 'TYR01_JAMAAHicldJPS8NAEAXwp-LFD-ChF-tF8RKaQFOvJYjeihp632wnydDNbtg_Yr69WASLktCd4_Kb5fGYGYBn0VGvxJBsqWWpKNkK3QRhd7gAcHcsCtP1RpP2LnnnRgsfLG0qJ4Mli5sx2XLtC2XEHrejhJQqWmEbsjgHcH8M110XNHs2OimHnpIXbtqnz14Zxx-Ehym6rlixH97ImWAl4XuuAZi6ZslCzaVxXpp5FVjtMJtsY3xv8wpc_U1dCkXal5Z-v_h5WyxSXMbw7H8nU3yJsxiex4VZHc7iVJ4uo7KneRx_jMqeZXE8PxT5BfyS9qY';
const payload = (code) => {
  const bytes = Buffer.from(code.slice(6), 'base64url');
  const binary = inflateSync(bytes.subarray(4));
  assert.equal(binary.length, bytes.readInt32LE(0));
  return binary;
};
assert.deepEqual(payload(await encodeGameCode(index, build.selection, build.title)), payload(originalCode));

const unicodeTitle = 'Éclair ⚔️ 坦克 🚀';
assert.deepEqual(decodeShare(encodeShare(build.selection, unicodeTitle)), { t: unicodeTitle, sel: build.selection });
const binary = payload(await encodeGameCode(index, build.selection, unicodeTitle));
let offset = 0;
function int32() {
  const value = binary.readInt32LE(offset);
  offset += 4;
  return value;
}
function string() {
  const size = int32();
  if (!size) return '';
  const width = size < 0 ? 2 : 1;
  const bytes = binary.subarray(offset, offset + Math.abs(size) * width);
  offset += bytes.length;
  assert.equal(width === 2 ? bytes.readUInt16LE(bytes.length - 2) : bytes.at(-1), 0);
  return bytes.subarray(0, -width).toString(width === 2 ? 'utf16le' : 'latin1');
}
function tags() {
  return Array.from({ length: int32() }, string);
}
assert.equal(string(), 'Gameplay.Vehicle.Vanguard');
assert.deepEqual(tags(), ['Gameplay.Components.SignatureObscurer', 'Gameplay.Components.ShiftCloak', 'Gameplay.Components.ShellCharger']);
assert.deepEqual(tags(), ['Gameplay.Ammunition.Type.HighExplosive', 'Gameplay.Ammunition.Type.AbilityResource']);
assert.equal(int32(), 0);
assert.equal(string(), unicodeTitle);
assert.equal(string(), 'Gameplay.Vehicle.Vanguard');
assert.equal(string(), unicodeTitle);
assert.equal(int32(), index.talentTreeById.get('vanguard').version);
const allocations = Array.from({ length: int32() }, () => [string(), int32()]);
assert.deepEqual(Object.fromEntries(allocations), Object.fromEntries(Object.entries(build.selection.talentPoints).map(([id, points]) => [index.talentById.get(id).key, points])));
assert.equal(offset, binary.length);
assert.throws(() => decodeShare('AQ'), /share link/);
assert.throws(() => decodeShare('not a code'), /share link/);

const defaults = getDefaultSelection(index, 'vanguard');
const original = await decodeGameCode(index, originalCode);
assert.deepEqual(original.selection, { ...build.selection, previewAmmoSlot: defaults.previewAmmoSlot });
assert.equal(original.name, build.title);
assert.deepEqual(original.warnings, []);

const gameSample = await decodeGameCode(index, 'TYR01_JQEAAHicfc89CsJAEAXgQTtPkM6fxm7BI6j4gxgQkfSbdUgGZ3eWzUbMob2D0SoWyYOp3jfFSwDgoC161o3KsCTDqK5oNDOM227W7bdivTh0sVJZzW4TUD8wwLzHpGSCXFhHcgVMe9Be54GMjhJg1JJll62trR1FEqdujUd1pKLcvTxLRU-ExRBNJSem2MA3k_bOou9Sx9kKkoHJ__J9-r3DB8bbWXk');
assert.deepEqual(gameSample.selection, {
  vehicleId: 'recall',
  ammoIds: ['standard', 'highexplosive', 'mobility'],
  componentIds: ['vulnbreaker', 'microplating', 'fabricator'],
  talentPoints: {},
  previewAmmoSlot: 0,
});
assert.equal(gameSample.name, 'Loadout 1');

const unicode = await decodeGameCode(index, await encodeGameCode(index, build.selection, unicodeTitle));
assert.equal(unicode.name, unicodeTitle);
assert.deepEqual(unicode.selection.talentPoints, build.selection.talentPoints);

const tree = index.talentTreeById.get('vanguard');
const sparse = {
  ...defaults,
  ammoIds: ['standard', 'standard', 'abilityresource'],
  componentIds: ['', 'shiftcloak', ''],
  talentPoints: { [tree.nodes[0].talentId]: 1, [tree.nodes[2].talentId]: index.talentById.get(tree.nodes[2].talentId).maxPoints },
};
const roundTrip = await decodeGameCode(index, await encodeGameCode(index, sparse, 'Sparse'));
assert.deepEqual(roundTrip, { selection: sparse, name: 'Sparse', warnings: [] });

const writer = () => {
  const parts = [];
  const api = {
    int(value) { const b = Buffer.alloc(4); b.writeInt32LE(value); parts.push(b); return api; },
    str(value) {
      if (!value) return api.int(0);
      if (/[^\x00-\x7f]/.test(value)) { api.int(-(value.length + 1)); parts.push(Buffer.from(value + '\0', 'utf16le')); }
      else { api.int(value.length + 1); parts.push(Buffer.from(value + '\0', 'latin1')); }
      return api;
    },
    tags(values) { api.int(values.length); values.forEach(api.str); return api; },
    done() { return Buffer.concat(parts); },
  };
  return api;
};
const wrap = (binary, size = binary.length, extra = Buffer.alloc(0)) => {
  const head = Buffer.alloc(4);
  head.writeInt32LE(size);
  return 'TYR01_' + Buffer.concat([head, deflateSync(binary), extra]).toString('base64url');
};
const vanguard = 'Gameplay.Vehicle.Vanguard';
const talentKey = (id) => index.talentById.get(id).key;
const build2 = (options = {}) => {
  const { vehicle = vanguard, components = ['', '', ''], ammo = ['Gameplay.Ammunition.Type.Standard', 'Gameplay.Ammunition.Type.Standard'], name = 'T', treeVehicle = vehicle, version = tree.version, talents = [] } = options;
  const w = writer().str(vehicle).tags(components).tags(ammo).int(0).str(name).str(treeVehicle).str(name).int(version).int(talents.length);
  for (const [key, points] of talents) w.str(key).int(points);
  return w.done();
};
const good = build2();
assert.equal((await decodeGameCode(index, wrap(good))).selection.vehicleId, 'vanguard');

const fails = async (code, pattern) => assert.rejects(() => decodeGameCode(index, code), pattern);
const goodCode = wrap(good);
await fails('', /TYR01_/);
await fails('TYR02_' + goodCode.slice(6), /TYR01_/);
await fails('TYR01_!!!', /base64url/);
await fails(goodCode.slice(0, -12), /Invalid game code/);
await fails(goodCode.slice(0, 12), /Invalid game code/);
await fails(wrap(good, 1 << 21), /declared size/);
await fails(wrap(good, 0), /declared size/);
await fails(wrap(good, good.length - 1), /larger than its declared size/);
await fails(wrap(good, good.length + 1), /declares/);
await fails(wrap(Buffer.concat([good, Buffer.from([0])])), /trailing/);
await fails(wrap(good, good.length, Buffer.from([0])), /Invalid game code/);
await fails(wrap(good.subarray(0, good.length - 2)), /Invalid game code/);
await fails(wrap(build2({ vehicle: 'Gameplay.Vehicle.Nope', treeVehicle: 'Gameplay.Vehicle.Nope' })), /Unknown vehicle/);
await fails(wrap(build2({ treeVehicle: 'Gameplay.Vehicle.Ram' })), /talent tree/);
await fails(wrap(build2({ components: ['Gameplay.Components.ShiftCloak', '', 'Gameplay.Components.ShiftCloak'] })), /duplicate component/);
await fails(wrap(Buffer.from([0x7f, 0xff, 0xff, 0xff])), /bad string length/);
await fails(wrap(writer().int(5).done().subarray(0, 4)), /bad string length|ends unexpectedly/);
await fails(wrap(Buffer.concat([Buffer.from([5, 0, 0, 0]), Buffer.from('ABCDE')])), /NUL/);
await fails(wrap(build2({ ammo: ['Gameplay.Ammunition.Type.Standard'] })), /ammo entries/);

const messy = await decodeGameCode(index, wrap(build2({
  version: tree.version + 1,
  components: ['Gameplay.Components.Nope', 'Gameplay.Components.ShiftCloak', ''],
  ammo: ['Gameplay.Ammunition.Type.Nope', 'Gameplay.Ammunition.Type.AbilityResource'],
  talents: [
    [talentKey(tree.nodes[0].talentId), 99],
    [talentKey(tree.nodes[tree.nodes.length - 1].talentId), 1],
    ['Gameplay.TalentTree.Vanguard.Talent999', 1],
    [index.talentById.get(index.talentTreeById.get('ram').nodes[0].talentId).key, 1],
  ],
})));
assert.deepEqual(messy.selection.componentIds, ['', 'shiftcloak', '']);
assert.deepEqual(messy.selection.ammoIds, [defaults.ammoIds[0], defaults.ammoIds[1], 'abilityresource']);
assert.deepEqual(messy.selection.talentPoints, {
  [tree.nodes[0].talentId]: index.talentById.get(tree.nodes[0].talentId).maxPoints,
  [tree.nodes[tree.nodes.length - 1].talentId]: 1,
});

const legacy = await decodeGameCode(index, wrap(build2({
  ammo: ['Gameplay.Ammunition.Type.HighExplosive', 'Gameplay.Ammunition.Type.Standard', 'Gameplay.Ammunition.Type.AbilityResource'],
})));
assert.deepEqual(legacy.selection.ammoIds, [defaults.ammoIds[0], 'standard', 'abilityresource']);
assert.deepEqual(legacy.warnings, []);
console.log(`sharing ok: ${samples.length} share links round-trip; game payload matches tyrhq.com's export; UTF-16 names and two configurable ammo slots preserved; game codes decode, round-trip and reject malformed input`);

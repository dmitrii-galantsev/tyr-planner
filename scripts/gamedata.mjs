import fs from 'node:fs';
import path from 'node:path';
import { fillTalentDescription } from '../site/vendor/tyrhq-engine.js';
import { addTerrapin } from './terrapin.mjs';
import { addClientItems } from './client-items.mjs';

// Balance patches the live game has but GameData doesn't yet. Each change names the value before and after:
// while GameData still has the old value it is applied ("applied"); once GameData has the new one it is left
// alone ("absorbed"); any other value means the overlay is stale and the build stops ("drift"), unless GameData
// is already at or past the patch's live changelist, when later patches may have moved it on ("moved-on").
// A patch is shown on the site while any of its changes applies; it retires itself once GameData catches up.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function makeChanger(patch, changelist, log) {
  const expectAbsorbed = patch.liveCL != null && changelist >= patch.liveCL;
  const record = (target, key, from, to, state) => log.push({ target, key, from, to, state });
  const drift = (target, key, actual, from, to) => {
    const msg = `patch overlay "${patch.name}": ${target} ${key} is ${JSON.stringify(actual)}, expected ${JSON.stringify(from)} (before) or ${JSON.stringify(to)} (after)`;
    if (expectAbsorbed) { record(target, key, from, to, 'moved-on'); return; }
    throw new Error(msg);
  };
  return {
    // set obj[key] from `from` to `to`
    set(target, obj, key, from, to) {
      if (!obj) throw new Error(`patch overlay "${patch.name}": ${target} is missing from GameData`);
      if (same(obj[key], from)) { obj[key] = to; record(target, key, from, to, 'applied'); }
      else if (same(obj[key], to)) record(target, key, from, to, 'absorbed');
      else drift(target, key, obj[key], from, to);
    },
    // replace text inside obj[key]
    text(target, obj, key, from, to) {
      const v = String(obj?.[key] ?? '');
      if (v.includes(from)) { obj[key] = v.replace(from, to); record(target, key, from, to, 'applied'); }
      else if (v.includes(to)) record(target, key, from, to, 'absorbed');
      else drift(target, key, v, from, to);
    },
    // anything else: check() says 'from' | 'to' | other; apply() runs for 'from'
    custom(target, key, check, apply) {
      const state = check();
      if (state === 'from') { apply(); record(target, key, null, null, 'applied'); }
      else if (state === 'to') record(target, key, null, null, 'absorbed');
      else drift(target, key, state, 'old', 'new');
    },
  };
}

const PATCHES = [
  {
    name: '11/9/26 balance patch',
    liveCL: 37953,
    apply(bundle, c) {
      c.set('component hullbellows', bundle.components.find((x) => x.id === 'hullbellows'), 'pointValues', [85], [95]);
      c.text('Valor ability', bundle.vehicles.find((v) => v.slug === 'valor').ability, 'description', '150% of base Shell Damage', '160% of base Shell Damage');
    },
  },
  {
    name: '11/19/26 balance patch',
    liveCL: 37953,
    source: 'https://store.steampowered.com/news/app/2445260/view/678515671123886389',
    apply(bundle, c) {
      const component = (id) => bundle.components.find((x) => x.id === id);
      c.set('component weaknessanalyzer', component('weaknessanalyzer'), 'pointValues', [1], [1.5]);
      const hardening = component('adaptivehardening');
      const hardeningText = 'Reduces Damage Taken while spotted, reaching the 12% cap after 40 seconds. Resets on going unspotted.';
      c.set('component adaptivehardening', hardening, 'description', 'Reduces Damage Taken by value each second you are spotted. Maxes out at 12% and resets on going unspotted.', hardeningText);
      c.set('component adaptivehardening', hardening, 'descriptionTemplate', 'Reduces Damage Taken by {LevelValuePercent} each second you are spotted. Maxes out at 12% and resets on going unspotted.', hardeningText);
      const fabricator = component('fabricator');
      c.set('component fabricator', fabricator, 'description', 'Generates value Secondary and Tertiary Shells every 60 seconds', 'Generates value Tertiary Shells every 60 seconds');
      c.set('component fabricator', fabricator, 'descriptionTemplate', 'Generates {LevelValue} Secondary and Tertiary Shells every 60 seconds', 'Generates {LevelValue} Tertiary Shells every 60 seconds');
      const duplicator = component('duplicator');
      const oldText = 'Increases base Shell Damage by <bold>5 and <bold>Doubles the number of shells gained from all sources';
      const newText = 'Increases base Shell Damage by 5 and doubles Secondary Shells gained from all sources.';
      c.set('component duplicator', duplicator, 'description', oldText, newText);
      c.set('component duplicator', duplicator, 'descriptionTemplate', oldText, newText);
      const shellGain = bundle.effects.find((e) => e.id === 'ge-components-shellgainpercent-ge-components-shellgainpercent');
      const attributes = () => shellGain.modifiers.map((m) => m.attribute).join(',');
      c.custom('effect shellgainpercent', 'modifiers', () => {
        if (attributes() === 'CaptureZoneShellsGainedMultiplier,StartingSecondaryShellsCount,StartingTertiaryShellsCount') return 'from';
        if (attributes() === 'StartingSecondaryShellsCount') return 'to';
        return attributes();
      }, () => { shellGain.modifiers = shellGain.modifiers.filter((m) => m.attribute === 'StartingSecondaryShellsCount'); });
    },
    // a note with no GameData field: added while the rest of the patch is still an overlay
    notes(bundle) {
      bundle.vehicles.find((v) => v.slug === 'seeker').ability.description += ' The November 19 patch increased the droid’s flight speed by 50% and fixed its ability to spot stealthed Phantoms.';
    },
  },
  {
    name: '12/3/26 balance patch',
    liveCL: 41548, // the client changelist the patch shipped in (from replays)
    source: 'https://store.steampowered.com/news/app/2445260/view/678516939583128148',
    apply(bundle, c) {
      const stats = (slug) => bundle.vehicles.find((v) => v.slug === slug)?.stats;
      c.set('tank phantom', stats('phantom'), 'GunMaxDepression', -5, -8);
      c.set('tank phantom', stats('phantom'), 'GunMaxElevation', 5, 8);
      c.set('tank seeker', stats('seeker'), 'AbilityCost', 40, 33);
      c.set('tank tempest', stats('tempest'), 'AbilityCost', 33, 25);
      c.set('tank atlas', stats('atlas'), 'GunMaxDepression', -7.5, -10);
      c.set('talent terrapin-talent027', bundle.talents.find((t) => t.id === 'terrapin-talent027'), 'pointValues', [6], [10]);
    },
  },
  {
    name: '12/17/26 Ignite update',
    liveCL: 43444, // checked against the live client's exports and its tech trees on 12/17
    source: 'https://store.steampowered.com/news/app/2445260/view/667259208409809493',
    client: 43444, // the client build its added items come from (footer credit)
    apply(bundle, c) {
      const vehicle = (id) => bundle.vehicles.find((v) => v.id === id);
      const terrapin = vehicle('terrapin');
      c.set('tank terrapin', terrapin?.stats, 'Mass', 55000, 85000);
      c.set('tank terrapin', terrapin, 'weightKg', 55000, 85000);
      c.set('tank terrapin', terrapin?.stats, 'AbilityDuration', 20, 15); // not in the notes; the client has it
      c.set('tank fuse', vehicle('vanguard'), 'isWorkInProgress', true, false); // out of the Alpha Program
      c.set('tank fuse', vehicle('vanguard')?.ability, 'icon', '/Game/UI/HUD/Textures/T_UI_HUD_KillConfirm.T_UI_HUD_KillConfirm',
        '/TyrVehicleVanguard/UI/T_UI_AbilityIcons_Glom.T_UI_AbilityIcons_Glom'); // its own art instead of a placeholder
      // Pyre (the client's Burn), Impact and Technical shells, Muzzle Damp: the client's rows and tree
      addClientItems(bundle, CLIENT_43444, c);
    },
  },
];
const CLIENT_43444 = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'snapshots', 'client-43444.json'), 'utf8'));

function applyPatches(bundle, changelist) {
  const status = [];
  for (const p of PATCHES) {
    const log = [];
    p.apply(bundle, makeChanger(p, changelist, log));
    const applied = log.filter((x) => x.state === 'applied').length;
    // GameData already at or past the patch yet still on the old value: it lags (descriptions often do)
    const late = p.liveCL != null && changelist >= p.liveCL && applied > 0;
    if (applied && p.notes && !late) p.notes(bundle);
    status.push({ name: p.name, source: p.source ?? null, liveCL: p.liveCL ?? null, late, state: applied === log.length ? 'applied' : applied ? 'partial' : 'absorbed', changes: log });
  }
  return status;
}

// options.runtime: GameData's runtime.json text or object to use instead of the submodule's (scripts/datadiff.mjs
// reads older ones from git); options.overlays: false leaves PATCHES out (patchStatus is then empty).
export function loadBundle(root, { runtime, overlays = true } = {}) {
  let bundle;
  if (runtime != null) bundle = typeof runtime === 'string' ? JSON.parse(runtime) : structuredClone(runtime);
  else {
    const file = path.join(root, 'GameData', 'generated', 'runtime.json');
    if (!fs.existsSync(file)) throw new Error(`${file} is missing: run git submodule update --init`);
    bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  delete bundle.maps;
  bundle.metadata ??= {};
  const changelist = bundle.metadata.sourceChangelist ?? 0;
  const status = overlays ? applyPatches(bundle, changelist) : [];
  const live = status.filter((p) => p.state !== 'absorbed');
  bundle.metadata.patchStatus = status;
  bundle.metadata.patches = live.map((p) => p.name);
  bundle.metadata.patchSource = live.at(-1)?.source ?? null;
  // items GameData lacks, added from a client snapshot: credited in the footer while any is still an overlay
  const fromClient = PATCHES.filter((p) => p.client && status.find((s) => s.name === p.name)?.changes.some((x) => x.key === 'added' && x.state === 'applied'));
  bundle.metadata.clientItemsChangelist = fromClient.length ? Math.max(...fromClient.map((p) => p.client)) : null;
  const client = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'snapshots', 'client-39928.json'), 'utf8'));
  if (changelist < client.changelist) {
    for (const v of bundle.vehicles) {
      const stock = client.tanks[v.key];
      if (!stock) continue;
      for (const [key, value] of Object.entries(stock)) {
        if (typeof v.stats[key] === 'number') v.stats[key] = value;
      }
    }
    bundle.metadata.clientStockChangelist = client.changelist;
  }
  addTerrapin(bundle, client);
  for (const c of bundle.components) {
    c.description = fillTalentDescription(c.description ?? '', c.pointValues ?? [], c.valueTokens ?? [], 1, 1);
  }
  return bundle;
}

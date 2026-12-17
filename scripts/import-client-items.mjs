// Writes a planner snapshot of things the live game has and GameData does not yet: a new tank (stats, text,
// talents and its tech tree), new shells and new components, with the gameplay effects they use. Inputs are
// one client build's decoded exports (CUE4Parse JSON) and that build's tree layout, which only the running
// client holds (the server sends it at login), read from the client's memory without changing anything.
//
//   node scripts/import-client-items.mjs --cl 43444 --dump <exported-json-dir> --tree <tree-scan.json> \
//     --tank Burn --tree-version 40585 --ammo Impact,Technical --components MuzzleDamp > scripts/snapshots/client-43444.json
//
// <exported-json-dir> holds Tyr/Content/... and Tyr/Plugins/... as CUE4Parse writes them, including the tank's
// string table (ST_Vehicle_<Tank>.json). The tree scan is a list of arrays of {tag, maxPoints, row, tier,
// keystone, prerequisites}; the copies that agree most often win, and they must cover every node.
// --tree-version: the tree's own version, which the game writes into loadout codes (TYR01_…) and the client's
// data does not hold: read it from a code the game exported for that tank. Without it, the changelist is used.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const strip = (s) => String(s ?? '').replace(/^[A-Za-z]+::/, '');
const text = (t) => t?.SourceString ?? t?.LocalizedString ?? t?.CultureInvariantString ?? '';
// GameData's names for EGameplayModOp (UE 5.6 renamed Multiplicitive and Division)
const OPS = { Additive: 'AddBase', Multiplicitive: 'MultiplyAdditive', Division: 'DivideAdditive', Override: 'Override',
  MultiplyCompound: 'MultiplyCompound', AddFinal: 'AddFinal', AddBase: 'AddBase', MultiplyAdditive: 'MultiplyAdditive', DivideAdditive: 'DivideAdditive' };

function rows(dump, rel) {
  const file = path.join(dump, rel);
  if (!fs.existsSync(file)) throw new Error(`missing export: ${rel}`);
  return readJson(file)[0].Rows;
}

// "/Game/Blueprints/X/GE_Y.GE_Y_C" -> Tyr/Content/Blueprints/X/GE_Y.json; "/TyrVehicleBurn/Ability/GE_Y.GE_Y_C" ->
// Tyr/Plugins/GameFeatures/Vehicles/TyrVehicleBurn/Content/Ability/GE_Y.json
function assetFile(dump, assetPath) {
  const pkg = assetPath.split('.')[0];
  const [, root, ...rest] = pkg.split('/');
  if (root === 'Game') return path.join(dump, 'Tyr', 'Content', ...rest) + '.json';
  const plugin = fs.readdirSync(path.join(dump, 'Tyr', 'Plugins', 'GameFeatures'), { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => path.join(dump, 'Tyr', 'Plugins', 'GameFeatures', d.name, root))
    .find((dir) => fs.existsSync(dir));
  if (!plugin) throw new Error(`no plugin folder for ${assetPath}`);
  return path.join(plugin, 'Content', ...rest) + '.json';
}

function effect(dump, assetPath) {
  const objects = readJson(assetFile(dump, assetPath));
  const cdo = objects.find((o) => String(o.Name).startsWith('Default__'));
  if (!cdo) throw new Error(`no class default object in ${assetPath}`);
  const p = cdo.Properties ?? {};
  return {
    path: assetPath,
    durationPolicy: strip(p.DurationPolicy ?? 'Instant'),
    stackingType: strip(p.StackingType ?? ''),
    stackLimit: p.StackLimitCount ?? 1,
    modifiers: (p.Modifiers ?? []).map((m) => {
      const mag = m.ModifierMagnitude ?? {};
      const type = strip(mag.MagnitudeCalculationType ?? 'ScalableFloat');
      const op = strip(m.ModifierOp);
      if (!OPS[op]) throw new Error(`${assetPath}: unknown modifier op ${m.ModifierOp}`);
      return {
        attribute: m.Attribute?.AttributeName,
        attributeSet: String(m.Attribute?.AttributeOwner?.ObjectName ?? '').replace(/^Class'|'$/g, ''),
        op: OPS[op],
        magnitudeType: type,
        value: type === 'ScalableFloat' ? mag.ScalableFloatMagnitude?.Value ?? null : null,
        calculationClass: type === 'CustomCalculationClass' ? mag.CustomMagnitude?.CalculationClassMagnitude?.ObjectName ?? null : null,
      };
    }),
  };
}

const pairs = (row) => (row.EventEffectPairs ?? [])
  .map(({ EventTag, TalentGameplayEffect, ComponentGameplayEffect }) => ({
    event: EventTag?.TagName && EventTag.TagName !== 'None' ? EventTag.TagName : null,
    path: (TalentGameplayEffect ?? ComponentGameplayEffect)?.AssetPathName || null,
  }))
  .filter((p) => p.event || p.path);

function tank(dump, name) {
  const dir = `Tyr/Plugins/GameFeatures/Vehicles/TyrVehicle${name}/Content`;
  const key = `Gameplay.Vehicle.${name}`;
  const row = rows(dump, `${dir}/DT_TankData.json`)[key];
  if (!row) throw new Error(`${key} is not in ${dir}/DT_TankData.json`);
  const strings = readJson(path.join(dump, dir, `ST_Vehicle_${name}.json`))[0].StringTable.KeysToEntries;
  const stats = Object.fromEntries(Object.entries(row).filter(([, v]) => Number.isFinite(v)));
  if (!(stats.MaxHealth > 0 && stats.ReloadTime > 0)) throw new Error(`missing stock stats for ${key}`);
  const talents = Object.entries(rows(dump, `${dir}/DT_TalentTreeData.json`)).sort(([a], [b]) => a.localeCompare(b)).map(([k, r]) => {
    if (!r.TalentPointValues?.every(Number.isFinite)) throw new Error(`incomplete talent row ${k}`);
    return { key: k, name: text(r.TalentName), description: text(r.TalentDescription), supplement: text(r.TalentSupplementalDescription),
      icon: r.TalentIcon?.AssetPathName ?? '', type: strip(r.TalentType), pointValues: r.TalentPointValues, effects: pairs(r) };
  });
  return {
    key,
    name: strings.TankName,
    className: strip(row.VehicleClass),
    workInProgress: Boolean(row.bIsWorkInProgress),
    description: strings.TankDescription ?? '',
    ability: { name: strings.AbilityName, description: strings.AbilityDescription, icon: row.AbilityIcon?.AssetPathName ?? '' },
    stats,
    talents,
  };
}

// The tree: per node, the layout most copies agree on (the scan also finds stale and unrelated look-alikes).
function tree(scan, name, talentKeys, version) {
  const prefix = `Gameplay.TalentTree.${name}.`;
  const votes = new Map();
  for (const array of scan) {
    if (array.nodes.length < 10 || !array.nodes.every((n) => n.tag.startsWith(prefix))) continue;
    for (const n of array.nodes) {
      const sig = JSON.stringify({ tier: n.tier, row: n.row, maxPoints: n.maxPoints, keystone: n.keystone, prerequisites: [...n.prerequisites].sort() });
      const m = votes.get(n.tag) ?? new Map();
      m.set(sig, (m.get(sig) ?? 0) + 1);
      votes.set(n.tag, m);
    }
  }
  if (!votes.size) throw new Error(`no ${name} tree in the scan`);
  const nodes = [...votes].map(([tag, m]) => {
    const [[sig, count], second] = [...m].sort((a, b) => b[1] - a[1]);
    if (second && second[1] === count) throw new Error(`${tag}: the scan's copies disagree`);
    return { tag, ...JSON.parse(sig) };
  }).sort((a, b) => a.tier - b.tier || a.row - b.row);
  for (const n of nodes) {
    if (!talentKeys.has(n.tag)) throw new Error(`tree node ${n.tag} has no talent row`);
    for (const p of n.prerequisites) if (!votes.has(p)) throw new Error(`${n.tag} requires ${p}, which is not in the tree`);
  }
  return { version, nodes };
}

function main(args) {
  const usage = 'Usage: node scripts/import-client-items.mjs --cl <changelist> --dump <dir> --tree <scan.json> [--tank Name] [--tree-version N] [--ammo A,B] [--components C,D]';
  const opt = {};
  for (let i = 0; i < args.length; i += 2) opt[args[i].replace(/^--/, '')] = args[i + 1];
  const changelist = Number(opt.cl);
  if (!Number.isSafeInteger(changelist) || changelist <= 0 || !opt.dump || (opt.tank && !opt.tree)) {
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  const list = (s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);
  const out = { changelist, tanks: [], ammo: [], components: [], effects: [] };
  const effectPaths = new Set();

  for (const name of list(opt.tank)) {
    const t = tank(opt.dump, name);
    const version = opt['tree-version'] ? Number(opt['tree-version']) : changelist;
    if (!Number.isSafeInteger(version) || version <= 0) throw new Error(`bad --tree-version ${opt['tree-version']}`);
    t.tree = tree(readJson(opt.tree), name, new Set(t.talents.map((x) => x.key)), version);
    for (const x of t.talents) for (const e of x.effects) if (e.path) effectPaths.add(e.path);
    out.tanks.push(t);
  }
  const ammoRows = rows(opt.dump, 'Tyr/Content/DataTables/DT_AmmunitionUIData.json');
  for (const name of list(opt.ammo)) {
    const key = `Gameplay.Ammunition.Type.${name}`;
    const r = ammoRows[key];
    if (!r) throw new Error(`${key} is not in DT_AmmunitionUIData`);
    const equip = r.AmmunitionUClass?.AssetPathName?.replace(/\/BP_Ammunition_(\w+)\.BP_Ammunition_\w+_C$/, '/GE_EquipAmmunition_$1.GE_EquipAmmunition_$1_C');
    out.ammo.push({ key, name: text(r.Name), description: text(r.Description), icon: r.AmmunitionIcon?.AssetPathName ?? '',
      selectable: Boolean(r.bIsSelectable) && !r.bIsHidden, canLoadSecondary: Boolean(r.bCanBeLoadedInSecondary),
      modifiers: { damage: r.DamageModifier, penetration: r.PenetrationModifier, reload: r.ReloadModifier, dispersion: r.DispersionModifier,
        detection: r.DetectionModifier, velocity: r.VelocityModifier },
      equipEffect: equip ? effect(opt.dump, equip) : null });
  }
  const componentRows = rows(opt.dump, 'Tyr/Content/DataTables/DT_ComponentData.json');
  for (const name of list(opt.components)) {
    const key = `Gameplay.Components.${name}`;
    const r = componentRows[key];
    if (!r) throw new Error(`${key} is not in DT_ComponentData`);
    const c = { key, name: text(r.ComponentName), description: text(r.ComponentDescription), supplement: text(r.ComponentSupplementalDescription),
      icon: r.ComponentIcon?.AssetPathName ?? '', categories: r.Categories ?? [], pointValues: r.ComponentPointValues ?? [], effects: pairs(r) };
    for (const e of c.effects) if (e.path) effectPaths.add(e.path);
    out.components.push(c);
  }
  out.effects = [...effectPaths].sort().map((p) => effect(opt.dump, p));
  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main(process.argv.slice(2));

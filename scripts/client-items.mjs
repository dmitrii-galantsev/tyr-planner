// Adds what a client snapshot (scripts/import-client-items.mjs) has and GameData does not: tanks with their
// talents and tech tree, shells, components and the gameplay effects they use, shaped like GameData's own
// records so the engine, share codes and replays treat them alike. Used by the patch overlays in gamedata.mjs:
// each item is one overlay change that applies while GameData lacks it and is absorbed once GameData has it.

const slug = (s) => String(s ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const tail = (key) => key.split('.').at(-1);
const CLASSES = { LightTank: ['light', 'Light'], MediumTank: ['medium', 'Medium'], HeavyTank: ['heavy', 'Heavy'] };
const NO_TAGS = () => ({ requiredTags: [], ignoredTags: [], tagQuery: null });

// "/Game/.../GE_Components_X.GE_Components_X_C" -> "ge-components-x-ge-components-x", as GameData names effects
export function effectId(path) {
  const [pkg, cls] = path.split('/').at(-1).split('.');
  const part = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${part(pkg)}-${part(cls.replace(/_C$/, ''))}`;
}

function effectRecord(e) {
  return {
    id: effectId(e.path),
    path: e.path,
    durationPolicy: e.durationPolicy,
    durationMagnitude: '',
    period: '',
    chanceToApply: '',
    stackingType: e.stackingType,
    stackLimit: e.stackLimit,
    stackDurationRefreshPolicy: '',
    stackPeriodResetPolicy: '',
    tags: [],
    ownedTags: [],
    removeEffectsWithTags: [],
    tagRequirements: { application: NO_TAGS(), ongoing: NO_TAGS(), removal: NO_TAGS() },
    modifiers: e.modifiers.map((m) => ({
      attribute: m.attribute,
      attributeSet: m.attributeSet,
      op: m.op,
      magnitude: '',
      magnitudeType: m.magnitudeType,
      calculationClass: m.calculationClass ? `/Script/CoreUObject.Class'/Script/Tyr.${m.calculationClass.replace(/^Class'|'$/g, '')}'` : null,
      scalableFloatValue: m.value,
    })),
    executions: [],
    gameplayCues: [],
  };
}

// effect ids, paths and bindings for a talent or component's {event, path} pairs, adding missing effects
function bind(bundle, snapshot, pairs) {
  const bindings = [];
  for (const { event, path } of pairs) {
    if (!path) continue;
    const id = effectId(path);
    if (!bundle.effects.some((e) => e.id === id)) {
      const e = snapshot.effects.find((x) => x.path === path);
      if (!e) throw new Error(`client snapshot ${snapshot.changelist}: no effect ${path}`);
      bundle.effects.push(effectRecord(e));
    }
    bindings.push({ eventTag: event ?? '', effectId: id, effectPath: path });
  }
  return {
    eventTags: [...new Set(pairs.map((p) => p.event).filter(Boolean))],
    effectIds: [...new Set(bindings.map((b) => b.effectId))],
    effectPaths: [...new Set(bindings.map((b) => b.effectPath))],
    effectBindings: bindings,
  };
}

// "Increases X by {LevelValue}" -> "Increases X by value", with the tokens in order, as GameData stores them
function template(textWithTokens) {
  const valueTokens = [];
  const description = textWithTokens.replace(/<\/?[a-z]*>/gi, '').replace(/\{(\w+)\}/g, (_, token) => (valueTokens.push(token), 'value'));
  return { description, descriptionTemplate: textWithTokens.replace(/<\/?[a-z]*>/gi, ''), valueTokens };
}

function addTank(bundle, snapshot, t) {
  const id = tail(t.key).toLowerCase();
  const [classId, classLabel] = CLASSES[t.className] ?? [];
  if (!classId) throw new Error(`${t.key}: unknown class ${t.className}`);
  const talentId = (key) => `${id}-talent${key.match(/Talent(\d+)$/)[1]}`;
  for (const x of t.talents) {
    const tid = talentId(x.key);
    bundle.talents.push({
      id: tid, key: x.key, slug: `${tid}-${slug(x.name)}`, name: x.name, ...template(x.description),
      supplementalDescription: x.supplement, icon: x.icon, type: x.type || 'Event',
      maxPoints: x.pointValues.length, pointValues: x.pointValues, ...bind(bundle, snapshot, x.effects), source: { key: x.key },
    });
  }
  bundle.talentTrees.push({
    id, slug: id, name: tail(t.key), vehicleId: id, version: t.tree.version, talentCount: t.tree.nodes.length,
    nodes: t.tree.nodes.map((n) => ({ talentId: talentId(n.tag), tier: n.tier, row: n.row, maxPoints: n.maxPoints,
      isKeystone: n.keystone, prerequisiteIds: n.prerequisites.map(talentId) })),
    source: { file: `Tyr client CL ${snapshot.changelist}` },
  });
  bundle.vehicles.push({
    id, key: t.key, slug: slug(t.name), name: t.name, classId, classLabel, isWorkInProgress: t.workInProgress, selectable: true,
    weightKg: t.stats.Mass, stats: { ...t.stats }, ability: { ...t.ability },
    loadout: { componentSlotCount: 3, ammoSlotCount: 3, defaultAmmoIds: ['standard', 'standard', 'standard'], previewAmmoSlot: 0, talentTreeId: id },
    nativeComponents: [], source: { tankKey: t.key, vehicleUiKey: t.key },
  });
}

// GameData's shell modifiers: the DataTable's multipliers, plus the speed changes of the shell's equip effect
const SPEEDS = { MaxSpeed: 'maxSpeed', MaxReverseSpeed: 'reverseSpeed', MaxStrafingSpeed: 'strafeSpeed' };
function addAmmo(bundle, a) {
  const modifiers = { ...a.modifiers };
  for (const m of a.equipEffect?.modifiers ?? []) {
    if (SPEEDS[m.attribute] && m.op === 'MultiplyAdditive' && Number.isFinite(m.value)) modifiers[SPEEDS[m.attribute]] = m.value;
  }
  bundle.ammo.push({ id: tail(a.key).toLowerCase(), key: a.key, slug: slug(tail(a.key)), name: tail(a.key), displayName: a.name,
    description: a.description, icon: a.icon, selectable: a.selectable, canLoadSecondary: a.canLoadSecondary, modifiers, source: { key: a.key } });
}

function addComponent(bundle, snapshot, c) {
  const category = c.categories.at(-1) ?? ''; // GameData files a two-category component under its last one
  bundle.components.push({
    id: tail(c.key).toLowerCase(), key: c.key, slug: slug(tail(c.key)), name: c.name, ...template(c.description), icon: c.icon,
    categoryId: tail(category).toLowerCase(), category: tail(category), pointValues: c.pointValues, tagIds: c.categories,
    ...bind(bundle, snapshot, c.effects), nativeVehicles: [], source: { key: c.key },
  });
}

/** One overlay change per item: applied while the bundle lacks it, absorbed once GameData has it. */
export function addClientItems(bundle, snapshot, c) {
  const has = (list, key) => (list.some((x) => x.key === key) ? 'to' : 'from');
  for (const t of snapshot.tanks) c.custom(`tank ${t.name}`, 'added', () => has(bundle.vehicles, t.key), () => addTank(bundle, snapshot, t));
  for (const a of snapshot.ammo) c.custom(`shell ${a.name}`, 'added', () => has(bundle.ammo, a.key), () => addAmmo(bundle, a));
  for (const x of snapshot.components) c.custom(`component ${titleCase(x.name)}`, 'added', () => has(bundle.components, x.key), () => addComponent(bundle, snapshot, x));
}

const titleCase = (s) => String(s ?? '').toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());

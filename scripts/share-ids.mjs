// Keeps the share-code id lists at the top of site/sharing.js (VEHICLES, AMMO, COMPONENTS) in step with
// GameData. Share codes store an item as its position in those lists, so they are append-only: an id the
// game data has and the list lacks goes on the end, and nothing is ever removed or reordered, so links made
// before still decode to the same items.
//
//   node scripts/share-ids.mjs [--remember FILE]   append missing ids to site/sharing.js
//   node scripts/share-ids.mjs --check             list missing ids and exit 1 if there are any
//
// scripts/sync-popi.sh runs it with --remember $STATE/share-ids.json: popi resets its checkout to main on
// every run, so the file keeps the order popi gave new ids, and they keep their positions until the
// repository has them. Copy that order when committing them (popi.tech/hq/status.json lists them).
//
// Each list is limited by the bits a share code gives it; past that, sharing.js needs a new code version.
import fs from 'node:fs';
import path from 'node:path';
import { createPlannerCatalog } from '../site/vendor/tyrhq-engine.js';

const ROOT = path.resolve(import.meta.dirname, '..');
export const SHARING = path.join(ROOT, 'site', 'sharing.js');
// list name -> how many ids a share code can hold (6 bits for the tank, kept below 30 so a build link never
// starts like a replay link (r, m, f); 4 bits per shell slot; 6 bits per component slot, 0 = empty)
export const CAPACITY = { VEHICLES: 30, AMMO: 16, COMPONENTS: 63 };

const LINE = (name) => new RegExp(`^(export )?const ${name} = '([^']*)'\\.split\\(' '\\);$`, 'm');

/** The id lists as they are in sharing.js's source. */
export function readShareLists(source) {
  return Object.fromEntries(Object.keys(CAPACITY).map((name) => {
    const m = source.match(LINE(name));
    if (!m) throw new Error(`site/sharing.js: cannot find "const ${name} = '...'.split(' ');"`);
    return [name, m[2].split(' ').filter(Boolean)];
  }));
}

/** Ids a build made from this bundle can use, per list. */
export function bundleShareIds(bundle) {
  const index = createPlannerCatalog(bundle);
  const ammo = new Set(index.ammo.map((a) => a.id));
  for (const v of index.vehicles) for (const id of v.loadout?.defaultAmmoIds ?? []) ammo.add(id);
  return {
    VEHICLES: index.vehicles.map((v) => v.id),
    AMMO: [...ammo],
    COMPONENTS: index.components.map((c) => c.id),
  };
}

/** {VEHICLES: [ids], ...} for ids the bundle has and the lists lack (sorted, so appends are deterministic). */
export function missingShareIds(source, bundle) {
  const lists = readShareLists(source);
  const wanted = bundleShareIds(bundle);
  const missing = {};
  for (const name of Object.keys(CAPACITY)) {
    const have = new Set(lists[name]);
    const ids = [...new Set(wanted[name])].filter((id) => !have.has(id)).sort();
    if (ids.length) missing[name] = ids;
  }
  return missing;
}

/**
 * sharing.js's source with the missing ids appended; throws if a list would outgrow its share-code field.
 * `remembered` ({VEHICLES: [ids], ...}) is what earlier runs appended on this server, in that order: those
 * go first, so ids keep their positions when the checkout is reset and a later GameData adds more.
 */
export function appendShareIds(source, bundle, remembered = {}) {
  const lists = readShareLists(source);
  const fresh = missingShareIds(source, bundle);
  const missing = {};
  let out = source;
  for (const name of Object.keys(CAPACITY)) {
    const have = new Set(lists[name]);
    const ids = [...new Set([...(remembered[name] ?? []), ...(fresh[name] ?? [])])].filter((id) => !have.has(id));
    if (!ids.length) continue;
    if (ids.some((id) => !/^[\w-]+$/.test(id))) throw new Error(`${name}: unexpected id among ${ids.join(', ')}`);
    const next = [...lists[name], ...ids];
    if (next.length > CAPACITY[name]) {
      throw new Error(`${name} would hold ${next.length} ids, but a share code has room for ${CAPACITY[name]}: ` +
        `${ids.join(', ')} need a new share code version in site/sharing.js`);
    }
    missing[name] = ids;
    out = out.replace(LINE(name), (_, ex) => `${ex ?? ''}const ${name} = '${next.join(' ')}'.split(' ');`);
  }
  return { source: out, missing };
}

export const describeMissing = (missing) => Object.entries(missing).map(([name, ids]) => `${name}: ${ids.join(', ')}`).join('; ');

if (import.meta.url === `file://${process.argv[1]}`) {
  const { loadBundle } = await import('./gamedata.mjs');
  const bundle = loadBundle(ROOT);
  const source = fs.readFileSync(SHARING, 'utf8');
  if (process.argv.includes('--check')) {
    const missing = missingShareIds(source, bundle);
    if (Object.keys(missing).length) {
      console.error(`site/sharing.js lacks ids GameData has (run node scripts/share-ids.mjs): ${describeMissing(missing)}`);
      process.exit(1);
    }
    console.log('share ids ok');
  } else {
    const i = process.argv.indexOf('--remember');
    const memory = i > 0 ? process.argv[i + 1] : null;
    const remembered = memory && fs.existsSync(memory) ? JSON.parse(fs.readFileSync(memory, 'utf8')) : {};
    const { source: next, missing } = appendShareIds(source, bundle, remembered);
    if (next !== source) {
      fs.writeFileSync(SHARING, next);
      console.log(`site/sharing.js: appended ${describeMissing(missing)}`);
    } else console.log('share ids ok: nothing to append');
    if (memory) {
      const all = Object.fromEntries(Object.keys(CAPACITY).map((name) => [name, [...new Set([...(remembered[name] ?? []), ...(missing[name] ?? [])])]]));
      fs.writeFileSync(memory, JSON.stringify(all) + '\n');
    }
  }
}

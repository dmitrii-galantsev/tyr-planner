// Builds the static site into dist/:
//   1. copies site/,
//   2. writes dist/data.js: the GameData bundle, the talent icon list, what changed (META.changes: the patch
//      overlays and, if popi's sync wrote data/changes.json, the last GameData update) and, if
//      data/builds.json exists, the community builds,
//   3. adds ?v=<hash of the build> to every local script and stylesheet URL, so browsers and caches
//      pick up a new deploy without manual version bumps.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadBundle } from './gamedata.mjs';
import { overlayDiff, isEmptyDiff } from './datadiff.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SITE = path.join(ROOT, 'site');
const DIST = path.join(ROOT, 'dist');

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);

const bundle = loadBundle(ROOT);
// Community builds are not part of the repository: data/ is local.
const builds = readJson(path.join(ROOT, 'data', 'builds.json'), []);
const buildsMeta = readJson(path.join(ROOT, 'data', 'meta.json'), {});
const talentIcons = fs.readdirSync(path.join(SITE, 'images', 'talents')).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)).sort();

// What changed, for the footer: the overlays on top of this GameData (no timestamp, so an unchanged build
// keeps its ?v= hash) and the last GameData update popi saw (scripts/sync-popi.sh), while it is this one.
const changes = {};
const overlays = overlayDiff(ROOT, { at: null, live: bundle });
delete overlays.overlays; // META.gameData.patchStatus has them
if (!isEmptyDiff(overlays)) changes.patches = overlays;
const upstream = readJson(path.join(ROOT, 'data', 'changes.json'), null);
if (upstream && upstream.toCL === bundle.metadata?.sourceChangelist && upstream.fromCL !== upstream.toCL && !isEmptyDiff(upstream)) {
  delete upstream.overlays; // the patches entry has the current ones
  changes.gameData = upstream;
}

const meta = {
  gameData: {
    changelist: bundle.metadata?.sourceChangelist ?? null,
    generatedAt: bundle.metadata?.generatedAt ?? null,
    clientStockChangelist: bundle.metadata?.clientStockChangelist ?? null,
    clientItemsChangelist: bundle.metadata?.clientItemsChangelist ?? null,
    patches: bundle.metadata?.patches ?? [],
    patchSource: bundle.metadata?.patchSource ?? null,
    patchStatus: (bundle.metadata?.patchStatus ?? []).map((p) => ({ name: p.name, state: p.state, late: p.late })),
  },
  builds: builds.length ? { count: builds.length, fetchedAt: buildsMeta.scrapedAt ?? null } : null,
  changes: Object.keys(changes).length ? changes : null,
};

fs.rmSync(DIST, { recursive: true, force: true });
fs.cpSync(SITE, DIST, { recursive: true });
fs.writeFileSync(path.join(DIST, 'data.js'), [
  `export const META = ${JSON.stringify(meta)};`,
  `export const BUNDLE = ${JSON.stringify(bundle)};`,
  `export const BUILDS = ${JSON.stringify(builds)};`,
  `export const TALENT_ICONS = ${JSON.stringify(talentIcons)};`,
].join('\n') + '\n');

// Cache busting: one hash over every script, stylesheet and page in the build.
const text = fs.readdirSync(DIST, { recursive: true }).filter((f) => /\.(js|css|html)$/.test(f)).sort();
const hash = crypto.createHash('sha256');
for (const f of text) hash.update(f).update(fs.readFileSync(path.join(DIST, f)));
const version = hash.digest('hex').slice(0, 10);
const stamp = (url) => `${url}?v=${version}`;
for (const f of text) {
  const file = path.join(DIST, f);
  const src = fs.readFileSync(file, 'utf8');
  const out = f.endsWith('.html')
    ? src.replace(/((?:href|src)=")(\.\/[^"?#]+\.(?:js|css))"/g, (_, attr, url) => `${attr}${stamp(url)}"`)
    : src.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.\.?\/[^'"?#]+\.js)\2/g, (_, lead, q, url) => `${lead}${q}${stamp(url)}${q}`);
  if (out !== src) fs.writeFileSync(file, out);
}

// A copy of the page per view (tanks/, replays/, …), so each has a real address that a static server serves
// and a link preview of its own. <base href="../"> keeps every relative URL pointing at the site root.
const PAGES = {
  tanks: ['Tanks', 'Every tank, side by side.'],
  loadouts: ['Builds', 'Public builds for every tank.'],
  builds: ['Community builds', 'Community builds for every tank.'],
  components: ['Components and shells', 'Every component and shell, by rank.'],
  talents: ['Talents', 'Every talent, by tank and tier.'],
  replays: ['Replay stats', 'Win rates · maps · team comps · scoreboards', 'og-replays.png'],
};
const page = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
const setMeta = (name, value) => (html) => html.replace(new RegExp(`(<meta (?:property|name)="${name}" content=")[^"]*"`), `$1${value.replace(/"/g, '&quot;')}"`);
for (const [view, [title, description, image]] of Object.entries(PAGES)) {
  let html = page.replace('<head>\n', '<head>\n<base href="../">\n').replace(/<title>[^<]*<\/title>/, `<title>${title} · Popi Tyr</title>`);
  for (const edit of [setMeta('og:title', `${title} · Popi Tyr`), setMeta('og:description', description), setMeta('description', description), setMeta('og:url', `https://popi.tech/hq/${view}/`)]) html = edit(html);
  if (image) html = setMeta('og:image', `https://popi.tech/hq/${image}?v=2`)(html);
  fs.mkdirSync(path.join(DIST, view), { recursive: true });
  fs.writeFileSync(path.join(DIST, view, 'index.html'), html);
}

const size = (fs.statSync(path.join(DIST, 'data.js')).size / 1024 / 1024).toFixed(2);
console.log(`dist/ built (v=${version}): GameData CL ${meta.gameData.changelist}, data.js ${size} MiB, ` +
  `${bundle.vehicles.length} tanks, ${bundle.components.length} components, ${bundle.talents.length} talents, ` +
  `${builds.length} community builds`);

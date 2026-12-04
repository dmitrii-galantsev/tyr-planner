// Writes $SITE_DIR/status.json for scripts/sync-popi.sh, on every run (its EXIT trap calls this), so a
// monitor or a person can see at popi.tech/hq/status.json whether the last sync worked and what is live:
//
//   {ok, at, action, key, deployed, gamedataCL, upstreamCL, patches: [{name, state, late}], pendingShareIds, error}
//
// key: the code, GameData and data/ this run looked at; deployed: the key that is live; gamedataCL and
// patches: read from the live data.js; upstreamCL: the newest GameData export, when the run got that far;
// pendingShareIds: share-code ids popi appended to site/sharing.js that main does not have yet, in the order
// to commit them (scripts/share-ids.mjs); error: the failed stage and the end of the run's log, when ok is false.
// Input comes from the environment (see sync-popi.sh); nothing here may fail the sync.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readShareLists } from './share-ids.mjs';

/** META from a data.js written by scripts/build.mjs (its first line), or null. */
export function readMeta(dataJs) {
  const line = String(dataJs ?? '').split('\n', 1)[0];
  const m = line.match(/^export const META = (\{.*\});$/);
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Ids in `remembered` ({VEHICLES: [...], ...}) that the committed sharing.js source lacks, or null. */
export function pendingShareIds(remembered, committedSource) {
  if (!remembered || !committedSource) return null;
  const lists = readShareLists(committedSource);
  const out = {};
  for (const [name, ids] of Object.entries(remembered)) {
    const left = ids.filter((id) => !lists[name]?.includes(id));
    if (left.length) out[name] = left;
  }
  return Object.keys(out).length ? out : null;
}

function committedSharing() {
  try { return execFileSync('git', ['show', 'HEAD:site/sharing.js'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}

export function syncStatus(env, now = new Date()) {
  const ok = env.SYNC_OK === '1';
  const siteDir = env.SITE_DIR;
  const meta = readMeta(siteDir ? readText(path.join(siteDir, 'data.js')) : null);
  const gd = meta?.gameData ?? {};
  const patches = gd.patchStatus ?? (gd.patches ?? []).map((name) => ({ name, state: null, late: null }));
  let error = null;
  if (!ok) {
    const log = env.SYNC_LOG ? readText(env.SYNC_LOG) : null;
    const tail = log ? log.trimEnd().split('\n').slice(-40).join('\n') : '';
    error = [env.SYNC_FAILED ? `failed: ${env.SYNC_FAILED}` : `exit status ${env.SYNC_STATUS ?? '?'}`, tail].filter(Boolean).join('\n').slice(-4000);
  }
  return {
    ok,
    at: now.toISOString(),
    action: env.SYNC_ACTION || (ok ? null : 'failed'),
    key: env.SYNC_KEY || null,
    deployed: (env.STATE && readText(path.join(env.STATE, 'deployed'))?.trim()) || null,
    gamedataCL: num(gd.changelist),
    upstreamCL: num(env.UPSTREAM_CL),
    patches: patches.map((p) => ({ name: p.name, state: p.state ?? null, late: p.late ?? null })),
    pendingShareIds: (() => {
      try {
        const remembered = env.STATE ? JSON.parse(readText(path.join(env.STATE, 'share-ids.json')) ?? 'null') : null;
        return pendingShareIds(remembered, remembered && (env.SHARING_SOURCE ?? committedSharing()));
      } catch { return null; }
    })(),
    error,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const status = syncStatus(process.env);
    const file = path.join(process.env.SITE_DIR, 'status.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(status, null, 1) + '\n', { mode: 0o644 });
    fs.chmodSync(`${file}.tmp`, 0o644);
    fs.renameSync(`${file}.tmp`, file);
  } catch (e) {
    console.error(`status.json not written: ${e.message}`);
  }
}

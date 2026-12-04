// The Replays view: reads the game's replays in the browser, keeps a small summary of each match (IndexedDB)
// and shows how the matches went: win rates by map, tank, class and party, who you play with and against,
// when you play, and how often things happen. Replays never leave the browser; history can be exported as a
// compressed file. Loaded on first use (app.js). This module keeps the store, the scanning, the source panel
// and the filters; the page under them is site/replay-view.js.
import { el } from './dom.js';
import { analyze, filterMatches, me, resultOf, partyOf, sessions, applyRange } from './replay-stats.js';
import { fixClock, SUMMARY_VERSION } from './replay-summary.js';
import { pct, rangeTimeline } from './charts.js';
import { renderPage, renderSharedStats, renderSharedMatch, renderSharedMaps, button, when } from './replay-view.js';
import { statsSnapshot, matchSnapshot, matchFromSnapshot, mapsSnapshot, MATCH_SHARE_DEFAULTS } from './share-stats.js';
import { encodeShareData, decodeShareData } from './share-code.js';
import { PUBLIC_URL } from './sharing.js';

const DEMOS = '%LOCALAPPDATA%\\Tyr\\Saved\\Demos';
const HOME_FOLDER = 'Tyr Replays';
// Chrome and Edge refuse to open any folder inside AppData ("it contains system files"), links included, since
// they resolve them first. So the replays move to a normal folder and Tyr gets a link (a junction) in their place:
// the game keeps writing to the same path. Safe to run twice; stops before linking if the move fails (Tyr open).
const LINK_COMMAND = String.raw`$d="$env:LOCALAPPDATA\Tyr\Saved\Demos"; $n="$HOME\Tyr Replays"; if ((Get-Item $d -EA 0).LinkType) { "Already linked: choose $((Get-Item $d).Target)" } elseif (Test-Path $n) { "$n already exists: move or rename it first" } else { if (Test-Path $d) { Move-Item $d $n -EA Stop } else { $null = mkdir $n, (Split-Path $d) -Force }; $null = New-Item -ItemType Junction $d -Target $n; "Done: now choose $n" }`;
const canPickFolder = typeof window.showDirectoryPicker === 'function';
const RESCAN_MS = 60000;
const FRESH_MS = 20000; // a replay changed this recently is still being written: next scan

// ---------- storage: matches by key, files already read, the folder handle ----------
let dbPromise = null;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('tyr-replays', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('matches', { keyPath: 'key' });
      d.createObjectStore('files', { keyPath: 'id' });
      d.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
async function store(name, mode, run) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(name, mode);
    const out = run(t.objectStore(name));
    t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error);
  });
}
const getAll = (name) => store(name, 'readonly', (s) => s.getAll());
const fileId = (f) => `${f.name}|${f.size}|${f.lastModified ?? f.modified}`;

// A match can arrive twice (a re-scan, an imported history): keep the record that saw more of it.
async function saveMatches(list) {
  if (!list.length) return;
  const existing = new Map((await getAll('matches')).map((m) => [m.key, m]));
  await store('matches', 'readwrite', (s) => {
    for (const m of list) {
      const old = existing.get(m.key);
      // a newer reader's summary (v2: the scoreboard) or a longer recording of the match replaces the old one
      if (!old || (m.v ?? 1) > (old.v ?? 1) || (m.seconds ?? 0) > (old.seconds ?? 0)) s.put(m);
    }
  });
}

// ---------- reading replays: a few workers, each a File at a time ----------
function readAll(files, onDone) {
  const url = new URL('./replay-worker.js', import.meta.url);
  url.search = new URL(import.meta.url).search; // the build's cache-busting stamp
  const size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1, files.length));
  const queue = [...files];
  return new Promise((resolve) => {
    let busy = 0;
    const workers = Array.from({ length: size }, () => new Worker(url, { type: 'module' }));
    const next = (w) => {
      const file = queue.shift();
      if (!file) { w.terminate(); if (--busy === 0) resolve(); return; }
      w.onmessage = ({ data }) => { onDone(file, data); next(w); };
      w.onerror = (e) => { e.preventDefault(); onDone(file, { error: e.message || 'worker failed' }); next(w); };
      w.postMessage({ id: file.name, file });
    };
    busy = workers.length;
    workers.forEach(next);
  });
}

// ---------- which matches: filters, then a range of them (both kept in the address) ----------
const FILTERS = { map: 'Map', tank: 'Tank', cls: 'Class', party: 'Party' };
const PRESETS = [
  ['All', { kind: 'all' }],
  ['Last session', { kind: 'sessions', n: 1 }],
  ['Last 3 sessions', { kind: 'sessions', n: 3 }],
  ['Today', { kind: 'today' }],
  ['7 days', { kind: 'since', ms: 7 * 864e5 }],
  ['30 days', { kind: 'since', ms: 30 * 864e5 }],
  ['Last 20', { kind: 'last', n: 20 }],
  ['Last 50', { kind: 'last', n: 50 }],
  ['Last 100', { kind: 'last', n: 100 }],
];
const sameRange = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const time = (m) => new Date(m.startedAt).getTime();

// A range in the address: last:20, sessions:3, since:7 (days), today, time:<from>:<to> (ms, base 36).
function rangeParam(r) {
  if (r.kind === 'last' || r.kind === 'sessions') return `${r.kind}:${r.n}`;
  if (r.kind === 'since') return `since:${Math.round(r.ms / 864e5)}`;
  if (r.kind === 'today') return 'today';
  if (r.kind === 'time') return `time:${r.from.toString(36)}:${r.to.toString(36)}`;
  return null;
}
function parseRange(text) {
  const [kind, a, b] = text.split(':');
  if (kind === 'last' || kind === 'sessions') return { kind, n: Math.max(1, Number(a) || 1) };
  if (kind === 'since') return { kind, ms: Number(a) * 864e5 };
  if (kind === 'today') return { kind };
  if (kind === 'time' && a && b) return { kind, from: parseInt(a, 36), to: parseInt(b, 36) };
  return null;
}

export function mountReplays(root, { idx, openShare }) {
  const vehicles = idx.vehicleById;
  const state = {
    matches: [], filters: { map: '', tank: '', cls: '', party: '' }, range: { kind: 'all' }, likely: true,
    handle: null, scanning: false, // the watched folder, and whether a scan is running
    open: null, sorts: {}, compSide: 'mine', compPick: null, // the open match, table sorts, the team comps card
  };
  const status = el('p', 'rp-status');
  status.setAttribute('role', 'status');
  const progress = el('progress', 'rp-progress');
  progress.hidden = true;
  const source = el('section', 'rp-source card');
  const filters = el('div', 'rp-filters');
  const active = el('div', 'rp-active'); // what is shown: counts, filter chips, Reset (sticks to the top)
  const body = el('div', 'rp-body');
  root.replaceChildren(source, filters, active, body);
  let timer = null;
  const say = (text) => { status.textContent = text; };

  // ---------- scanning ----------
  async function ingest(files, { quiet = false } = {}) {
    if (state.scanning) return;
    // files read by an older reader are read again (their summaries gain what the new one finds)
    const done = new Set((await getAll('files')).filter((f) => (f.v ?? 1) >= SUMMARY_VERSION).map((f) => f.id));
    const now = Date.now();
    const todo = files.filter((f) => /\.replay$/i.test(f.name) && !done.has(fileId(f)) && now - f.lastModified > FRESH_MS);
    if (!todo.length) { if (!quiet) say(files.length ? `No new matches in ${files.length} replay${files.length > 1 ? 's' : ''}.` : 'No replays there.'); return; }
    state.scanning = true;
    progress.hidden = false;
    progress.max = todo.length;
    progress.value = 0;
    const found = [], read = [];
    let failed = 0;
    say(`Reading ${todo.length} replay${todo.length > 1 ? 's' : ''} in this browser…`);
    await readAll(todo, (file, { summary, error }) => {
      progress.value++;
      if (summary) found.push(summary); else failed++;
      read.push({ id: fileId(file), v: SUMMARY_VERSION, key: summary?.key ?? null, error: error ?? null });
      if (progress.value % 10 === 0) say(`Read ${progress.value} of ${todo.length}…`);
    });
    await saveMatches(found);
    await store('files', 'readwrite', (s) => { for (const f of read) s.put(f); });
    state.scanning = false;
    progress.hidden = true;
    await load();
    say(`Added ${found.length} match${found.length === 1 ? '' : 'es'}${failed ? `; ${failed} file${failed > 1 ? 's' : ''} could not be read` : ''}.`);
  }

  async function scanFolder(ask) {
    if (!state.handle) return;
    let permission = await state.handle.queryPermission({ mode: 'read' });
    if (permission !== 'granted' && ask) permission = await state.handle.requestPermission({ mode: 'read' });
    if (permission !== 'granted') { renderSource(); return; }
    const files = [];
    for await (const entry of state.handle.values()) if (entry.kind === 'file' && /\.replay$/i.test(entry.name)) files.push(await entry.getFile());
    await ingest(files, { quiet: !ask });
    clearTimeout(timer);
    timer = setTimeout(() => { if (root.isConnected && !root.closest('[hidden]')) scanFolder(false); else timer = null; }, RESCAN_MS);
  }

  async function pickFolder() {
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'tyr-demos', mode: 'read' });
    } catch { return; } // cancelled (or Chrome refused an AppData folder and the person gave up)
    let replays = false;
    for await (const entry of handle.values()) if (entry.kind === 'file' && /\.replay$/i.test(entry.name)) { replays = true; break; }
    if (!replays) { say(`No replays in “${handle.name}”. Choose the ${HOME_FOLDER} folder in your user folder (the command above makes it).`); return; }
    state.handle = handle;
    await store('meta', 'readwrite', (s) => s.put(handle, 'folder'));
    renderSource();
    await scanFolder(true);
  }

  // ---------- history file: export and import, gzip-compressed JSON ----------
  async function exportHistory() {
    const json = JSON.stringify({ app: 'tyr-planner replays', v: 1, matches: state.matches });
    const blob = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
    const a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = `tyr-matches-${new Date().toISOString().slice(0, 10)}.json.gz`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    say(`Exported ${state.matches.length} matches (${Math.max(1, Math.round(blob.size / 1024))} kB).`);
  }
  async function importHistory(file) {
    try {
      const stream = /\.gz$/i.test(file.name) ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream();
      const data = JSON.parse(await new Response(stream).text());
      const list = (data.matches ?? []).filter((m) => m?.key && Array.isArray(m.players)).map(fixClock);
      await saveMatches(list);
      await load();
      say(`Imported ${list.length} matches.`);
    } catch (failure) {
      say(`That file could not be imported (${failure.message}).`);
    }
  }

  // ---------- source panel: where matches come from ----------
  function filePicker(label, accept, multiple, onFiles) {
    const input = el('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.hidden = true;
    input.addEventListener('change', () => { if (input.files?.length) onFiles([...input.files]); input.value = ''; });
    return [button(label, multiple ? 'plus' : 'import', () => input.click()), input];
  }
  function copier(label, text, done) {
    return button(label, 'link', async () => {
      try { await navigator.clipboard.writeText(text); say(done); }
      catch { window.prompt('Copy this:', text); }
    });
  }
  const copyPath = () => copier('Copy folder path', DEMOS, `Copied ${DEMOS}. Paste it into the file window's address bar.`);

  // Watching the folder needs it out of AppData first (Chrome and Edge only; see LINK_COMMAND).
  function watchSetup(open) {
    const box = el('details', 'rp-setup');
    box.open = open;
    box.append(el('summary', null, 'Watch the folder for new matches'));
    box.append(el('p', null, 'Chrome blocks AppData folders. Close Tyr, run this once in PowerShell, then pick Tyr Replays:'));
    const code = el('pre', 'rp-command');
    code.append(el('code', null, LINK_COMMAND));
    const actions = el('div', 'rp-actions');
    actions.append(
      copier('Copy command', LINK_COMMAND, 'Copied. Paste it into PowerShell and press Enter (right-click pastes).'),
      button(`Choose the ${HOME_FOLDER} folder`, 'import', pickFolder),
    );
    box.append(code, actions);
    return box;
  }

  // No matches yet: what this is and how to start. Otherwise one line: how many, and the actions.
  function renderSource() {
    const [add, addInput] = filePicker(state.matches.length ? 'Add replay files' : 'Choose replay files', '.replay', true, (files) => ingest(files));
    const [imp, impInput] = filePicker('Import history', '.gz,.json', false, ([f]) => importHistory(f));
    const actions = el('div', 'rp-actions');
    if (!state.matches.length) {
      source.classList.remove('is-compact');
      const intro = el('div', 'rp-intro');
      intro.append(el('h2', null, 'Your matches, from your replays'));
      intro.append(el('p', null, 'Your last 100 matches, read in this browser. Nothing is uploaded.'));
      intro.append(el('code', 'rp-path', DEMOS));
      add.classList.add('rp-primary');
      actions.append(add, addInput, copyPath(), imp, impInput);
      intro.append(actions, el('p', 'rp-hint', 'Paste the path into the file window, Ctrl + A, Open. Or drop files here.'));
      if (canPickFolder) intro.append(watchSetup(true));
      intro.append(status, progress);
      source.replaceChildren(intro);
      return;
    }
    const first = state.matches.reduce((a, m) => (m.startedAt < a ? m.startedAt : a), state.matches[0].startedAt);
    const summary = el('p', 'rp-summary');
    summary.append(el('b', null, `${state.matches.length} matches`), document.createTextNode(` since ${new Date(first).toLocaleDateString([], { dateStyle: 'medium' })}, read in this browser`));
    if (state.handle) {
      summary.append(el('span', 'rp-live', timer ? ` · watching “${state.handle.name}”` : ''));
      actions.append(button('Rescan folder', 'reset', () => scanFolder(true)));
    }
    actions.append(add, addInput);
    // the rest, folded: history files and the folder setup
    const more = el('details', 'rp-more');
    more.append(el('summary', null, 'More'));
    const moreActions = el('div', 'rp-actions');
    moreActions.append(button('Export history', 'export', exportHistory), imp, impInput);
    more.append(moreActions);
    if (!state.handle && canPickFolder) more.append(watchSetup(false));
    actions.append(more);
    const line = el('div', 'rp-source-line');
    line.append(summary, actions);
    source.replaceChildren(line, status, progress);
    source.classList.add('is-compact');
  }

  // ---------- which matches ----------
  const filterText = (k, v) => (k === 'tank' ? vehicles.get(v)?.name ?? v : k === 'cls' ? { light: 'Light', medium: 'Medium', heavy: 'Heavy' }[v] : k === 'party' ? (v === 'solo' ? 'Solo' : 'In a party') : v);
  const rangeText = (r, list) => {
    const preset = PRESETS.find(([, p]) => sameRange(p, r));
    if (preset && r.kind !== 'all') return preset[0];
    if (r.kind === 'time' && list.length) return `${when(time(list[0]))} – ${when(time(list.at(-1)))}`;
    return 'All matches';
  };
  // base: the matches the filters keep, oldest first; list: those in the range too
  function current() {
    const base = filterMatches(state.matches, state.filters, vehicles).sort((a, b) => time(a) - time(b));
    const list = applyRange(base, state.range, { all: state.matches });
    return { base, list };
  }
  function clearAll() {
    for (const k of Object.keys(FILTERS)) state.filters[k] = '';
    state.range = { kind: 'all' };
    render();
  }
  // a click on a tile, a map or a tank: filter by it (again: stop), then back up to see the result
  const drill = (k, v) => () => {
    state.filters[k] = state.filters[k] === v ? '' : v;
    render();
    window.scrollTo({ top: root.offsetTop - 8, behavior: 'smooth' });
  };

  // The address: replays/?r=…&map=… (filters and range), or a shared link (b/r-<code>, b/m-<code>, ?share=)
  const here = new URL('replays/', new URL('./', import.meta.url)).href;
  async function readHash() {
    const p = new URLSearchParams(location.search);
    const code = location.pathname.match(/\/b\/([rmf][-CD][\w-]+)\/?$/)?.[1] ?? p.get('share');
    // someone's shared stats or match
    state.shared = code ? await decodeShareData(code) : null;
    state.sharedCode = state.shared ? code : null;
    if (!location.href.startsWith(here)) return;
    for (const k of Object.keys(FILTERS)) state.filters[k] = p.get(k) ?? '';
    if (p.get('likely') === '0') state.likely = false;
    state.range = parseRange(p.get('r') ?? '') ?? state.range;
  }
  function writeHash() {
    if (root.closest('[hidden]')) return; // another view is showing: leave its address alone
    if (state.sharedCode) return; // a shared link keeps its own address
    const p = new URLSearchParams();
    const r = rangeParam(state.range);
    if (r) p.set('r', r);
    for (const k of Object.keys(FILTERS)) if (state.filters[k]) p.set(k, state.filters[k]);
    if (!state.likely) p.set('likely', '0');
    const url = `${here}${[...p].length ? `?${String(p).replace(/%3A/g, ':')}` : ''}`; // readable: r=last:20
    if (location.href !== url) history.replaceState(history.state, '', url);
  }

  // The range (presets and the session timeline), then a select per filter and the "likely" switch.
  function renderFilters() {
    if (!state.matches.length) { filters.replaceChildren(); return; }
    const f = state.filters;
    const set = (k) => (v) => { f[k] = v; render(); };
    // options that still have matches under the other filters (and the range), with counts
    const select = (k, label, all, keyOf, text) => {
      const pool = applyRange(filterMatches(state.matches, { ...f, [k]: '' }, vehicles), state.range, { all: state.matches });
      const counts = new Map();
      for (const m of pool) { const v = keyOf(m); if (v) counts.set(v, (counts.get(v) ?? 0) + 1); }
      if (f[k] && !counts.has(f[k])) counts.set(f[k], 0);
      const options = [['', all], ...[...counts].sort((a, b) => b[1] - a[1]).map(([v, n]) => [v, `${text(v)} (${n})`])];
      const wrap = el('label', 'rp-filter');
      const s = el('select');
      for (const [v, t] of options) s.append(new Option(t, v, false, v === f[k]));
      s.addEventListener('change', () => set(k)(s.value));
      wrap.append(el('span', null, label), s);
      return wrap;
    };
    const likely = el('label', 'rp-check');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = state.likely;
    box.addEventListener('change', () => { state.likely = box.checked; render(); });
    likely.append(box, document.createTextNode('Count early leaves by health'));
    likely.title = 'A replay stops when you leave. For matches you left before a team was wiped, the team ahead on health then is counted as the winner (right 80% of the time at half time, 90% at three quarters).';
    filters.replaceChildren(
      rangeControl(),
      select('map', 'Map', 'All maps', (m) => m.map, (v) => v),
      select('tank', 'Your tank', 'All tanks', (m) => me(m)?.tank, (v) => filterText('tank', v)),
      select('cls', 'Class', 'All classes', (m) => vehicles.get(me(m)?.tank)?.classId, (v) => filterText('cls', v)),
      select('party', 'Party', 'Solo and party', (m) => (partyOf(m).length ? 'party' : 'solo'), (v) => filterText('party', v)),
      likely,
    );
  }

  // Presets, and a timeline of play sessions to drag across. Dragging redraws only the page under it.
  function rangeControl() {
    const { base, list } = current();
    const box = el('div', 'rp-range');
    const presets = el('div', 'rp-presets');
    presets.setAttribute('role', 'group');
    presets.setAttribute('aria-label', 'Which matches');
    for (const [label, r] of PRESETS) {
      const b = button(label, null, () => { state.range = r; state.open = null; render(); }, 'rp-preset');
      b.setAttribute('aria-pressed', String(sameRange(r, state.range)));
      presets.append(b);
    }
    box.append(presets);
    if (base.length < 2) return box;
    const sessionOf = new Map();
    for (const s of sessions(state.matches)) for (const k of s.keys) sessionOf.set(k, s);
    const groups = [];
    base.forEach((m, i) => {
      const s = sessionOf.get(m.key);
      if (groups.at(-1)?.session === s) groups.at(-1).to = i;
      else groups.push({ session: s, from: i, to: i, label: when(time(m)) });
    });
    const inList = new Set(list.map((m) => m.key));
    const picked = base.map((m, i) => (inList.has(m.key) ? i : -1)).filter((i) => i >= 0);
    const sel = state.range.kind === 'all' || !picked.length ? null : [picked[0], picked.at(-1)];
    const timeline = rangeTimeline(base.map((m) => ({ result: m.outcome ?? null })), groups, sel, (pick, final) => {
      state.range = pick ? { kind: 'time', from: time(base[pick[0]]), to: time(base[pick[1]]) } : { kind: 'all' };
      state.open = null;
      renderBody();
      for (const b of presets.children) b.setAttribute('aria-pressed', String(b.textContent === 'All' && !pick));
      if (final) writeHash();
    });
    timeline.title = 'Drag to pick a range · double-click a session (gaps under 30 min) · Esc for all';
    box.append(timeline);
    return box;
  }

  // The bar over the page: how many matches and how they went, a chip per filter, Reset.
  function renderActive(list) {
    const chips = [];
    const chip = (label, clear) => {
      const b = button(null, null, clear, 'rp-chip');
      b.append(el('span', null, label), el('i', null, '×'));
      b.setAttribute('aria-label', `Remove filter: ${label}`);
      chips.push(b);
    };
    if (state.range.kind !== 'all') chip(rangeText(state.range, list), () => { state.range = { kind: 'all' }; render(); });
    for (const [k, label] of Object.entries(FILTERS)) if (state.filters[k]) chip(`${label}: ${filterText(k, state.filters[k])}`, () => { state.filters[k] = ''; render(); });
    const wins = list.filter((m) => resultOf(m, state.likely) === 'win').length;
    const decided = list.filter((m) => resultOf(m, state.likely)).length;
    const text = el('p', 'rp-active-text');
    text.append(el('b', null, `${list.length} of ${state.matches.length} matches`), document.createTextNode(decided ? ` · ${pct(wins / decided)} won` : ''));
    const share = button('Share these stats', 'link', (e) => shareStats(list, e.currentTarget), 'rp-share');
    active.replaceChildren(text, ...chips, ...(chips.length ? [button('Reset', null, clearAll, 'rp-reset')] : []), share);
    active.classList.toggle('is-filtered', chips.length > 0);
  }

  // ---------- the page ----------
  function render() {
    if (state.shared) { renderShared(); writeHash(); return; }
    source.hidden = false;
    filters.hidden = false;
    renderSource();
    renderFilters();
    renderBody();
    writeHash();
  }

  // ---------- sharing: a link that carries a snapshot (site/share-stats.js), with a card on Discord ----------
  async function shareLink(kind, data, target, what) {
    const url = `${PUBLIC_URL}b/${await encodeShareData(kind, data)}`;
    try { await navigator.clipboard.writeText(url); say(`Link to ${what} copied. Paste it anywhere: on Discord it shows a card.`); }
    catch { window.prompt(`Link to ${what}:`, url); }
    if (target) { const label = target.lastChild; const was = label.textContent; label.textContent = 'Link copied'; setTimeout(() => { label.textContent = was; }, 2000); }
  }
  function shareStats(list, target) {
    const a = analyze(list, { likely: state.likely, vehicles });
    const range = [rangeText(state.range, list), ...Object.entries(FILTERS).filter(([k]) => state.filters[k]).map(([k]) => filterText(k, state.filters[k]))].join(' · ');
    return shareLink('r', statsSnapshot(list, a, range), target, 'these stats');
  }
  // what a match link includes beyond your party's names and the scoreboard, remembered in this browser
  const SHARE_OPTS_KEY = 'popi-tyr-match-share';
  const shareOpts = (() => { try { return { ...MATCH_SHARE_DEFAULTS, ...JSON.parse(localStorage.getItem(SHARE_OPTS_KEY) ?? '{}') }; } catch { return { ...MATCH_SHARE_DEFAULTS }; } })();
  const onShareOpt = (key, on) => { shareOpts[key] = on; try { localStorage.setItem(SHARE_OPTS_KEY, JSON.stringify(shareOpts)); } catch { /* private mode */ } };
  const shareMatch = (m, target) => shareLink('m', matchSnapshot(m, shareOpts), target, 'this match');
  function shareMaps(target) {
    const { list } = current();
    const range = [rangeText(state.range, list), ...Object.entries(FILTERS).filter(([k]) => state.filters[k]).map(([k]) => filterText(k, state.filters[k]))].join(' · ');
    return shareLink('f', mapsSnapshot(list, analyze(list, { likely: state.likely, vehicles }), range), target, 'your maps');
  }

  // someone's shared stats or match, read-only, with a way back to your own
  function renderShared() {
    source.hidden = true;
    filters.hidden = true;
    const { kind, data } = state.shared;
    const text = el('p', 'rp-active-text');
    text.append(el('b', null, kind === 'r' ? `${data.who || 'Someone'}'s stats` : kind === 'f' ? `${data.who || 'Someone'}'s maps` : 'A shared match'), document.createTextNode(' · shared with you'));
    const back = button(state.matches.length ? 'Show my matches' : 'Read my own replays', null, () => { state.shared = null; state.sharedCode = null; history.replaceState(history.state, '', here); render(); }, 'rp-reset');
    active.replaceChildren(text, back);
    active.classList.add('is-filtered');
    const view = { state, vehicles, idx };
    body.replaceChildren(...(kind === 'r' ? renderSharedStats(view, data) : kind === 'f' ? renderSharedMaps(view, data) : renderSharedMatch(view, matchFromSnapshot(data))));
  }
  function renderBody() {
    if (!state.matches.length) { body.replaceChildren(); return; }
    const { list } = current();
    renderActive(list);
    if (!list.length) {
      const empty = el('div', 'rp-empty');
      empty.append(el('p', null, 'No matches fit these filters together.'), button('Show all matches', null, clearAll, 'rp-primary'));
      body.replaceChildren(empty);
      return;
    }
    body.replaceChildren(...renderPage({ state, vehicles, idx, openShare, render, drill, onShareMatch: shareMatch, shareOpts, onShareOpt, onShareMaps: shareMaps }, list));
  }

  // ---------- start ----------
  async function load() {
    const stored = (await getAll('matches')).filter((m) => m?.v >= 1);
    const stale = stored.filter((m) => m.clock !== 'local');
    if (stale.length) await store('matches', 'readwrite', (s) => { for (const m of stale) s.put(fixClock(m)); });
    state.matches = stored.map(fixClock);
    render();
  }
  root.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  root.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /\.replay$/i.test(f.name));
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    ingest(files);
  });
  (async () => {
    try {
      state.handle = canPickFolder ? (await store('meta', 'readonly', (s) => s.get('folder'))) ?? null : null;
    } catch { state.handle = null; }
    await readHash();
    await load();
    if (state.handle) scanFolder(false); // silently when the browser still allows it; otherwise a Rescan button
  })().catch((failure) => { say(`The replay store could not be opened (${failure.message}).`); renderSource(); });

  return {
    // the page is back in view: pick up new matches
    refresh() { if (state.handle && !state.scanning) scanFolder(false); },
    // replays dropped on the page while this view is open
    add(files) { return ingest(files); },
  };
}

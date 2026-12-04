import { findBuild } from './sharing.js';
import { el } from './dom.js';
import { icon } from './icons.js';

const MAX_TEXT = 1500000;
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
const MAX_IMAGE_WIDTH = 2600; // larger screenshots are scaled down before reading; tiles stay big enough
const MAX_REPLAY_BYTES = 64 * 1024 * 1024;
let reading = false;
let reader = null;
let replays = null;

const isReplay = (f) => /\.replay$/i.test(f.name);
const titleCase = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// Every player's build from a match replay (site/replay.js, loaded on first use). Community builds, when the
// site has them, decide how points no recorded stat shows are split.
async function readReplay(index, file, builds) {
  if (file.size > MAX_REPLAY_BYTES) throw new Error('Replays must be smaller than 64 MB.');
  replays ??= import('./replay.js').catch((failure) => {
    replays = null;
    throw failure;
  });
  const { replayBuilds } = await replays;
  try {
    return await replayBuilds(index, await file.arrayBuffer(), { builds });
  } catch (failure) {
    throw new Error(`This replay could not be read (${failure.message}).`);
  }
}

// Reads a build from a screenshot of the game's Tech Tree screen. The reader and the icon signatures it
// compares against (about 40 kB compressed) load on first use.
async function readImage(index, blob) {
  if (blob.size > MAX_IMAGE_BYTES) throw new Error('Screenshots must be smaller than 40 MB.');
  reader ??= Promise.all([import('./screenshot.js'), import('./images/signatures.js')]).catch((failure) => {
    reader = null;
    throw failure;
  });
  const [{ readScreenshot }, { SIGNATURES }] = await reader;
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error('This image could not be opened.');
  }
  const scale = Math.min(1, MAX_IMAGE_WIDTH / bitmap.width);
  const width = Math.round(bitmap.width * scale), height = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  return readScreenshot(index, ctx.getImageData(0, 0, width, height), SIGNATURES);
}

// What the clipboard holds: { image } or { text }, or {} when the browser cannot read it or the person
// declines. Chrome asks once for permission; Firefox and Safari show a Paste button for each read.
async function readClipboard() {
  const clipboard = navigator.clipboard;
  try {
    if (clipboard?.read) {
      const items = await clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return { image: await item.getType(type) };
      }
      for (const item of items) {
        if (item.types.includes('text/plain')) return { text: (await (await item.getType('text/plain')).text()).slice(0, MAX_TEXT) };
      }
      return {};
    }
    return { text: String((await clipboard?.readText?.()) ?? '').slice(0, MAX_TEXT) };
  } catch {
    return {};
  }
}

// The Import button. A build on the clipboard, as text anywhere in what was copied or as a screenshot of
// the Tech Tree, is imported straight away, unless it is the build already open (say, right after
// Export), so the dialog stays reachable for other builds. Otherwise the dialog opens; a clipboard build
// that failed to read is shown there with its error.
export async function openBuildImport(index, onImport, { isCurrent = () => false, builds = [] } = {}) {
  const existing = document.querySelector('#build-import');
  if (existing) { existing.querySelector('textarea').focus(); return; }
  if (reading) return;
  reading = true;
  let prefill = null;
  try {
    const clip = await readClipboard();
    if (clip.image) {
      try {
        const found = await readImage(index, clip.image);
        if (!isCurrent(found)) { onImport({ ...found, via: 'clipboard screenshot' }); return; }
      } catch (failure) {
        if (!failure.noBuild) prefill = { error: `Screenshot on the clipboard: ${failure.message}` };
      }
    } else if (clip.text?.trim()) {
      try {
        const found = await findBuild(index, clip.text);
        if (!isCurrent(found)) { onImport({ ...found, via: 'clipboard' }); return; }
      } catch (failure) {
        if (!failure.noBuild) prefill = { text: clip.text, error: `Clipboard: ${failure.message}` };
      }
    }
  } finally {
    reading = false;
  }
  if (!document.querySelector('#build-import')) showImportDialog(index, onImport, prefill, builds);
}

// A paste or a drop anywhere on the page. Text with a build in it, a screenshot of the Tech Tree or a build
// file imports straight away; a replay opens the dialog on its player list; a file that fails opens the
// dialog with the error. Returns false when there was nothing to import, so a plain paste goes on as usual.
export async function importDropped(index, onImport, { file = null, text = '', builds = [], isCurrent = () => false } = {}) {
  if (document.querySelector('#build-import') || reading) return false;
  if (file && (isReplay(file) || !(file.type.startsWith('image/') || /\.(json|txt)$/i.test(file.name) || file.type.startsWith('text/')))) {
    showImportDialog(index, onImport, { file }, builds);
    return true;
  }
  reading = true;
  try {
    let found;
    if (file?.type.startsWith('image/')) found = { ...(await readImage(index, file)), via: 'screenshot' };
    else {
      if (file && file.size > MAX_TEXT) throw new Error('Build files must be smaller than 1.5 MB.');
      const source = file ? await file.text() : text;
      if (!source.trim()) return false;
      found = { ...(await findBuild(index, source.slice(0, MAX_TEXT))), via: file ? 'file' : 'paste' };
    }
    if (isCurrent(found)) return true;
    onImport(found);
    return true;
  } catch (failure) {
    if (failure.noBuild && !file) return false; // ordinary text: not ours
    showImportDialog(index, onImport, { error: `${file ? file.name : 'Pasted text'}: ${failure.message}` }, builds);
    return true;
  } finally {
    reading = false;
  }
}

// How sure a replay build is: every rank measured or counted, or how many were guessed (and why, on hover).
function replayBadge(p) {
  if (p.isRecorder || !p.selection) return null;
  const guessed = Object.values(p.talentSources).filter((s) => s === 'guessed').length;
  const badge = el('span', `build-import-badge ${p.exact ? 'is-exact' : 'is-guess'}`, p.exact ? 'Exact' : guessed ? `${guessed} guessed` : 'Check');
  badge.title = p.exact ? 'Every talent rank comes from the stats recorded in the replay' : p.warnings[0] ?? '';
  return badge;
}

function showImportDialog(index, onImport, prefill, builds) {
  const opener = document.activeElement;
  const dialog = el('dialog', 'build-import');
  dialog.id = 'build-import';
  dialog.setAttribute('aria-labelledby', 'build-import-title');
  const form = document.createElement('form');
  const header = el('header', 'build-import-header');
  const title = el('h2', null, 'Import build');
  title.id = 'build-import-title';
  const cancel = el('button', null, 'Cancel');
  cancel.type = 'button';
  cancel.id = 'import-cancel';
  header.append(title, cancel);
  const label = el('label', 'build-import-label', 'Paste an export code, a planner link, build JSON or a screenshot of the Tech Tree');
  label.htmlFor = 'import-text';
  const text = document.createElement('textarea');
  text.id = 'import-text';
  text.spellcheck = false;
  text.rows = 6;
  text.maxLength = MAX_TEXT;
  text.placeholder = 'TYR01_…  or  https://popi.tech/hq/b/…';
  const fileLabel = el('label', 'build-import-file', 'Or open or drop a file: a screenshot, or a match replay from %LOCALAPPDATA%\\Tyr\\Saved\\Demos');
  const file = document.createElement('input');
  file.type = 'file';
  file.id = 'import-file';
  file.accept = '.json,.txt,.replay,application/json,text/plain,image/*';
  fileLabel.append(file);
  const error = el('p', 'build-import-error');
  error.id = 'import-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const footer = el('footer', 'build-import-actions');
  const submit = el('button', 'build-import-submit');
  submit.type = 'submit';
  submit.id = 'import-submit';
  submit.append(icon('import'), document.createTextNode('Import build'));
  footer.append(submit);
  const replayPanel = el('div', 'build-import-replay');
  replayPanel.hidden = true;
  form.append(header, label, text, fileLabel, replayPanel, error, footer);
  dialog.append(form);
  document.body.append(dialog);
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let busy = false;
  const showError = (message) => { error.textContent = message; error.hidden = false; };
  const close = () => dialog.close();
  dialog.addEventListener('close', () => {
    controller.abort();
    dialog.remove();
    if (opener?.isConnected) opener.focus();
  }, { once: true });
  cancel.addEventListener('click', close, options);

  // Runs one import at a time. quiet: pasted text with no build in it says nothing until Import is pressed.
  const run = async (read, via, quiet = false) => {
    if (busy) return;
    error.hidden = true;
    busy = true;
    submit.disabled = true;
    file.disabled = true;
    text.readOnly = true;
    try {
      const imported = await read();
      if (!imported || !dialog.isConnected || !dialog.open) return; // nothing yet: the dialog stays open
      close();
      onImport({ ...imported, via });
    } catch (failure) {
      if (dialog.isConnected && !(quiet && failure.noBuild)) showError(failure.message || 'Could not import this build.');
    } finally {
      busy = false;
      submit.disabled = false;
      file.disabled = false;
      text.readOnly = false;
    }
  };
  const importText = (source, quiet) => {
    if (!source.trim()) {
      if (!quiet) { showError('Paste an export code or open a file.'); text.focus(); }
      return;
    }
    return run(() => findBuild(index, source), 'text', quiet);
  };
  // A replay lists its players; picking one imports their build.
  const showReplay = (replay) => {
    const recorder = replay.players.find((p) => p.isRecorder);
    const when = replay.startedAt ? new Date(replay.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
    const built = replay.players.filter((p) => p.selection);
    const exact = built.filter((p) => p.exact).length;
    const intro = el('p', null, [(replay.map ?? '').replace(/^Map_/, ''), when, built.length ? `${exact} of ${built.length} builds exact` : '', 'pick a player'].filter(Boolean).join(' · '));
    const teams = [...new Set(replay.players.map((p) => p.team))].sort((a, b) => (a === recorder?.team ? -1 : b === recorder?.team ? 1 : a - b));
    replayPanel.replaceChildren(intro, ...teams.map((team) => {
      const box = el('div', 'build-import-team');
      box.append(el('h3', null, recorder ? (team === recorder.team ? 'Your team' : 'Enemy team') : `Team ${team + 1}`));
      for (const p of replay.players.filter((q) => q.team === team)) {
        const row = el('button', 'build-import-player');
        row.type = 'button';
        const details = p.isRecorder
          ? 'You: your own loadout is not recorded in your replays'
          : [p.vehicle?.name, p.keystone?.name, ...p.components.map((c) => titleCase(c.name))].filter(Boolean).join(' · ');
        const head = el('span', 'build-import-player-head');
        head.append(el('b', null, p.name));
        const badge = replayBadge(p);
        if (badge) head.append(badge);
        row.append(head, el('small', null, details || 'No loadout recorded'));
        row.disabled = !p.selection;
        row.addEventListener('click', () => {
          close();
          onImport({ selection: p.selection, name: p.name, warnings: p.warnings, talentSources: p.talentSources, via: 'replay' });
        });
        box.append(row);
      }
      return box;
    }));
    label.hidden = true;
    text.hidden = true;
    footer.hidden = true;
    replayPanel.hidden = false;
    replayPanel.querySelector('button:not(:disabled)')?.focus();
  };
  const importFile = async (chosen) => {
    if (isReplay(chosen)) return run(async () => { showReplay(await readReplay(index, chosen, builds)); return null; }, 'replay');
    if (chosen.type.startsWith('image/')) return run(() => readImage(index, chosen), 'screenshot');
    try {
      if (chosen.size > MAX_TEXT) throw new Error('Build files must be smaller than 1.5 MB.');
      const contents = await chosen.text();
      if (!dialog.isConnected) return;
      text.value = contents;
      await importText(contents, false);
    } catch (failure) {
      if (dialog.isConnected) showError(failure.message);
    }
  };
  text.addEventListener('paste', (event) => {
    const pasted = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/') || isReplay(f));
    if (!pasted) return;
    event.preventDefault();
    importFile(pasted);
  }, options);
  text.addEventListener('input', (event) => {
    error.hidden = true;
    if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') importText(text.value, true);
  }, options);
  dialog.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }, options);
  dialog.addEventListener('drop', (event) => {
    const dropped = event.dataTransfer?.files?.[0];
    if (!dropped) return;
    event.preventDefault();
    importFile(dropped);
  }, options);
  file.addEventListener('change', () => {
    const chosen = file.files?.[0];
    if (chosen) importFile(chosen);
  }, options);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    importText(text.value, false);
  }, options);
  dialog.showModal();
  if (prefill?.text) text.value = prefill.text;
  if (prefill?.error) showError(prefill.error);
  text.focus();
  if (prefill?.file) importFile(prefill.file);
}

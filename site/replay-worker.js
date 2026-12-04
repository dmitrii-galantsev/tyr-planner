// Reads replays off the main thread for the analyzer: a File in, a match summary out. Nothing leaves the
// browser; only the summary (a few kB) is kept.
import { BUNDLE, BUILDS } from './data.js';
import { createPlannerCatalog } from './core.js';
import { summarizeReplay } from './replay-summary.js';

const index = createPlannerCatalog(BUNDLE);

self.onmessage = async ({ data: { id, file } }) => {
  try {
    const summary = await summarizeReplay(index, await file.arrayBuffer(), {
      builds: BUILDS,
      file: { name: file.name, size: file.size, modified: file.lastModified },
    });
    self.postMessage({ id, summary });
  } catch (failure) {
    self.postMessage({ id, error: failure?.message ?? String(failure) });
  }
};

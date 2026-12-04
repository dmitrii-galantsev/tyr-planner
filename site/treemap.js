// Shared by the page (site/map-mosaic.js) and the link-preview server (server/share.mjs): no DOM here.
// Squarified treemap (Bruls, Huizing, van Wijk): lay out values in a w x h box with tiles as square as can be.
export function squarify(items, x, y, w, h) {
  const total = items.reduce((a, it) => a + it.value, 0);
  const scale = (w * h) / Math.max(total, 1e-9);
  const queue = items.map((it) => ({ ...it, area: it.value * scale }));
  const out = [];
  let box = { x, y, w, h };
  const worst = (row, side) => {
    const sum = row.reduce((a, r) => a + r.area, 0);
    const max = Math.max(...row.map((r) => r.area)), min = Math.min(...row.map((r) => r.area));
    return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  };
  const place = (row) => {
    const sum = row.reduce((a, r) => a + r.area, 0);
    if (box.w >= box.h) { // a column on the left
      const cw = sum / box.h;
      let cy = box.y;
      for (const r of row) { const ch = r.area / cw; out.push({ ...r, x: box.x, y: cy, w: cw, h: ch }); cy += ch; }
      box = { x: box.x + cw, y: box.y, w: box.w - cw, h: box.h };
    } else { // a row on top
      const rh = sum / box.w;
      let cx = box.x;
      for (const r of row) { const rw = r.area / rh; out.push({ ...r, x: cx, y: box.y, w: rw, h: rh }); cx += rw; }
      box = { x: box.x, y: box.y + rh, w: box.w, h: box.h - rh };
    }
  };
  let row = [];
  while (queue.length) {
    const next = queue[0];
    const side = Math.min(box.w, box.h);
    if (!row.length || worst([...row, next], side) <= worst(row, side)) { row.push(queue.shift()); continue; }
    place(row);
    row = [];
  }
  if (row.length) place(row);
  return out;
}


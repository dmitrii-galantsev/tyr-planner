// One-off: renders site/og-default.png, the preview image for a plain popi.tech/hq/ link.
// node make-og-default.mjs ../site
import path from 'node:path';
import fs from 'node:fs';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
const site = process.argv[2] || '../site';
for (const f of ['BarlowCondensed_700Bold', 'JetBrainsMono_500Medium', 'JetBrainsMono_700Bold', 'Inter_600SemiBold']) GlobalFonts.registerFromPath(`fonts/${f}.ttf`);
const W = 1200, H = 630;
const c = createCanvas(W, H), x = c.getContext('2d');
x.fillStyle = '#131820'; x.fillRect(0, 0, W, H);
const bd = await loadImage(path.join(site, 'images/backdrops/drone.webp'));
const s = Math.max(W / bd.width, H / bd.height);
x.drawImage(bd, (W - bd.width * s) / 2, (H - bd.height * s) / 2, bd.width * s, bd.height * s);
const g = x.createLinearGradient(0, 0, W, 0); g.addColorStop(0, 'rgba(19,24,32,0.85)'); g.addColorStop(0.7, 'rgba(19,24,32,0.2)'); g.addColorStop(1, 'rgba(19,24,32,0.1)');
x.fillStyle = g; x.fillRect(0, 0, W, H);
const spaced = (t, px, py, sp) => { let cx = px; for (const ch of t) { x.fillText(ch, cx, py); cx += x.measureText(ch).width + sp; } return cx; };
// mark
x.fillStyle = '#e8e8ff'; x.beginPath(); x.moveTo(60, 62); x.lineTo(150, 62); x.lineTo(150, 128); x.lineTo(126, 152); x.lineTo(60, 152); x.closePath(); x.fill();
x.fillStyle = '#13132a'; x.beginPath(); x.moveTo(78, 78); x.lineTo(132, 78); x.lineTo(132, 94); x.lineTo(113, 94); x.lineTo(113, 138); x.lineTo(97, 138); x.lineTo(97, 94); x.lineTo(78, 94); x.closePath(); x.fill();
x.fillStyle = '#0ef6c8'; x.beginPath(); x.moveTo(154, 134); x.lineTo(154, 156); x.lineTo(132, 156); x.closePath(); x.fill();
x.fillStyle = '#e8eeff'; x.font = '700 150px "Barlow Condensed"'; x.fillText('POPI', 176, 152);
const tw = x.measureText('POPI').width;
x.fillStyle = '#a4abc6'; x.font = '700 40px "JetBrains Mono"'; spaced('TYR', 176 + tw + 16, 96, 8);
x.fillStyle = '#c3c9e0'; x.font = '500 30px "JetBrains Mono"'; spaced('BUILDS  ·  REPLAYS  ·  STATS', 64, 222, 6);
x.fillStyle = '#e8eeff'; x.font = '600 26px "Inter"';
x.fillText('Builds with live stats. Replays, read.', 64, 276);
const ids = ['blink', 'drone', 'vanguard', 'wall', 'recall', 'slow', 'sonar'];
for (let i = 0; i < ids.length; i++) {
  const im = await loadImage(path.join(site, `images/vehicles/${ids[i]}.webp`));
  const w = 330, h = 165;
  x.drawImage(im, -30 + i * 175, 372 + (i % 2) * 34, w, h);
}
x.fillStyle = '#757b90'; x.font = '500 14px "JetBrains Mono"';
spaced('POPI.TECH/HQ  ·  UNOFFICIAL  ·  GAME ART © STOKE GAMES', 64, 612, 2);
fs.writeFileSync(path.join(site, 'og-default.png'), await c.encode('png'));
console.log('ok');

// The Replays view's preview (og-replays.png): map art in a strip, the headline, what the view does.
{
  const c = createCanvas(W, H), x = c.getContext('2d');
  x.fillStyle = '#131820'; x.fillRect(0, 0, W, H);
  const maps = ['wind-valley', 'divide', 'fields', 'core', 'ravine', 'scorch'];
  const widths = [300, 240, 200, 180, 150, 130];
  let mx = 0;
  for (let i = 0; i < maps.length; i++) {
    const im = await loadImage(path.join(site, `images/maps/${maps[i]}.webp`));
    const w = widths[i] * (W / widths.reduce((a, b) => a + b, 0));
    x.save(); x.beginPath(); x.rect(mx, 0, w - 4, H); x.clip();
    const s = Math.max(w / im.width, H / im.height);
    x.drawImage(im, mx + (w - im.width * s) / 2, (H - im.height * s) / 2, im.width * s, im.height * s);
    x.restore();
    mx += w;
  }
  const g = x.createLinearGradient(0, 0, W, 0); g.addColorStop(0, 'rgba(19,24,32,0.94)'); g.addColorStop(0.65, 'rgba(19,24,32,0.7)'); g.addColorStop(1, 'rgba(19,24,32,0.35)');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  const sp = (t, px, py, gap) => { let cx = px; for (const ch of t) { x.fillText(ch, cx, py); cx += x.measureText(ch).width + gap; } return cx; };
  x.fillStyle = '#99f8ff'; x.font = '700 22px "JetBrains Mono"'; sp('POPI TYR', 64, 96, 6);
  x.fillStyle = '#e8eeff'; x.font = '700 132px "Barlow Condensed"'; x.fillText('REPLAY STATS', 58, 230);
  x.font = '600 28px "Inter"';
  x.fillText('Win rates · maps · team comps · scoreboards', 64, 300);
  x.fillStyle = '#c3c9e0';
  // a row of results, as on the page
  const form = 'WLWWLBWLLWAWWLWLWWBLWWLW';
  for (let i = 0; i < form.length; i++) {
    const ch = form[i];
    x.fillStyle = ch === 'W' ? '#338ced' : ch === 'L' ? '#eb6263' : ch === 'A' ? 'rgba(51,140,237,0.45)' : 'rgba(235,98,99,0.45)';
    x.fillRect(64 + i * 26, 452, 21, 54);
  }
  x.fillStyle = '#757b90'; x.font = '500 14px "JetBrains Mono"';
  sp('POPI.TECH/HQ/REPLAYS  ·  UNOFFICIAL  ·  GAME ART © STOKE GAMES', 64, 612, 2);
  fs.writeFileSync(path.join(site, 'og-replays.png'), await c.encode('png'));
  console.log('ok replays');
}

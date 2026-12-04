import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { loadSite, buildFromCode, CODE_RE } from './build.mjs';
import { renderCard, W, H } from './card.mjs';
import { renderStatsCard, renderMatchCard, renderMapsCard, sharePage } from './share.mjs';
import { createLoadouts, stateDirFromEnv } from './loadouts.mjs';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const SITE_DIR = process.env.SITE_DIR || '/opt/data/www/hq';
const PUBLIC_BASE = (process.env.PUBLIC_BASE || 'https://popi.tech/hq/').replace(/\/?$/, '/');
const BASE_PATH = new URL(PUBLIC_BASE).pathname;
const CARD_VERSION = '2';

const site = await loadSite(SITE_DIR);
const cacheKey = `${CARD_VERSION}-${site.version}`;
const loadouts = createLoadouts({ site, dir: stateDirFromEnv(), publicBase: PUBLIC_BASE });
const pngCache = new Map(); // code -> Buffer, LRU by insertion order
const MAX_CACHE = 300;
let rendering = 0;

// The planner's own page with a link's tags: it opens straight away, no redirect (and no # in the address).
// <base href="../"> points its relative URLs at the site root, one level up from b/<code>.
const shell = fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8');
function appPage(title, tags) {
  return shell
    .replace('<head>\n', '<head>\n<base href="../">\n')
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)} · Popi Tyr</title>`)
    .replace(/<meta (?:property="og:[^"]+"|name="(?:twitter:[^"]+|description|theme-color)") content="[^"]*">\n?/g, '')
    .replace('</head>', `${tags}\n</head>`);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const CLASS_COLOR = { light: '#8fbbe6', medium: '#dcc27f', heavy: '#e3a08a' };

function page(b) {
  const shareUrl = `${PUBLIC_BASE}b/${b.code}`;
  const image = `${PUBLIC_BASE}og/${b.code}.png?v=${encodeURIComponent(cacheKey)}`;
  const title = b.title ? `${b.title} · ${b.v.name}` : `${b.v.name} build`;
  const description = [b.v.name, ...b.keystones, ...b.components.filter(Boolean).map((c) => c.name)].join(' · ');
  return appPage(title, `<meta name="theme-color" content="${CLASS_COLOR[b.v.classId] ?? '#99f8ff'}">
<meta name="description" content="${esc(description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Popi Tyr">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(shareUrl)}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${W}">
<meta property="og:image:height" content="${H}">
<meta property="og:image:alt" content="${esc(`${b.v.name} build: talents, components, shells and stats`)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:image" content="${esc(image)}">
<link rel="canonical" href="${esc(shareUrl)}">`);
}

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

// a shared stats or match snapshot (/b/r-<code>, /b/m-<code>), decoded from the link itself
async function shared(code) {
  if (!site.shareCode.SHARE_RE.test(code)) return null;
  const s = await site.shareCode.decodeShareData(code);
  return s && Array.isArray(s.kind === 'r' ? s.data.all : s.kind === 'f' ? s.data.maps : s.data.p) ? s : null;
}

async function card(b) {
  const hit = pngCache.get(b.code);
  if (hit) {
    pngCache.delete(b.code);
    pngCache.set(b.code, hit);
    return hit;
  }
  if (rendering >= 4) throw Object.assign(new Error('busy'), { busy: true });
  rendering++;
  try {
    const png = b.share ? await ({ r: renderStatsCard, m: renderMatchCard, f: renderMapsCard })[b.share.kind](site, b.share.data) : await renderCard(site, b);
    pngCache.set(b.code, png);
    if (pngCache.size > MAX_CACHE) pngCache.delete(pngCache.keys().next().value);
    return png;
  } finally {
    rendering--;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (await loadouts.handle(req, res, p)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'method not allowed', { Allow: 'GET, HEAD' });
    if (p === '/healthz') return send(res, 200, 'text/plain', `ok ${cacheKey}\n`);
    const sub = p.startsWith(BASE_PATH) ? p.slice(BASE_PATH.length) : null;
    let m = sub?.match(/^b\/([^/]+)\/?$/);
    if (m && site.shareCode.SHARE_RE.test(m[1])) {
      const s = await shared(m[1]);
      if (!s) return send(res, 302, 'text/plain', 'unknown share', { Location: `${PUBLIC_BASE}replays/` });
      return send(res, 200, 'text/html; charset=utf-8', sharePage({ publicBase: PUBLIC_BASE, cacheKey, site, appPage }, m[1], s.kind, s.data), { 'Cache-Control': 'public, max-age=86400' });
    }
    if (m) {
      const b = CODE_RE.test(m[1]) ? buildFromCode(site, m[1]) : null;
      if (!b) return send(res, 302, 'text/plain', 'unknown build', { Location: PUBLIC_BASE });
      return send(res, 200, 'text/html; charset=utf-8', page(b), { 'Cache-Control': 'public, max-age=300' });
    }
    m = sub?.match(/^og\/([^/]+)\.png$/);
    if (m && site.shareCode.SHARE_RE.test(m[1])) {
      const s = await shared(m[1]);
      if (!s) return send(res, 404, 'text/plain', 'unknown share');
      const png = await card({ code: m[1], share: s });
      return send(res, 200, 'image/png', png, { 'Cache-Control': 'public, max-age=604800' });
    }
    if (m) {
      const b = CODE_RE.test(m[1]) ? buildFromCode(site, m[1]) : null;
      if (!b) return send(res, 404, 'text/plain', 'unknown build');
      const png = await card(b);
      return send(res, 200, 'image/png', png, { 'Cache-Control': 'public, max-age=604800' });
    }
    return send(res, 404, 'text/plain', 'not found');
  } catch (error) {
    if (error.busy) return send(res, 503, 'text/plain', 'busy', { 'Retry-After': '2' });
    console.error(new Date().toISOString(), req.url, error);
    return send(res, 500, 'text/plain', 'error');
  }
});
server.headersTimeout = 10e3;
server.requestTimeout = 20e3;
server.listen(PORT, HOST, () => console.log(`tyrhq-embed on ${HOST}:${PORT}${BASE_PATH}, site ${SITE_DIR}, data ${site.version}, loadouts ${loadouts.enabled ? stateDirFromEnv() : 'off'}`));

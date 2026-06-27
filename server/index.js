// Worldline broker server: brokers Ollama, caches generated content, serves a pre-gen queue.
// Built on Node built-ins only — no external deps to install.

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listModels, warmup } from './ollama.js';
import * as gen from './generators.js';

const PORT = process.env.PORT || 8787;
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

async function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  let file = path.join(DIST, decodeURIComponent(rel));
  if (!file.startsWith(DIST)) { res.writeHead(403); return res.end(); }
  try {
    let data;
    try { data = await fs.readFile(file); }
    catch { data = await fs.readFile(path.join(DIST, 'index.html')); file = 'index.html'; } // SPA fallback
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Run `npm run build` first, or use `npm run dev` for the dev server.');
  }
}

function send(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const url = new URL(req.url, `http://localhost`);
  const p = url.pathname;
  try {
    if (p === '/api/health') {
      const models = await listModels();
      return send(res, 200, { ok: true, models, ai: models.length > 0 });
    }

    if (p.startsWith('/api/gen/')) {
      const kind = p.slice('/api/gen/'.length);
      const body = req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams);
      const seed = body.seed ?? url.searchParams.get('seed') ?? '0';
      const ctx = body.ctx || body;
      let out;
      switch (kind) {
        case 'npc': out = await gen.npc(seed, ctx); break;
        case 'quest': out = await gen.quest(seed, ctx); break;
        case 'item': out = await gen.item(seed, ctx.kind); break;
        case 'creature': out = await gen.creature(seed, ctx); break;
        case 'dialogue': out = await gen.dialogue(seed, ctx); break;
        case 'lore': out = await gen.lore(seed, ctx); break;
        case 'chronicle': out = await gen.chronicle(seed, ctx); break;
        case 'worldbible': out = await gen.worldbible(seed); break;
        case 'grimoire': out = await gen.grimoire(seed, ctx); break;
        default: return send(res, 404, { error: 'unknown kind: ' + kind });
      }
      return send(res, 200, out);
    }

    // Free-text "intent" DM parser: adjudicate an arbitrary player action.
    if (p === '/api/intent') {
      const body = await readBody(req);
      const out = await gen.dialogue('intent', {
        worldSeed: body.worldSeed,
        npcName: 'The World',
        role: 'dungeon master',
        mood: 'impartial',
        backstory: 'You narrate outcomes of player actions fairly, considering their stats and inventory.',
        playerLine: `The player attempts: "${body.action}". Context: ${body.context || 'in the open world'}. Their stats: ${JSON.stringify(body.stats || {})}. Narrate the outcome in 1-2 sentences and whether it succeeds.`,
        reputation: 'is acting in the world',
      });
      return send(res, 200, out);
    }

    if (!p.startsWith('/api/')) return serveStatic(res, p); // serve the built client
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, 500, { error: String(e && e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log(`[worldline] broker listening on http://127.0.0.1:${PORT}`);
  listModels().then((m) => console.log(`[worldline] ollama models: ${m.join(', ') || '(none — using templates)'}`));
  warmup();
});

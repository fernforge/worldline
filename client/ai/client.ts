// Client-side bridge to the AI broker, with a pre-generation queue + in-memory cache so the
// game never blocks on the model in the critical path.

export type AIKind = 'npc' | 'quest' | 'item' | 'creature' | 'dialogue' | 'lore';

const cache = new Map<string, any>();
const inflight = new Map<string, Promise<any>>();

// The active world seed. Set once at game start; auto-attached to every generation request
// (as ctx.worldSeed) so the broker can fold the cached World Bible canon into each prompt —
// this is what keeps all infinite content anchored to one cohesive world.
let worldSeed: string | null = null;
export function setWorldSeed(seed: string | number) { worldSeed = String(seed); }
function withWorld(ctx: Record<string, any>) {
  return worldSeed != null && ctx.worldSeed == null ? { ...ctx, worldSeed } : ctx;
}

/** The World Bible — the canon backdrop for this seed (realm, era, myth, threat, regions, factions). */
export async function worldbible(seed: string | number): Promise<any> {
  const k = 'worldbible:' + String(seed);
  if (cache.has(k)) return cache.get(k);
  if (inflight.has(k)) return inflight.get(k);
  const p = (async () => {
    try {
      const r = await fetch('/api/gen/worldbible', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seed: String(seed) }), signal: AbortSignal.timeout(70000),
      });
      const data = await r.json();
      cache.set(k, data);
      return data;
    } catch {
      return null; // broker/Ollama unreachable (e.g. the GitHub Pages build) — codex shows its fallback copy
    } finally { inflight.delete(k); }
  })();
  inflight.set(k, p);
  return p;
}

/** The Grimoire — in-world names + flavor for the four spell archetypes, anchored to this seed's canon. */
export async function grimoire(seed: string | number): Promise<any> {
  const k = 'grimoire:' + String(seed);
  if (cache.has(k)) return cache.get(k);
  if (inflight.has(k)) return inflight.get(k);
  const p = (async () => {
    try {
      const r = await fetch('/api/gen/grimoire', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seed: String(seed), ctx: withWorld({}) }), signal: AbortSignal.timeout(70000),
      });
      const data = await r.json();
      cache.set(k, data);
      return data;
    } catch {
      return {}; // offline → callers fall back to each spell's default name/flavor
    } finally { inflight.delete(k); }
  })();
  inflight.set(k, p);
  return p;
}

export let aiOnline = false;
export async function checkHealth(): Promise<{ ai: boolean; models: string[] }> {
  try {
    const r = await fetch('/api/health', { signal: AbortSignal.timeout(5000) });
    const j = await r.json();
    aiOnline = !!j.ai;
    return { ai: aiOnline, models: j.models || [] };
  } catch {
    aiOnline = false;
    return { ai: false, models: [] };
  }
}

function key(kind: AIKind, seed: string, ctx: any) {
  if (kind === 'dialogue') return ''; // never cache live dialogue
  return kind + ':' + seed;
}

/** Fetch (or reuse) generated content. Cached by seed so revisits are instant + consistent. */
export async function generate(kind: AIKind, seed: string | number, ctx: Record<string, any> = {}): Promise<any> {
  const k = key(kind, String(seed), ctx);
  if (k && cache.has(k)) return cache.get(k);
  if (k && inflight.has(k)) return inflight.get(k);
  const p = (async () => {
    try {
      const r = await fetch('/api/gen/' + kind, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seed: String(seed), ctx: withWorld(ctx) }),
        signal: AbortSignal.timeout(60000),
      });
      const data = await r.json();
      if (k) cache.set(k, data);
      return data;
    } catch {
      // Broker/Ollama unreachable (e.g. the GitHub Pages static build with no local server).
      // Resolve empty (not rejected) so every caller falls through to its seeded local content
      // — NPCs keep their local persona, quests use their wired framing, lore shows a default line.
      // Not cached, so a transient failure on the real server still gets retried later.
      return {};
    } finally {
      if (k) inflight.delete(k);
    }
  })();
  if (k) inflight.set(k, p);
  return p;
}

/** Free-text action adjudication ("the anything parser"). */
export async function intent(action: string, ctx: Record<string, any> = {}): Promise<{ line: string }> {
  try {
    const r = await fetch('/api/intent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...withWorld(ctx) }),
      signal: AbortSignal.timeout(60000),
    });
    return await r.json();
  } catch {
    return { line: 'The world does not respond. (The storyteller is unreachable.)' };
  }
}

/** The Chronicle: weave the worldline of deeds into fresh saga prose (never cached). */
export async function chronicle(ctx: Record<string, any> = {}): Promise<{ text: string; source?: string; deeds?: number }> {
  try {
    const r = await fetch('/api/gen/chronicle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seed: 'chronicle', ctx: withWorld(ctx) }),
      signal: AbortSignal.timeout(60000),
    });
    return await r.json();
  } catch {
    return { text: 'The bard has lost the thread of your story. (The storyteller is unreachable.)', source: 'template' };
  }
}

// --- Pre-generation queue: warm content during loading/idle so arrivals feel instant. ---
const queue: Array<() => Promise<any>> = [];
let pumping = false;
export function pregen(kind: AIKind, seed: string | number, ctx: Record<string, any> = {}) {
  const k = key(kind, String(seed), ctx);
  if (k && (cache.has(k) || inflight.has(k))) return;
  queue.push(() => generate(kind, seed, ctx).catch(() => {}));
  pump();
}
async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const job = queue.shift()!;
    await job();
  }
  pumping = false;
}
export function prefetched(kind: AIKind, seed: string | number) {
  return cache.get(kind + ':' + String(seed));
}

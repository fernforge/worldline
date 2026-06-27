// Thin Ollama client (OpenAI-compatible + native /api). CPU-only here, so we keep prompts tight,
// enforce JSON, use tiered models, and time out fast to a template fallback.

const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

// NOTE: CPU Ollama keeps only ONE model resident — switching models forces a slow cold reload.
// So we deliberately use a SINGLE model for every tier to keep it hot (~8-16s warm vs ~45s cold).
// qwen2.5-coder:3b is the quality/speed sweet spot here. Set OLLAMA_MODEL to override.
const ONE = process.env.OLLAMA_MODEL || 'qwen2.5-coder:3b';
export const MODELS = {
  fast: process.env.OLLAMA_FAST || ONE,
  smart: process.env.OLLAMA_SMART || ONE,
};

let available = null;
export async function listModels() {
  if (available) return available;
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    available = (j.models || []).map((m) => m.name);
  } catch {
    available = [];
  }
  return available;
}

function pickModel(prefer) {
  const want = MODELS[prefer] || prefer;
  if (!available || available.includes(want)) return want;
  return available[0] || want;
}

/**
 * Ask the model for strict JSON. `format` is a JSON schema passed to Ollama's structured output.
 * Returns parsed object, or throws on failure/timeout (caller falls back to template).
 */
export async function generateJSON({ prompt, system, tier = 'smart', schema, timeoutMs = 50000, temperature = 0.85 }) {
  await listModels();
  const model = pickModel(tier);
  const body = {
    model,
    prompt,
    system,
    stream: false,
    keep_alive: '30m',
    options: { temperature, num_predict: 512, num_ctx: 4096 },
  };
  if (schema) body.format = schema;
  const r = await fetch(`${OLLAMA}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`ollama ${r.status}`);
  const j = await r.json();
  const text = (j.response || '').trim();
  return JSON.parse(extractJSON(text));
}

/** Plain text completion (for short flavor lines). */
export async function generateText({ prompt, system, tier = 'fast', timeoutMs = 50000, temperature = 0.9, numPredict = 160 }) {
  await listModels();
  const model = pickModel(tier);
  const r = await fetch(`${OLLAMA}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt, system, stream: false, keep_alive: '30m', options: { temperature, num_predict: numPredict, num_ctx: 2048 } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`ollama ${r.status}`);
  const j = await r.json();
  return (j.response || '').trim();
}

/** Warm models into memory at startup so the first player request isn't a cold load. */
export async function warmup() {
  await listModels();
  const model = pickModel('smart');
  fetch(`${OLLAMA}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt: 'hi', stream: false, keep_alive: '30m', options: { num_predict: 1 } }),
  }).then(() => console.log(`[worldline] warmed ${model}`)).catch(() => {});
}

function extractJSON(text) {
  // Models sometimes wrap JSON in prose/fences. Grab the first balanced {...}.
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1];
  const start = text.indexOf('{');
  if (start === -1) return text;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  return text.slice(start);
}

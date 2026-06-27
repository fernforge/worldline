// Content generators: try the LLM (strict JSON), fall back to deterministic templates.
// Everything is cached on disk by a stable key so the world stays consistent and free to revisit.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateJSON, generateText } from './ollama.js';
import { genNPC, genItem, genCreature, genQuest, genTownName } from '../shared/content.js';
import { RNG } from '../shared/rng.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(__dirname, 'cache');
await fs.mkdir(CACHE_DIR, { recursive: true });

const mem = new Map();

// Trim model prose to clean sentence boundaries: strip wrapping quotes, collapse newlines,
// and if it was cut off mid-sentence (no terminal punctuation), roll back to the last full sentence.
function cleanProse(txt) {
  let t = String(txt || '').trim().replace(/^["']|["']$/g, '').replace(/\s*\n+\s*/g, ' ').trim();
  if (!/[.!?]["')]?$/.test(t)) {
    const m = t.match(/^[\s\S]*[.!?]["')]?(?=\s|$)/);
    if (m && m[0].length > 40) t = m[0].trim();
  }
  return t;
}

async function cached(key, producer) {
  if (mem.has(key)) return mem.get(key);
  const file = path.join(CACHE_DIR, key.replace(/[^a-z0-9_.-]/gi, '_') + '.json');
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    mem.set(key, data);
    return data;
  } catch { /* miss */ }
  const data = await producer();
  mem.set(key, data);
  fs.writeFile(file, JSON.stringify(data)).catch(() => {});
  return data;
}

const NPC_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' }, role: { type: 'string' }, mood: { type: 'string' },
    greeting: { type: 'string' }, backstory: { type: 'string' }, voice: { type: 'string' },
  },
  required: ['name', 'role', 'mood', 'greeting', 'backstory'],
};

const QUEST_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' }, summary: { type: 'string' }, objective: { type: 'string' },
    rewardGold: { type: 'number' }, rewardXp: { type: 'number' },
  },
  required: ['title', 'summary', 'objective'],
};

const ITEM_SCHEMA = {
  type: 'object',
  properties: { name: { type: 'string' }, flavor: { type: 'string' } },
  required: ['name', 'flavor'],
};

// ============================================================================
// The World Bible — ONE cohesive backdrop, generated and cached per world seed.
// Every other generator pulls a compact summary of it into its prompt, so all
// content (NPCs, quests, lore, bestiary) references the SAME realm, era, gods,
// regions, factions and looming threat. This is what keeps infinite generated
// content from drifting into incoherence: one canon, many pages.
// ============================================================================

const WORLDBIBLE_SCHEMA = {
  type: 'object',
  properties: {
    realm: { type: 'string' },
    era: { type: 'string' },
    myth: { type: 'string' },
    threat: { type: 'string' },
    deity: { type: 'string' },
    regions: {
      type: 'array',
      items: { type: 'object', properties: { name: { type: 'string' }, trait: { type: 'string' } }, required: ['name', 'trait'] },
    },
    factions: {
      type: 'array',
      items: { type: 'object', properties: { name: { type: 'string' }, creed: { type: 'string' } }, required: ['name', 'creed'] },
    },
  },
  required: ['realm', 'era', 'myth', 'threat', 'deity', 'regions', 'factions'],
};

const BIBLE_REALM_PRE = ['Aer', 'Vor', 'Kael', 'Mor', 'Thal', 'Ys', 'Dren', 'Sol', 'Hesp', 'Umbr'];
const BIBLE_REALM_SUF = ['anthe', 'mark', 'gard', 'reth', 'vale', 'doria', 'wyld', 'heim', 'ystra', 'fold'];
const BIBLE_ERA = ['Age of Ash', 'Long Dusk', 'Sundered Years', 'Hollow Reign', 'Age of the Drowned Crown', 'Witherspring', 'Years of the Pale Sun', 'Third Quiet'];
const BIBLE_DEITY = ['the Loomwright', 'Vael the Unsleeping', 'the Twin Moons', 'Old Mother Bramble', 'the Forge-Beneath', 'the Grey Pilgrim', 'the Tide That Remembers', 'Karn of the Embers'];
const BIBLE_THREAT = [
  'a slow blight that turns rivers to glass and memory to fog',
  'the Witherkings, who wake one barrow each winter and march for the coast',
  'a sky-crack from which ashen things descend on the new moon',
  'the spreading Silence, a sickness that steals names from the living',
  'the return of the Drowned Crown, dredging dead cities up from the sea',
  'a famine of light — the sun dims a little more with every passing year',
];
const BIBLE_REGION_NAME = ['the Ashreach', 'the Sundermoor', 'the Verdant Hush', 'the Saltbarrows', 'the Cinderwood', 'the Pale Fens', 'the Ironwake', 'the Hollow Steppe', 'the Mistmere', 'the Gravelands'];
const BIBLE_REGION_TRAIT = ['ruled by silence and old debts', 'where the dead are bartered, not buried', 'rich, green, and quietly afraid', 'a drowned country of stilt-towns and eels', 'forests that grew back wrong after the burning', 'fenfolk who trade in secrets and bog-iron', 'forge-clans bound by feud and oath', 'nomads who follow the failing sun'];
const BIBLE_FACTION_NAME = ['the Ashen Concord', 'the Lantern Order', 'the Bramble Court', 'the Salt Pact', 'the Forge-Sworn', 'the Mourner\'s Guild', 'the Pale Wardens', 'the Free Companies'];
const BIBLE_FACTION_CREED = ['burn what is sick before it spreads', 'carry light into the failing places', 'the wild remembers; pay it its due', 'no debt forgotten, no oath unkept', 'iron outlasts kings', 'tend the dead so they stay dead', 'hold the old walls though the world ends', 'coin before crown, always'];

function fallbackBible(seed) {
  const r = new RNG('worldbible:' + seed);
  const regs = r.picks(BIBLE_REGION_NAME, 3).map((name, i) => ({ name, trait: r.pick(BIBLE_REGION_TRAIT) }));
  const facs = r.picks(BIBLE_FACTION_NAME, 3).map((name) => ({ name, creed: r.pick(BIBLE_FACTION_CREED) }));
  const realm = r.pick(BIBLE_REALM_PRE) + r.pick(BIBLE_REALM_SUF);
  const era = r.pick(BIBLE_ERA);
  const deity = r.pick(BIBLE_DEITY);
  const threat = r.pick(BIBLE_THREAT);
  return {
    realm, era, deity, threat, regions: regs, factions: facs,
    myth: `When the first sun guttered, ${deity} bound the broken sky with a thread of living dark, and the realm of ${realm} was raised on that mending — a promise that has frayed ever since.`,
    seed: String(seed), source: 'template',
  };
}

export async function worldbible(seed) {
  return cached('worldbible_' + seed, async () => {
    const fb = fallbackBible(seed);
    try {
      const out = await generateJSON({
        tier: 'smart',
        schema: WORLDBIBLE_SCHEMA,
        system: 'You are the loremaster of a dark-fantasy world. Invent ONE coherent realm as the canon backdrop for an entire RPG. Reply ONLY with JSON. Be original and evocative, never generic high-fantasy. myth under 40 words. threat under 25 words. Each region trait and faction creed under 12 words. Give exactly 3 regions and 3 factions.',
        prompt: `Invent the canon of a single dark-fantasy realm: its name (realm), the current era name (era), a one-or-two sentence founding myth (myth), the looming threat that shapes the present (threat), the power people swear by (deity), three distinct regions (name + a short defining trait), and three rival factions (name + a short creed). Make them interlock into one believable world.`,
        timeoutMs: 60000,
      });
      const regions = Array.isArray(out.regions) && out.regions.length ? out.regions.slice(0, 3) : fb.regions;
      const factions = Array.isArray(out.factions) && out.factions.length ? out.factions.slice(0, 3) : fb.factions;
      return { ...fb, ...out, regions, factions, myth: cleanProse(out.myth) || fb.myth, seed: String(seed), source: 'llm' };
    } catch {
      return fb;
    }
  });
}

// ---- The Grimoire: in-world names + flavor for the four spell archetypes, anchored to the canon. ----
// The MECHANICS live in the client (client/systems/spells.ts) and never change; this only dresses the
// four fixed arts in names + a flavor line that fit THIS world, so a fire-themed realm and a frost-themed
// realm cast differently-named spells. Cached per world seed → deterministic and instant after first call.
const GRIMOIRE_ARCHETYPES = [
  { id: 'bolt',  effect: 'a single bolt of raw force hurled at a distant foe' },
  { id: 'mend',  effect: 'a surge that knits the caster\'s own wounds closed' },
  { id: 'nova',  effect: 'a ring of cold that bursts outward, wounding and slowing everything nearby' },
  { id: 'chain', effect: 'a spark of lightning that leaps from foe to foe' },
];
const SPELL_ENTRY_SCHEMA = { type: 'object', properties: { name: { type: 'string' }, flavor: { type: 'string' } }, required: ['name', 'flavor'] };
const GRIMOIRE_SCHEMA = {
  type: 'object',
  properties: { bolt: SPELL_ENTRY_SCHEMA, mend: SPELL_ENTRY_SCHEMA, nova: SPELL_ENTRY_SCHEMA, chain: SPELL_ENTRY_SCHEMA },
  required: ['bolt', 'mend', 'nova', 'chain'],
};
const GRIM_PRE = ['Ash', 'Pale', 'Hollow', 'Grey', 'Ember', 'Salt', 'Bramble', 'Iron', 'Mourn', 'Tide'];
const GRIM_BOLT = ['Lance', 'Bolt', 'Spike', 'Shard', 'Thorn'];
const GRIM_MEND = ['Mending', 'Suture', 'Knitting', 'Salve', 'Quickening'];
const GRIM_NOVA = ['Burst', 'Wail', 'Bloom', 'Shroud', 'Pall'];
const GRIM_CHAIN = ['Arc', 'Leap', 'Lattice', 'Cascade', 'Skein'];

function fallbackGrimoire(seed) {
  const r = new RNG('grimoire:' + seed);
  const pre = () => r.pick(GRIM_PRE);
  return {
    bolt:  { name: `${pre()} ${r.pick(GRIM_BOLT)}`,  flavor: 'A whispered word, and force leaps from your hand to the throat of a distant foe.' },
    mend:  { name: `${pre()} ${r.pick(GRIM_MEND)}`,  flavor: 'Warmth pools beneath the skin and old wounds draw closed.' },
    nova:  { name: `${pre()} ${r.pick(GRIM_NOVA)}`,  flavor: 'The air cracks with cold and everything near you flinches back.' },
    chain: { name: `${pre()} ${r.pick(GRIM_CHAIN)}`, flavor: 'A spark finds the nearest foe, then the next, hungry to keep leaping.' },
    seed: String(seed), source: 'template',
  };
}

export async function grimoire(seed, ctx = {}) {
  return cached('grimoire_' + seed, async () => {
    const fb = fallbackGrimoire(seed);
    try {
      const wc = await worldCtx({ worldSeed: seed, ...ctx });
      const arts = GRIMOIRE_ARCHETYPES.map((a) => `- ${a.id}: ${a.effect}`).join('\n');
      const out = await generateJSON({
        tier: 'smart',
        schema: GRIMOIRE_SCHEMA,
        system: 'You are the loremaster naming the four signature arts of a dark-fantasy world\'s casters. Reply ONLY with JSON. For each art give an in-world spell name (2-4 words, evocative, never generic like "Fireball") and ONE vivid flavor sentence. The names must share a coherent magical tradition that fits the world canon.',
        prompt: `${wc}Name the four arts every caster in this realm learns. Each must keep its listed effect but be named + described to fit the world above (its threat, gods, regions, or factions):\n${arts}\nReturn JSON with keys bolt, mend, nova, chain — each an object {name, flavor}.`,
        timeoutMs: 55000,
      });
      const pick = (k) => (out[k] && out[k].name) ? { name: out[k].name, flavor: out[k].flavor || fb[k].flavor } : fb[k];
      return { bolt: pick('bolt'), mend: pick('mend'), nova: pick('nova'), chain: pick('chain'), seed: String(seed), source: 'llm' };
    } catch {
      return fb;
    }
  });
}

// Compact one-paragraph canon summary, injected as a leading constraint into other prompts.
function bibleSummary(b) {
  if (!b) return '';
  const regs = (b.regions || []).map((r) => `${r.name} (${r.trait})`).join(', ');
  const facs = (b.factions || []).map((f) => `${f.name} — "${f.creed}"`).join('; ');
  return `WORLD CANON (everything you write MUST fit this; do not invent a different world): The realm of ${b.realm}, in the ${b.era}. Founding myth: ${b.myth} People swear by ${b.deity}. The looming threat is ${b.threat}. Regions: ${regs}. Factions: ${facs}.`;
}

// Resolve the canon summary for a generation request (cheap after first call: cached in mem).
async function worldCtx(ctx) {
  if (!ctx || ctx.worldSeed == null) return '';
  try { return bibleSummary(await worldbible(ctx.worldSeed)) + '\n\n'; } catch { return ''; }
}

export async function npc(seed, ctx = {}) {
  return cached('npc_' + seed, async () => {
    const fb = genNPC(seed);
    // The inn's keeper is fixed so the big tavern building always has an innkeeper at its door.
    if (ctx.roleHint) fb.role = ctx.roleHint;
    try {
      const town = ctx.town || genTownName(seed);
      const wc = await worldCtx(ctx);
      const roleLine = ctx.roleHint
        ? `This person is the local ${ctx.roleHint} who runs the village tavern/inn — keep the role as "${ctx.roleHint}". `
        : '';
      const out = await generateJSON({
        tier: 'smart',
        schema: NPC_SCHEMA,
        system: 'You are the dungeon master of a dark-fantasy RPG. Invent a single vivid NPC. Reply ONLY with JSON. Keep greeting under 30 words, backstory under 50 words. Be evocative, never generic.',
        prompt: `${wc}Town: ${town} (${ctx.biome || 'temperate'} region). ${roleLine}Invent a memorable townsperson the player just walked up to — their life, fears and talk should fit the world canon above (the era, the threat, a nearby region or faction). Give name, role, mood, a spoken greeting (in-character, first person), a short backstory, and a one-word voice descriptor.`,
        timeoutMs: 40000,
      });
      if (ctx.roleHint) out.role = ctx.roleHint;
      return { ...fb, ...out, seed: String(seed), source: 'llm' };
    } catch (e) {
      return fb;
    }
  });
}

export async function quest(seed, ctx = {}) {
  return cached('quest_' + seed, async () => {
    const fb = genQuest(seed, ctx);
    try {
      const wc = await worldCtx(ctx);
      const out = await generateJSON({
        tier: 'smart',
        schema: QUEST_SCHEMA,
        system: 'You are the dungeon master. Write the in-world FRAMING for ONE quest whose mechanical task is given. Reply ONLY with JSON. Title under 8 words. Summary under 45 words, in the giver\'s voice, motivating the task. Make stakes feel real. The objective field should restate the given task plainly.',
        prompt: `${wc}Quest giver: ${ctx.giver || fb.giver} (${ctx.role || 'townsperson'}) in ${ctx.town || fb.town}. World state: ${ctx.state || 'an uneasy peace; bandits on the roads'}. The task the player must do: "${ctx.goal || 'help the town'}". Player's past deeds: ${ctx.deeds || 'unknown to this town'}. Tie the stakes to the world canon above (the threat, a region, or a faction) so this quest feels part of one story. Write title, summary (why this matters to the giver), objective (restate the task), and rewards (rewardGold, rewardXp).`,
        timeoutMs: 45000,
      });
      return { ...fb, ...out, seed: String(seed), giver: ctx.giver || fb.giver, town: ctx.town || fb.town, source: 'llm' };
    } catch {
      return fb;
    }
  });
}

export async function item(seed, kind) {
  return cached('item_' + seed + '_' + (kind || 'any'), async () => {
    const fb = genItem(seed, kind);
    try {
      const out = await generateJSON({
        tier: 'fast',
        schema: ITEM_SCHEMA,
        system: 'Name a fantasy item and write one evocative flavor sentence. Reply ONLY with JSON.',
        prompt: `A ${fb.tier} ${fb.type}. Give it an original name and a single vivid flavor sentence.`,
        timeoutMs: 20000,
      });
      return { ...fb, name: out.name || fb.name, flavor: out.flavor || fb.flavor, source: 'llm' };
    } catch {
      return fb;
    }
  });
}

export async function creature(seed, ctx = {}) {
  return cached('creature_' + seed, async () => {
    const fb = genCreature(seed);
    try {
      const wc = await worldCtx(ctx);
      const txt = await generateText({
        tier: 'fast',
        system: 'Write a one-sentence bestiary entry for a fantasy creature. Be vivid and brief.',
        prompt: `${wc}Creature: ${fb.name} (level ${fb.level}). One sentence of bestiary lore that fits the world canon above (e.g. tie it to the threat, a region, or local belief).`,
        timeoutMs: 45000,
      });
      if (txt) return { ...fb, bestiary: txt.replace(/^["']|["']$/g, ''), source: 'llm' };
    } catch {}
    return fb;
  });
}

// Reactive dialogue: NPC responds to the player given memory of deeds. Returns {line}.
export async function dialogue(seed, ctx = {}) {
  // Not cached — depends on live conversation state.
  const fb = `"${ctx.npcName || 'They'} considers your words." `;
  try {
    const wc = await worldCtx(ctx);
    const txt = await generateText({
      tier: 'fast',
      temperature: 0.95,
      system: `You ARE an NPC in a dark-fantasy RPG. Stay fully in character. One or two sentences max. Never break character or mention being an AI.`,
      prompt: `${wc}You are ${ctx.npcName} the ${ctx.role}, currently ${ctx.mood}. Backstory: ${ctx.backstory}. The player ${ctx.reputation || 'is a stranger'}. They just said: "${ctx.playerLine || 'Hello.'}". Respond in character, consistent with the world canon above.`,
      timeoutMs: 50000,
    });
    return { line: txt || fb, source: txt ? 'llm' : 'template' };
  } catch {
    return { line: fb, source: 'template' };
  }
}

// The Chronicle: an in-world bard weaves the player's worldline of deeds into saga prose.
// Not disk-cached — it must reflect the latest deeds each time it's invoked.
export async function chronicle(seed, ctx = {}) {
  const name = ctx.name || 'the Wanderer';
  const title = ctx.title || 'a stranger to these lands';
  const deeds = Array.isArray(ctx.deeds) ? ctx.deeds : [];
  const recent = deeds.slice(-22).map((d) => `Day ${d.day}: ${d.text}`).join('\n');
  const fb = deeds.length
    ? `Of ${name} the tale is still young. ${deeds.length} deeds are remembered, the latest being: ${deeds[deeds.length - 1].text}.`
    : `Of ${name} nothing is yet sung — the first page of the saga waits, blank and patient.`;
  if (!deeds.length) return { text: fb, source: 'template', deeds: 0 };
  try {
    const wc = await worldCtx(ctx);
    const txt = await generateText({
      tier: 'smart',
      temperature: 0.9,
      system: 'You are a wandering bard composing an epic saga. Given a chronological list of a hero\'s deeds, weave them into EXACTLY 3 sentences of vivid, flowing saga prose in third person — connect the events into one narrative arc, name the hero, and end on a line that points forward. Be concise; never exceed 3 sentences. Never list; always narrate. Never mention being an AI.',
      prompt: `${wc}Hero: ${name}, ${title} (level ${ctx.level || 1}, day ${ctx.day || 1}).\nTheir deeds, in order:\n${recent}\n\nCompose the latest passage of their saga in exactly 3 sentences, set against the world canon above.`,
      timeoutMs: 50000,
      numPredict: 220,
    });
    if (txt) return { text: cleanProse(txt), source: 'llm', deeds: deeds.length };
  } catch {}
  return { text: fb, source: 'template', deeds: deeds.length };
}

// A generated book / lore fragment for signs, gravestones, libraries.
export async function lore(seed, ctx = {}) {
  return cached('lore_' + seed, async () => {
    try {
      const wc = await worldCtx(ctx);
      const txt = await generateText({
        tier: 'smart',
        system: 'Write a short in-world lore fragment (a book passage, inscription, or rumor). 2-3 sentences. Atmospheric, never generic.',
        prompt: `${wc}Topic: ${ctx.topic || 'the history of this region'}. Place: ${ctx.town || 'the wilds'}. Write the fragment so it fits the world canon above (reference its era, threat, gods, a region or faction where natural).`,
        timeoutMs: 35000,
      });
      if (txt) return { text: txt, seed: String(seed), source: 'llm' };
    } catch {}
    return { text: 'The ink has faded beyond reading, but the weight of old years remains.', seed: String(seed), source: 'template' };
  });
}

// Procedural content word-banks + template generators.
// These are the *fallback* (and seed material) used when the LLM is busy/unavailable,
// so the game never stalls and stays internally consistent via seeds.

import { RNG } from './rng.js';

const FIRST = ['Ael', 'Bran', 'Cael', 'Dorn', 'Eira', 'Fenn', 'Gala', 'Hild', 'Ilse', 'Joran', 'Ketil', 'Lyra', 'Mira', 'Nyx', 'Orin', 'Pell', 'Quill', 'Rhea', 'Sable', 'Tove', 'Ulla', 'Veil', 'Wren', 'Yara', 'Zeph'];
const LAST = ['ric', 'wyn', 'dor', 'mark', 'shade', 'vale', 'born', 'fell', 'grim', 'song', 'frost', 'ash', 'thorn', 'mire', 'gale', 'stone'];
const ROLES = ['blacksmith', 'herbalist', 'guard captain', 'innkeeper', 'wandering bard', 'fishmonger', 'scholar', 'hunter', 'priest', 'merchant', 'farmer', 'beggar', 'alchemist', 'mercenary', 'cartographer'];
const MOODS = ['weary', 'hopeful', 'suspicious', 'cheerful', 'grieving', 'restless', 'proud', 'frightened', 'cunning', 'kind'];
const TOWN_PRE = ['Ash', 'Black', 'Frost', 'Gold', 'Grey', 'Iron', 'Moon', 'Oak', 'Red', 'Salt', 'Stone', 'Thorn', 'White', 'Wind'];
const TOWN_SUF = ['hollow', 'reach', 'ford', 'gate', 'haven', 'mere', 'fell', 'wick', 'crest', 'vale', 'barrow', 'hold'];
const ITEM_ADJ = ['Ashvein', 'Gloomforged', 'Sunworn', 'Tideborn', 'Bramble', 'Hollow', 'Emberkissed', 'Frostbound', 'Whispering', 'Cragheart', 'Moonlit', 'Rusted'];
const ITEM_NOUN = { weapon: ['Dagger', 'Sword', 'Axe', 'Spear', 'Mace', 'Bow'], armor: ['Helm', 'Cuirass', 'Greaves', 'Shield', 'Gauntlets'], trinket: ['Amulet', 'Ring', 'Charm', 'Sigil', 'Talisman'], potion: ['Draught', 'Elixir', 'Tonic', 'Philtre'] };
const ITEM_FLAVOR = ['hums near the dead', 'is warm to the touch', 'was forged in a forgotten war', 'whispers in an old tongue', 'never tarnishes', 'tastes of iron and rain', 'glows faintly at dusk', 'is older than the town that found it'];
const CREATURES = ['bog wretch', 'cinder hound', 'hollow stag', 'mire serpent', 'thorn wisp', 'gravel troll', 'pale stalker', 'ridge harpy', 'rot beetle', 'frost wolf', 'river drake', 'tide eel', 'marsh lurker', 'bog leech', 'moss toad', 'fen serpent'];
const QUEST_VERBS = ['Recover', 'Escort', 'Hunt', 'Defend', 'Investigate', 'Deliver', 'Clear', 'Find'];

export function genName(seed) {
  const r = new RNG('name:' + seed);
  return r.pick(FIRST) + r.pick(LAST);
}

export function genTownName(seed) {
  const r = new RNG('town:' + seed);
  return r.pick(TOWN_PRE) + r.pick(TOWN_SUF);
}

export function genNPC(seed) {
  const r = new RNG('npc:' + seed);
  const name = r.pick(FIRST) + r.pick(LAST);
  const role = r.pick(ROLES);
  const mood = r.pick(MOODS);
  return {
    seed: String(seed),
    name,
    role,
    mood,
    greeting: `${name} the ${role} regards you, ${mood}.`,
    backstory: `A ${mood} ${role} who has lived here longer than most care to remember.`,
    voice: mood,
    source: 'template',
  };
}

export function genItem(seed, kind) {
  const r = new RNG('item:' + seed);
  const type = kind || r.pick(['weapon', 'armor', 'trinket', 'potion']);
  const adj = r.pick(ITEM_ADJ);
  const noun = r.pick(ITEM_NOUN[type]);
  const tierRoll = r.float();
  const tier = tierRoll > 0.95 ? 'legendary' : tierRoll > 0.8 ? 'rare' : tierRoll > 0.5 ? 'uncommon' : 'common';
  const tierMult = { common: 1, uncommon: 1.6, rare: 2.6, legendary: 4 }[tier];
  return {
    seed: String(seed),
    name: `${adj} ${noun}`,
    type,
    tier,
    power: Math.round((r.int(2, 8) * tierMult)),
    value: Math.round(r.int(5, 25) * tierMult),
    flavor: `It ${r.pick(ITEM_FLAVOR)}.`,
    source: 'template',
  };
}

export function genCreature(seed) {
  const r = new RNG('creature:' + seed);
  const kind = r.pick(CREATURES);
  const lvl = r.int(1, 6);
  return {
    seed: String(seed),
    name: kind.replace(/\b\w/g, (c) => c.toUpperCase()),
    level: lvl,
    hp: 14 + lvl * 8,
    damage: 3 + lvl * 2,
    speed: r.float(2.5, 4.5),
    bestiary: `The ${kind} stalks the wild places, dangerous to the unprepared.`,
    source: 'template',
  };
}

export function genQuest(seed, ctx = {}) {
  const r = new RNG('quest:' + seed);
  const verb = r.pick(QUEST_VERBS);
  const target = r.pick([...CREATURES, 'lost relic', 'missing caravan', 'cursed shrine', 'a debt', 'a stolen ledger']);
  const giver = ctx.giver || genName(seed + ':giver');
  const town = ctx.town || genTownName(seed + ':town');
  return {
    seed: String(seed),
    title: `${verb} the ${target}`,
    giver,
    town,
    summary: `${giver} of ${town} needs someone to ${verb.toLowerCase()} the ${target}.`,
    objective: `${verb} the ${target}`,
    rewardGold: r.int(20, 120),
    rewardXp: r.int(15, 80),
    source: 'template',
  };
}

export const banks = { FIRST, LAST, ROLES, MOODS, CREATURES, ITEM_ADJ };

// --- Materials: harvested resources + monster drops, with display names. ---
export const MATERIAL_LABEL = {
  herb: 'Bloodroot Herb', glowcap: 'Glowcap Mushroom', ore: 'Ore Chunk',
  pelt: 'Beast Pelt', fang: 'Serrated Fang', ichor: 'Spectral Ichor', chitin: 'Chitin Plate',
  parcel: 'Sealed Parcel',
};
export function materialLabel(k) { return MATERIAL_LABEL[k] || 'Strange Material'; }

// Lightweight creature-archetype classifier (mirrors the client's, but pulls in no THREE).
const ARCHE_RULES = [
  [/wolf|hound|stag|beast|drake|toad|frog|lizard/i, 'quadruped'],
  [/serpent|snake|worm|eel|leech/i, 'serpent'],
  [/wisp|spirit|shade/i, 'wisp'],
  [/troll|giant|golem/i, 'troll'],
  [/beetle|bug|crawler/i, 'beetle'],
  [/harpy|stalker|wretch|lurker/i, 'winged'],
];
export function archetypeOf(kind) {
  for (const [re, a] of ARCHE_RULES) if (re.test(kind || '')) return a;
  return 'winged';
}

// What a creature kind tends to drop: a material (for crafting/selling) and a biased item type.
// This ties loot directly to the bestiary — wolves yield pelts (→ armor), serpents fangs (→ blades),
// wisps ichor (→ charms), trolls ore, beetles chitin (→ plate).
const LOOT_BY_ARCHETYPE = {
  quadruped: { material: 'pelt', itemKind: 'armor' },
  serpent: { material: 'fang', itemKind: 'weapon' },
  wisp: { material: 'ichor', itemKind: 'trinket' },
  troll: { material: 'ore', itemKind: 'weapon' },
  beetle: { material: 'chitin', itemKind: 'armor' },
  winged: { material: 'fang', itemKind: 'trinket' },
};
export function lootTableFor(kind) {
  return LOOT_BY_ARCHETYPE[archetypeOf(kind)] || { material: 'pelt', itemKind: 'armor' };
}

// Behaviour/locomotion traits inferred from a creature kind name.
//  - aquatic    : thrives in water, founders on land (river drake, tide eel…)
//  - amphibious : equally at home in water and on land (marsh/bog/serpent things)
//  - hostile    : attacks on sight; neutral kinds (grazers, skittish, spirits) only fight back when struck
export function creatureTraits(kind) {
  const k = (kind || '').toLowerCase();
  const aquatic = /drake|eel|leviath|naiad|tide|river/.test(k);
  const amphibious = !aquatic && /marsh|bog|mire|fen|serpent|leech|toad|frog/.test(k);
  const neutral = /stag|deer|elk|fawn|beetle|toad|wisp/.test(k); // grazers / skittish / wandering spirits
  return { aquatic, amphibious, hostile: !neutral };
}

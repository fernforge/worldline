// The arcane layer that sits on top of weapon combat. Four spell archetypes, each a distinct
// tactical tool, level-gated so casting is a real progression track alongside the attribute build.
// The MECHANICS (cost, cooldown, magnitude, scaling) live here so they stay balanced and testable;
// the spoken NAMES + flavor come from the world's grimoire (LLM-generated, cohesive with the World
// Bible) — but a cast never blocks on the model: it fires instantly with the default name and the
// generated one swaps in once it arrives.

export type SpellKind = 'bolt' | 'mend' | 'nova' | 'chain';

export interface SpellDef {
  id: SpellKind;
  slot: number;        // 1..4 → Digit hotkey
  defaultName: string; // shown until the grimoire's name arrives
  icon: string;
  minLevel: number;    // the art unlocks at this player level
  manaCost: number;
  cooldown: number;    // seconds between casts
  range: number;       // bolt/chain reach, or nova radius (world units); 0 = self
  offensive: boolean;  // true → magnitude is damage, false → magnitude is healing
  blurb: string;       // one-line description for the spellbook
}

// Ordered by the slot the player presses. Costs/cooldowns are tuned against weapon dps: a cast hits
// harder than a swing but mana + cooldown stop you spamming it, so spells are bursts, not a rotation.
export const SPELLS: SpellDef[] = [
  { id: 'bolt',  slot: 1, defaultName: 'Arc Bolt',    icon: '✦', minLevel: 1, manaCost: 12, cooldown: 0.8, range: 28, offensive: true,  blurb: 'A lance of force that streaks at the foe you face.' },
  { id: 'mend',  slot: 2, defaultName: 'Mend',        icon: '✚', minLevel: 3, manaCost: 22, cooldown: 6,   range: 0,  offensive: false, blurb: 'Knit your own wounds closed with a warm surge.' },
  { id: 'nova',  slot: 3, defaultName: 'Frost Nova',  icon: '❉', minLevel: 5, manaCost: 28, cooldown: 7,   range: 9,  offensive: true,  blurb: 'A ring of cold bursts from you, wounding and chilling all around.' },
  { id: 'chain', slot: 4, defaultName: 'Chain Spark', icon: '⚡', minLevel: 8, manaCost: 34, cooldown: 9,   range: 24, offensive: true,  blurb: 'Lightning that leaps between several nearby foes.' },
];

export function spellBySlot(slot: number): SpellDef | undefined { return SPELLS.find((s) => s.slot === slot); }
export function spellById(id: SpellKind): SpellDef | undefined { return SPELLS.find((s) => s.id === id); }

// Effect magnitude — damage for offensive spells, HP healed for mend — scaling with the caster's
// level AND their FOCUS attribute, so spells stay relevant deep into the game and a player who pours
// points into FOC becomes a genuine mage (where a pure warrior at baseline FOC casts only weakly).
// At baseline FOC (5) the focus term is zero, so non-casters get exactly the old level-only values.
export function spellMagnitude(id: SpellKind, level: number, focus = 5): number {
  const f = Math.max(0, focus - 5);        // invested focus beyond the level-1 baseline
  switch (id) {
    case 'bolt':  return 10 + level * 3 + Math.round(f * 1.5);  // FOC scales the nuke hardest
    case 'nova':  return 6 + level * 2 + Math.round(f * 1.0);   // AOE scales gentler (it multi-hits)
    case 'chain': return 8 + Math.round(level * 2.5 + f * 1.2); // hits up to CHAIN_TARGETS foes
    case 'mend':  return 24 + level * 6 + Math.round(f * 2.0);  // healing rewards a focus build most
  }
}

export const CHAIN_TARGETS = 4;   // chain spark arcs to at most this many enemies
export const NOVA_SLOW = 1.6;     // seconds a frost-nova'd enemy stays chilled (slowed)

// Max focus (mana) by level AND the FOCUS attribute — grows with both so a dedicated caster has a
// deeper pool to chain spells. At baseline FOC (5) the focus term is zero (old level-only values).
export function maxManaFor(level: number, focus = 5): number {
  return 40 + (level - 1) * 8 + Math.max(0, focus - 5) * 4; // L1/FOC5 = 40 … L10/FOC5 = 112
}

// Focus (mana) regenerated per second — a higher FOCUS attribute restores the pool faster, so a
// mage build casts more often. Baseline FOC (5) regenerates the original 5/sec.
export function focusRegenFor(focus = 5): number { return 5 + Math.max(0, focus - 5) * 0.3; }

// Which spells are usable at a given level (for UI + unlock notifications).
export function unlockedSpells(level: number): SpellDef[] { return SPELLS.filter((s) => level >= s.minLevel); }

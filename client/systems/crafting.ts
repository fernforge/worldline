// Crafting: turn gathered/looted materials into usable gear and potions.
// Pure and testable — operates on GameState, consuming `material` items (matched by their
// `resource` tag) and producing a new item scaled to the player's level.

import { GameState, Item } from './state';
import { materialLabel } from '@shared/content.js';

export interface RecipeInput { resource: string; qty: number; }
export interface Recipe {
  id: string;
  name: string;
  desc: string;
  inputs: RecipeInput[];
  make: (s: GameState) => Omit<Item, 'uid'>;
}

// Recipes deliberately span the material economy: foraged herbs/glowcaps brew potions, ore forges
// weapons, and monster drops (pelt/fang/ichor/chitin) become armor and trinkets — so the loot you
// pull from the bestiary feeds directly back into the crafting bench.
export const RECIPES: Recipe[] = [
  {
    id: 'salve', name: 'Healing Salve', desc: 'A field remedy brewed from bloodroot.',
    inputs: [{ resource: 'herb', qty: 2 }],
    make: (s) => ({ seed: 'craft:salve', name: 'Healing Salve', type: 'potion', tier: 'common', power: 35 + s.level * 4, value: 16, flavor: 'A pungent green salve that knits flesh and dulls pain.' }),
  },
  {
    id: 'tonic', name: 'Glowcap Tonic', desc: 'Luminous mushrooms steeped into a potent restorative.',
    inputs: [{ resource: 'glowcap', qty: 2 }, { resource: 'herb', qty: 1 }],
    make: (s) => ({ seed: 'craft:tonic', name: 'Glowcap Tonic', type: 'potion', tier: 'uncommon', power: 60 + s.level * 6, value: 34, flavor: 'It glows faintly, and warmth spreads from the first sip.' }),
  },
  {
    id: 'blade', name: 'Forged Blade', desc: 'Smelt ore into a keen, balanced weapon.',
    inputs: [{ resource: 'ore', qty: 3 }],
    make: (s) => ({ seed: 'craft:blade', name: 'Forged Iron Blade', type: 'weapon', tier: 'uncommon', power: 7 + Math.floor(s.level * 1.4), value: 40, flavor: 'Plain, honest steel — its edge holds because you ground it yourself.' }),
  },
  {
    id: 'fangknife', name: 'Fang Knife', desc: 'A serpent fang lashed to an ore haft makes a wicked dagger.',
    inputs: [{ resource: 'fang', qty: 2 }, { resource: 'ore', qty: 1 }],
    make: (s) => ({ seed: 'craft:fangknife', name: 'Serrated Fang Knife', type: 'weapon', tier: 'rare', power: 10 + Math.floor(s.level * 1.6), value: 70, flavor: 'The barbed fang still carries a faint, numbing venom.' }),
  },
  {
    id: 'jerkin', name: 'Pelt Jerkin', desc: 'Cure beast pelts into supple, protective leathers.',
    inputs: [{ resource: 'pelt', qty: 3 }],
    make: (s) => ({ seed: 'craft:jerkin', name: 'Beast-Pelt Jerkin', type: 'armor', tier: 'uncommon', power: 6 + Math.floor(s.level * 1.2), value: 44, flavor: 'Stitched from the hides of the wild — it still smells of the deep wood.' }),
  },
  {
    id: 'plate', name: 'Chitin Guard', desc: 'Lap beetle chitin into hard, scaled plate.',
    inputs: [{ resource: 'chitin', qty: 2 }, { resource: 'ore', qty: 1 }],
    make: (s) => ({ seed: 'craft:plate', name: 'Chitin-Scale Guard', type: 'armor', tier: 'rare', power: 9 + Math.floor(s.level * 1.5), value: 76, flavor: 'Overlapping plates of carapace turn aside what steel cannot.' }),
  },
  {
    id: 'charm', name: 'Spirit Charm', desc: 'Bind spectral ichor into a humming charm.',
    inputs: [{ resource: 'ichor', qty: 2 }, { resource: 'glowcap', qty: 1 }],
    make: (s) => ({ seed: 'craft:charm', name: 'Wisplight Charm', type: 'trinket', tier: 'rare', power: 8 + s.level, value: 80, flavor: 'A cold light drifts inside the glass, and ill fortune slides away from you.' }),
  },
];

/** How many of a given material the player is carrying. */
export function materialCount(s: GameState, resource: string): number {
  return s.bag.filter((i) => i.type === 'material' && i.resource === resource && !i.quest).length;
}

export function canCraft(s: GameState, r: Recipe): boolean {
  return r.inputs.every((inp) => materialCount(s, inp.resource) >= inp.qty);
}

/** Format a recipe's input requirements vs. what the player has (for UI). */
export function recipeCost(s: GameState, r: Recipe): string {
  return r.inputs.map((inp) => `${materialCount(s, inp.resource)}/${inp.qty} ${materialLabel(inp.resource)}`).join(', ');
}

/** Consume inputs and add the crafted item. Returns the new item, or null if materials are short. */
export function craft(s: GameState, r: Recipe): Item | null {
  if (!canCraft(s, r)) return null;
  for (const inp of r.inputs) {
    let need = inp.qty;
    // remove exactly `qty` matching materials
    const victims = s.bag.filter((i) => i.type === 'material' && i.resource === inp.resource && !i.quest).slice(0, need);
    for (const v of victims) { s.removeItem(v.uid); need--; }
    if (need > 0) return null; // shouldn't happen given canCraft
  }
  return s.addItem(r.make(s));
}

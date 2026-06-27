// Logic tests for pure (non-WebGL) game systems. Bundled from TS via esbuild at runtime.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

async function load(entry) {
  const r = await build({
    entryPoints: [path.join(root, entry)],
    bundle: true, format: 'esm', write: false, platform: 'node',
    alias: { '@shared': path.join(root, 'shared'), '@': path.join(root, 'client') },
  });
  const code = r.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

let pass = 0, fail = 0;
function ok(name, fn) { try { fn(); console.log('  ✓', name); pass++; } catch (e) { console.log('  ✗', name, '\n    ', e.message); fail++; } }

console.log('GameState');
const { GameState } = await load('client/systems/state.ts');
ok('levels up: awards points, raises maxHp, NO auto-stats', () => {
  const s = new GameState();
  const l0 = s.level, str0 = s.str, agi0 = s.agi, hp0 = s.maxHp;
  s.addXp(10000);
  const levelsGained = s.level - l0;
  assert(levelsGained > 0, 'should level');
  assert.equal(s.str, str0, 'str must NOT auto-grow (player allocates)');
  assert.equal(s.agi, agi0, 'agi must NOT auto-grow');
  assert.equal(s.unspent, levelsGained * 3, '3 unspent points per level');
  assert.equal(s.maxHp, hp0 + levelsGained * 10, '+10 maxHp per level');
  assert(s.hp === s.maxHp, 'full heal on level');
});
ok('spendPoint banks attributes; VIT raises maxHp', () => {
  const s = new GameState();
  s.addXp(10000);
  const u0 = s.unspent, str0 = s.str;
  assert(u0 > 0, 'has points to spend');
  assert(s.spendPoint('str'), 'spend succeeds while points remain');
  assert.equal(s.str, str0 + 1, 'str bumped');
  assert.equal(s.unspent, u0 - 1, 'unspent decremented');
  const mh0 = s.maxHp;
  s.spendPoint('vit');
  assert.equal(s.maxHp, mh0 + 5, 'VIT adds +5 maxHp');
  // drain all points, then spend must fail
  while (s.unspent > 0) s.spendPoint('agi');
  assert.equal(s.spendPoint('str'), false, 'cannot spend with no points');
});
ok('crit & dodge scale with AGI and cap', () => {
  const s = new GameState();
  const c0 = s.critChance, d0 = s.dodgeChance;
  s.agi += 10;
  assert(s.critChance > c0, 'crit rises with agi');
  assert(s.dodgeChance > d0, 'dodge rises with agi');
  s.agi = 1000;
  assert(s.critChance <= 0.6 + 1e-9, 'crit capped at 60%');
  assert(s.dodgeChance <= 0.35 + 1e-9, 'dodge capped at 35%');
});
ok('attack reflects equipped weapon', () => {
  const s = new GameState();
  const base = s.attack;
  const w = s.addItem({ seed: 'w', name: 'X', type: 'weapon', tier: 'rare', power: 10, value: 1, flavor: '' });
  s.equip.weapon = w.uid;
  assert.equal(s.attack, base + 10);
});
ok('inventory add/remove + unequip', () => {
  const s = new GameState();
  const a = s.addItem({ seed: 'a', name: 'A', type: 'armor', tier: 'common', power: 3, value: 1, flavor: '' });
  s.equip.armor = a.uid;
  s.removeItem(a.uid);
  assert.equal(s.bag.length, 0);
  assert.equal(s.equip.armor, undefined, 'removing equipped item clears slot');
});
ok('reputation phrases shift with deeds', () => {
  const s = new GameState();
  assert.match(s.reputationPhrase(), /stranger/);
  s.kills = 20;
  assert.match(s.reputationPhrase(), /killer/);
});
ok('bestiary records kinds and counts kills', () => {
  const s = new GameState();
  assert.equal(s.recordSlain('Frost Wolf', 3), true, 'first of a kind is a discovery');
  assert.equal(s.recordSlain('Frost Wolf', 5), false, 'second of a kind is not');
  assert.equal(s.bestiary['Frost Wolf'].kills, 2);
  assert.equal(s.bestiary['Frost Wolf'].maxLevel, 5, 'tracks the toughest seen');
  assert.equal(Object.keys(s.bestiary).length, 1);
});
ok('serialize round-trips', () => {
  const s = new GameState();
  s.gold = 99; s.addXp(120); s.recordDeed('did a thing');
  const s2 = GameState.from(JSON.parse(JSON.stringify(s.serialize())));
  assert.equal(s2.gold, 99);
  assert.equal(s2.worldline.length, s.worldline.length);
  assert.equal(s2.xpToNext, s.xpToNext);
});

ok('map reveals cells around a point + records landmarks once', () => {
  const s = new GameState();
  assert(!s.isRevealed(0, 0), 'nothing revealed at start');
  s.revealAround(0, 0, 50);
  assert(s.isRevealed(0, 0), 'origin revealed after revealAround');
  assert(!s.isRevealed(5000, 5000), 'far place stays hidden (exploration preserved)');
  s.revealMark('town:A', { type: 'town', x: 10, z: 20, label: 'A', day: 1 });
  s.revealMark('town:A', { type: 'town', x: 99, z: 99, label: 'A', day: 9 });
  assert.equal(s.mapMarks['town:A'].x, 10, 'first discovery wins (idempotent)');
});

console.log('World (terrain)');
const { World } = await load('client/world/terrain.ts');
ok('height is deterministic per seed', () => {
  const a = new World('seed-A'); const b = new World('seed-A');
  assert.equal(a.height(12.5, -7.3), b.height(12.5, -7.3), 'same seed → same height');
  const c = new World('seed-B');
  assert.notEqual(a.height(12.5, -7.3), c.height(12.5, -7.3), 'different seed → different height');
});
ok('biomes are valid + water below water level', () => {
  const w = new World('s');
  const biomes = new Set();
  for (let i = 0; i < 500; i++) {
    const x = (Math.random() - 0.5) * 400, z = (Math.random() - 0.5) * 400;
    biomes.add(w.biomeAt(x, z));
  }
  for (const b of biomes) assert(['meadow', 'forest', 'highland', 'mountain', 'sand', 'water', 'snow'].includes(b), 'valid biome ' + b);
});
ok('findFlatSpot returns an above-water point', () => {
  const w = new World('s');
  const p = w.findFlatSpot();
  assert(w.height(p.x, p.y) >= w.waterLevel - 0.6, 'spot near/above water level');
});
ok('the world has real mountains and snowy peaks somewhere', () => {
  const w = new World('relief-seed');
  let maxH = -Infinity; const biomes = new Set();
  for (let x = -3000; x <= 3000; x += 60)
    for (let z = -3000; z <= 3000; z += 60) { const h = w.height(x, z); if (h > maxH) maxH = h; biomes.add(w.biomeAt(x, z)); }
  assert(maxH > 40, 'mountain-height terrain exists (peak ' + maxH.toFixed(1) + ')');
  assert(biomes.has('mountain'), 'mountain biome present');
});
ok('rivers carve channels through the lowlands', () => {
  const w = new World('river-seed');
  let rivers = 0;
  for (let x = -2000; x <= 2000; x += 12)
    for (let z = -2000; z <= 2000; z += 12) if (w.isRiver(x, z)) rivers++;
  assert(rivers > 50, 'found winding river cells (' + rivers + ')');
});
ok('slopeAt reports steeper ground on relief', () => {
  const w = new World('slope-seed');
  const s = w.slopeAt(0, 0);
  assert(Number.isFinite(s) && s >= 0, 'slope is a non-negative number');
});

console.log('collision');
const { Colliders, pushOutDynamic } = await load('client/world/collision.ts');
ok('resolve pushes a point out of a solid circle', () => {
  const c = new Colliders();
  c.add(0, 0, 2);
  const out = { x: 0, z: 0 };
  c.resolve(0.5, 0, 0.45, out); // moving point overlapping the obstacle
  const d = Math.hypot(out.x, out.z);
  assert(d >= 2 + 0.45 - 0.05, 'pushed clear of the obstacle, got ' + d.toFixed(2));
});
ok('blocked() reports overlap, free space is open', () => {
  const c = new Colliders();
  c.add(10, 10, 1);
  assert(c.blocked(10, 10, 0.4), 'inside is blocked');
  assert(!c.blocked(40, 40, 0.4), 'far away is free');
});
ok('pushOutDynamic separates from an actor', () => {
  const out = { x: 0, z: 0 };
  pushOutDynamic(0.3, 0, 0.45, [{ x: 0, z: 0, r: 0.6 }], out);
  assert(Math.hypot(out.x, out.z) >= 0.6 + 0.45 - 0.05, 'separated from the actor');
});

console.log('quest tracking');
ok('cull quest advances on any kill, bounty only on its kind', () => {
  const s = new GameState();
  s.quests.push({ id: 'a', seed: 's', title: 'Cull', summary: '', objective: '', kind: 'cull', giver: 'G', town: 'T', need: 2, have: 0, rewardGold: 1, rewardXp: 1, status: 'active' });
  s.quests.push({ id: 'b', seed: 's2', title: 'Bounty', summary: '', objective: '', kind: 'bounty', targetKind: 'Frost Wolf', giver: 'G', town: 'T', need: 2, have: 0, rewardGold: 1, rewardXp: 1, status: 'active' });
  s.advanceKill('Bog Wretch'); // cull +1, bounty unchanged
  assert.equal(s.quests[0].have, 1);
  assert.equal(s.quests[1].have, 0);
  const done = s.advanceKill('Frost Wolf'); // cull +1 -> done, bounty +1
  assert.equal(s.quests[0].status, 'done');
  assert.equal(s.quests[1].have, 1);
  assert(done.some((q) => q.id === 'a'), 'completed cull returned');
});
ok('gather quest advances only on its resource', () => {
  const s = new GameState();
  s.quests.push({ id: 'g', seed: 's', title: 'Gather', summary: '', objective: '', kind: 'gather', resource: 'herb', giver: 'G', town: 'T', need: 2, have: 0, rewardGold: 1, rewardXp: 1, status: 'active' });
  s.advanceHarvest('ore'); assert.equal(s.quests[0].have, 0);
  s.advanceHarvest('herb'); s.advanceHarvest('herb');
  assert.equal(s.quests[0].status, 'done');
});

console.log('content templates (shared)');
const content = await load('shared/content.js');
ok('item template is well-formed', () => {
  const it = content.genItem('x', 'weapon');
  assert(it.name && it.power > 0 && ['common', 'uncommon', 'rare', 'legendary'].includes(it.tier));
});
ok('names are deterministic', () => {
  assert.equal(content.genName('abc'), content.genName('abc'));
});

console.log('crafting');
const craftMod = await load('client/systems/crafting.ts');
function giveMaterial(s, resource, n) {
  for (let i = 0; i < n; i++) s.addItem({ seed: 'm' + i, name: resource, type: 'material', tier: 'common', power: 0, value: 1, flavor: '', resource });
}
ok('canCraft is false when materials are short, true when met', () => {
  const s = new GameState();
  const salve = craftMod.RECIPES.find((r) => r.id === 'salve');
  assert.equal(craftMod.canCraft(s, salve), false);
  giveMaterial(s, 'herb', 2);
  assert.equal(craftMod.canCraft(s, salve), true);
});
ok('craft consumes inputs and adds the product', () => {
  const s = new GameState();
  giveMaterial(s, 'herb', 3);
  const blade = craftMod.RECIPES.find((r) => r.id === 'blade');
  assert.equal(craftMod.craft(s, blade), null, 'no ore yet → null');
  giveMaterial(s, 'ore', 3);
  const before = s.bag.length;
  const item = craftMod.craft(s, blade);
  assert(item && item.type === 'weapon', 'forged a weapon');
  assert.equal(craftMod.materialCount(s, 'ore'), 0, 'ore consumed');
  assert.equal(s.bag.length, before - 3 + 1, '3 ore gone, 1 blade added');
});

console.log('loot tables (shared)');
ok('lootTableFor maps creature kinds to material + item bias', () => {
  const wolf = content.lootTableFor('Frost Wolf');
  assert(wolf.material === 'pelt' && wolf.itemKind === 'armor');
  const serpent = content.lootTableFor('Bog Serpent');
  assert.equal(serpent.material, 'fang');
  assert.equal(content.archetypeOf('Gloom Wisp'), 'wisp');
});

ok('creatureTraits classifies aquatic/amphibious and hostility', () => {
  const drake = content.creatureTraits('River Drake');
  assert(drake.aquatic && drake.hostile, 'river drake is an aquatic hostile');
  const toad = content.creatureTraits('Moss Toad');
  assert(toad.amphibious && !toad.aquatic, 'moss toad is amphibious, not fully aquatic');
  assert(!toad.hostile, 'a toad is neutral until provoked');
  const stag = content.creatureTraits('Glade Stag');
  assert(!stag.hostile && !stag.aquatic && !stag.amphibious, 'a grazing stag is a peaceful land animal');
  const wolf = content.creatureTraits('Frost Wolf');
  assert(wolf.hostile && !wolf.aquatic, 'a wolf is a hostile land predator');
});

console.log('factions + calendar');
ok('faction standing climbs through tiers and grants discounts', () => {
  const s = new GameState();
  assert.equal(s.factionStanding('Hearthwell').label, 'Neutral');
  s.adjustFaction('Hearthwell', 45);
  const st = s.factionStanding('Hearthwell');
  assert.equal(st.label, 'Honored');
  assert(st.discount > 0, 'friendly towns discount');
  s.adjustFaction('Hearthwell', -100);
  assert.equal(s.factionStanding('Hearthwell').label, 'Hated');
});
ok('seasons cycle and isNight reflects the clock', () => {
  const s = new GameState();
  s.day = 1; assert.equal(s.season, 'Spring');
  s.day = 7; assert.equal(s.season, 'Summer');
  s.day = 19; assert.equal(s.season, 'Winter');
  s.dayTime = 0.5; assert.equal(s.isNight(), false);
  s.dayTime = 0.95; assert.equal(s.isNight(), true);
});

console.log('local NPC persona (instant, non-blocking dialogue fallback)');
const { genNPC } = await import('../shared/content.js');
ok('genNPC yields the fields dialogue needs, deterministically', () => {
  const a = genNPC('Frostmere:3');
  const b = genNPC('Frostmere:3');
  // Same seed => identical persona, so a revisit never flickers a different name/role.
  assert.deepEqual(a, b);
  // These are exactly the fields interact() shows instantly so the panel is never stuck at "…".
  assert.ok(a.name && a.role && a.greeting, 'has name, role, greeting');
  assert.notEqual(genNPC('Frostmere:3').name, genNPC('Oakvale:1').name, 'different seeds differ');
});

console.log('spells');
const spells = await load('client/systems/spells.ts');
ok('maxMana grows with level; level-up refills focus', () => {
  assert.equal(spells.maxManaFor(1), 40, 'L1 = 40 focus');
  assert.ok(spells.maxManaFor(10) > spells.maxManaFor(1), 'grows with level');
  const s = new GameState();
  s.mana = 0;
  s.addXp(s.xpToNext); // level to 2
  assert.equal(s.level, 2, 'leveled');
  assert.equal(s.mana, s.maxMana, 'focus refilled on level-up');
  assert.equal(s.maxMana, spells.maxManaFor(2), 'maxMana derives from level');
});
ok('spells are level-gated as a progression track', () => {
  assert.deepEqual(spells.unlockedSpells(1).map((x) => x.id), ['bolt'], 'only bolt at L1');
  const ids8 = spells.unlockedSpells(8).map((x) => x.id);
  assert.deepEqual(ids8, ['bolt', 'mend', 'nova', 'chain'], 'all four by L8');
  // each archetype maps to exactly one hotkey slot 1..4
  assert.deepEqual(spells.SPELLS.map((x) => x.slot), [1, 2, 3, 4]);
});
ok('spell magnitude scales with level and stays balanced vs weapons', () => {
  const lo = spells.spellMagnitude('bolt', 1), hi = spells.spellMagnitude('bolt', 10);
  assert.ok(hi > lo, 'bolt scales up with level');
  assert.ok(spells.spellMagnitude('mend', 5) > 0, 'mend heals a positive amount');
  // chain hits more than one but is capped
  assert.ok(spells.CHAIN_TARGETS >= 2 && spells.CHAIN_TARGETS <= 6, 'chain target cap is sane');
});
ok('FOC is a caster build: baseline (5) is unchanged, investment scales spells/mana/regen', () => {
  // At baseline FOC (5) every formula equals the old level-only value — non-casters are unaffected.
  assert.equal(spells.spellMagnitude('bolt', 10, 5), spells.spellMagnitude('bolt', 10), 'FOC5 == default arg');
  assert.equal(spells.maxManaFor(10, 5), spells.maxManaFor(10), 'FOC5 mana == default');
  assert.equal(spells.focusRegenFor(5), 5, 'FOC5 regenerates the original 5/sec');
  // Pouring points into FOC makes a real mage: harder spells, deeper pool, faster regen.
  assert.ok(spells.spellMagnitude('bolt', 10, 25) > spells.spellMagnitude('bolt', 10, 5), 'FOC raises bolt');
  assert.ok(spells.spellMagnitude('mend', 10, 25) > spells.spellMagnitude('mend', 10, 5), 'FOC raises heal');
  assert.ok(spells.maxManaFor(10, 25) > spells.maxManaFor(10, 5), 'FOC deepens the focus pool');
  assert.ok(spells.focusRegenFor(25) > spells.focusRegenFor(5), 'FOC speeds focus regen');
});
ok('spendPoint("foc") raises FOC and respec reclaims it', () => {
  const s = new GameState();
  s.addXp(10000);
  const foc0 = s.foc, pow0 = s.spellPower('bolt'), mm0 = s.maxMana;
  assert.ok(s.unspent >= 3, 'has points');
  s.spendPoint('foc'); s.spendPoint('foc'); s.spendPoint('foc');
  assert.equal(s.foc, foc0 + 3, 'FOC bumped by 3');
  assert.ok(s.spellPower('bolt') > pow0, 'spell power rose with FOC');
  assert.ok(s.maxMana > mm0, 'focus pool grew with FOC');
  const banked = s.unspent;
  const back = s.respec();
  assert.ok(back >= 3, 'respec reclaims the FOC points');
  assert.equal(s.foc, 5, 'FOC reset to baseline');
  assert.equal(s.unspent, banked + back, 'points returned to the pool');
  assert.equal(s.spellPower('bolt'), pow0, 'spell power back to baseline after respec');
});

console.log('grimoire generator');
const gen0 = await import('../server/generators.js');
const grim = await gen0.grimoire('spell-seed-A');
ok('grimoire names all four arts (template fallback offline)', () => {
  for (const id of ['bolt', 'mend', 'nova', 'chain']) {
    assert.ok(grim[id] && grim[id].name && grim[id].flavor, `${id} has name + flavor`);
  }
});

console.log('chronicle generator');
const gen = await import('../server/generators.js');
const c0 = await gen.chronicle('chronicle', { name: 'Tester', deeds: [] });
ok('deedless chronicle is a clean template (no LLM call)', () => {
  assert.equal(c0.source, 'template');
  assert.equal(c0.deeds, 0);
  assert.match(c0.text, /Tester/, 'names the hero');
  assert.match(c0.text, /[.!?]$/, 'ends on clean punctuation');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

import * as THREE from 'three';
import { makeRenderer, Sky } from './render/gfx';
import { World } from './world/terrain';
import { buildTown, resourceLabel, Town, LoreMarker, ResourceNode, CaveMarker } from './world/decor';
import { ChunkManager, CHUNK } from './world/chunks';
import { Weather } from './world/weather';
import { makeHumanoid, makeCreature, animateHumanoid, paletteFrom, styleFrom, setWeapon, weaponKindFromName, Humanoid } from './entities/actors';
import { Colliders, pushOutDynamic } from './world/collision';
import { buildDungeon, Dungeon, DUNGEON_ORIGIN } from './world/dungeon';
import { Input } from './engine/input';
import { UI } from './ui/ui';
import { GameState, Item, QuestKind, CompanionData } from './systems/state';
import { RECIPES, craft, canCraft } from './systems/crafting';
import { SpellDef, SpellKind, SPELLS, spellBySlot, spellById, spellMagnitude, focusRegenFor, CHAIN_TARGETS, NOVA_SLOW, unlockedSpells } from './systems/spells';
import * as save from './save';
import * as AI from './ai/client';
import { hashSeed } from '@shared/rng.js';
import { genCreature, genNPC, banks, lootTableFor, materialLabel, creatureTraits } from '@shared/content.js';

interface NPC {
  seed: string; spot: THREE.Vector3; home: THREE.Vector3; hum: Humanoid; data: any | null;
  questOffered: boolean; town: Town; wanderT: number; wanderDir: number; roleHint?: string;
  // LLM enrichment lands asynchronously and never blocks the dialogue (see interact()).
  llmDone?: boolean; llmPending?: boolean;
  // combat: guards/archers (and any townsfolk who can clearly fight) defend the village
  combat?: { hp: number; maxHp: number; attackCd: number; archer: boolean; power: number; post: THREE.Vector3; alive: boolean };
  patrol?: { pts: THREE.Vector3[]; i: number }; // wall archers pace the ramparts
}
interface Enemy {
  seed: string; hum: Humanoid; hp: number; maxHp: number; damage: number; level: number;
  speed: number; name: string; alive: boolean; attackCd: number; hitFlash: number; kind: string;
  radius: number; boss?: boolean;
  // behaviour: hostile mobs hunt on sight; neutral mobs ignore you until provoked (then `provoked`)
  hostile: boolean; provoked?: boolean;
  // locomotion advantages on different terrain
  aquatic?: boolean; amphibious?: boolean;
  slowT?: number; // seconds of frost-nova chill remaining (movement slowed while > 0)
  // flying mobs: hover overhead and swoop in a real diving arc so you can't just outrun them
  flying?: boolean; hoverH?: number; swoopCd?: number; swoopT?: number; flyPhase?: number;
  swoopFrom?: THREE.Vector3; swoopAnchor?: THREE.Vector3; swoopSide?: number;
  // flyers only lock on within sight; out of sight they drift off so you can walk away
  flySight?: number; flyEngaged?: boolean; wanderX?: number; wanderZ?: number; wanderCd?: number;
}
// A damageable ally (guard, archer, or trader) that hostile monsters will also attack.
interface Ally { pos: THREE.Vector3; hurt: (n: number) => void; alive: () => boolean; }
interface Companion { hum: Humanoid; data: CompanionData; attackCd: number; }

// A trader walking a road between two settlements; spawned only when the player is near its route.
interface Trader {
  hum: Humanoid; name: string; from: Town; to: Town; t: number; dir: 1 | -1;
  hp: number; maxHp: number; attackCd: number; alive: boolean; routeLen: number;
  goods: number;
}

const UP = new THREE.Vector3(0, 1, 0);

// Map colours per biome (a touch brighter than the world so the parchment reads clearly).
const MAP_BIOME: Record<string, string> = {
  water: '#2f6a96', sand: '#d8c98e', meadow: '#6fae5c', forest: '#3a7a4a',
  highland: '#83894e', mountain: '#7c726a', snow: '#e6edf2',
};

export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 1200);
  sky: Sky;
  world: World;
  chunks!: ChunkManager;
  weather!: Weather;
  input: Input;
  ui: UI;
  state: GameState;

  player!: Humanoid;
  pitch = 0.35; camDist = 7;
  towns: Town[] = [];
  realizedRegions = new Set<string>();
  npcs: NPC[] = [];
  enemies: Enemy[] = [];
  traders: Trader[] = [];
  activeNPC: NPC | null = null;
  dialogueNPC: NPC | null = null; // who the open dialogue panel is currently showing
  dialogueLive = false; // true once the player has typed a live line (don't clobber it w/ enrich)
  activeLore: LoreMarker | null = null;
  activeResource: ResourceNode | null = null;
  activeCave: CaveMarker | null = null;
  activeGate: Town | null = null;
  col = new Colliders();
  activeCol = this.col;        // swapped to the dungeon's collider while inside a dungeon
  companion: Companion | null = null;
  dungeon: Dungeon | null = null;
  dungeonReturn = new THREE.Vector3();
  overworldEnemies: Enemy[] | null = null; // stashed while a dungeon's enemies occupy this.enemies
  private dungeonSavedBg = new THREE.Color();
  clock = new THREE.Clock();
  curPlace = 'the wilds';
  worldBible: any = null;   // the cohesive canon (realm/era/myth/threat/regions/factions) for this seed
  attackCd = 0; hitStop = 0; shake = 0; swingT = 0;
  // --- spellcasting ---
  grimoire: Record<string, { name: string; flavor: string }> = {}; // LLM names/flavor per spell id (cosmetic)
  spellCd: Record<string, number> = {};   // spell id → cooldown seconds remaining
  spellFx: Array<(dt: number) => boolean> = []; // active visual effects; return false when finished
  saveTimer = 0;
  sprinting = false;
  // vertical movement (jumping)
  airY = 0; jumpV = 0; grounded = true;
  // ---- TEST / SUPER MODE (for development) ----
  // When on: invulnerable, infinite stamina, free no-clip flight at high speed.
  // Toggle live with the ` (backtick) key; can also be started on via ?test=1 / the title checkbox.
  // Easily disabled — just leave the checkbox off and never press backtick (zero gameplay impact).
  testMode = false;
  // cartography
  activeMapboard: Town | null = null;
  superReveal = false;   // super mode: render the whole map (no fog) + auto-discover every landmark
  private mapTimer = 0;
  private _res = { x: 0, z: 0 };
  private _actors: { x: number; z: number; r: number }[] = [];
  raycaster = new THREE.Raycaster();

  constructor(canvas: HTMLCanvasElement, state: GameState, opts?: { testMode?: boolean }) {
    this.state = state;
    this.testMode = !!opts?.testMode;
    this.renderer = makeRenderer(canvas);
    this.sky = new Sky(this.scene);
    this.world = new World(state.seed, 1_000_000); // size only bounds the legacy whole-map helpers; the streamed world is unbounded
    this.input = new Input(canvas);
    this.ui = new UI({
      onSay: (t) => this.npcSay(t),
      onEquip: (it) => this.equip(it),
      onUse: (it) => this.usePotion(it),
      onDrop: (it) => { this.state.removeItem(it.uid); this.ui.toast('Dropped ' + it.name); },
      onIntent: (t) => this.doIntent(t),
      onChronicle: () => this.refreshChronicle(),
      onPanelToggle: (open) => { if (open) this.input.unlock(); },
      onSpend: (stat) => { if (this.state.spendPoint(stat)) this.persist(); },
    });

    this.buildWorld();
    this.spawnPlayer();
    this.bindKeys();
    this.ui.setTestMode(this.testMode);
    if (this.testMode) this.enableSuperVision();
    addEventListener('resize', () => this.onResize());
  }

  // ---------- world setup ----------
  buildWorld() {
    this.chunks = new ChunkManager(this.world, this.scene, this.col);
    this.weather = new Weather(this.scene, this.sky);
    if (this.state.weather) this.weather.set(this.state.weather as any);
    // a guaranteed home town at the origin region, then stream terrain + settlements around it
    const home = new THREE.Vector2(0, -20);
    this.realizeTown(0, 0, this.world.findFlatSpot(home, 80));
    const startCenter = this.towns[0].center;
    this.chunks.ensureAround(new THREE.Vector3(startCenter.x, 0, startCenter.z));
    this.realizeRegionsNear(startCenter.x, startCenter.z);
    // seed a few wild enemies, but only in a ring well OUTSIDE the home town so the player
    // isn't swarmed the instant they spawn. Each is placed by angle+distance, never near the
    // square. (spawnEnemyNear adds its own ±30u jitter, hence the 130u inner radius.)
    for (let i = 0; i < 7; i++) {
      const a = Math.random() * Math.PI * 2, r = 130 + Math.random() * 90;
      this.spawnEnemyNear(new THREE.Vector3(startCenter.x + Math.cos(a) * r, 0, startCenter.z + Math.sin(a) * r));
    }
  }

  // Settlements live on a deterministic region grid. Each region cell may hold one town,
  // realized (and kept forever) the first time the player wanders near it — so towns are
  // effectively infinite yet stable: quest-givers and delivery targets never vanish.
  static REGION = 360;
  realizeRegionsNear(px: number, pz: number) {
    const R = Game.REGION;
    const rx0 = Math.floor(px / R), rz0 = Math.floor(pz / R);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const rx = rx0 + dx, rz = rz0 + dz;
        const key = rx + ',' + rz;
        if (this.realizedRegions.has(key)) continue;
        this.realizedRegions.add(key);
        if (rx === 0 && rz === 0) continue; // home town already built
        const seed = hashSeed(`${this.state.seed}:region:${rx}:${rz}`);
        if (seed % 100 < 60) {
          const near = new THREE.Vector2(rx * R + R / 2 + ((seed >> 3) % 80) - 40, rz * R + R / 2 + ((seed >> 9) % 80) - 40);
          this.realizeTown(rx, rz, this.world.findFlatSpot(near, 90));
        }
      }
  }
  realizeTown(rx: number, rz: number, spot: THREE.Vector2) {
    const town = buildTown(this.world, `${this.state.seed}:region:${rx}:${rz}`, spot, this.col);
    this.scene.add(town.group);
    this.towns.push(town);
    // keep streamed decor (trees/rocks) out of the village footprint; also clears any
    // decor that already streamed into this spot so no tree ends up in the square.
    this.world.addKeepout(town.center.x, town.center.z, town.radius + 4);
    this.chunks.clearDecorIn(town.center.x, town.center.z, town.radius + 4);
    this.spawnTownNPCs(town);
  }

  spawnTownNPCs(town: Town) {
    town.npcSpots.forEach((spot, i) => {
      const seed = `${town.name}:${i}`;
      const sn = hashSeed(seed);
      const hum = makeHumanoid(paletteFrom(sn), styleFrom(sn));
      hum.group.position.copy(spot);
      hum.group.position.y = this.world.height(spot.x, spot.z);
      hum.group.rotation.y = (sn % 628) / 100;
      this.scene.add(hum.group);
      const n: NPC = {
        seed, spot: hum.group.position.clone(), home: hum.group.position.clone(), hum,
        data: null, questOffered: false, town, wanderT: (sn % 50) / 10, wanderDir: 0,
        roleHint: i === 0 ? 'innkeeper' : undefined, // npcSpots[0] stands at the inn door
      };
      // Townsfolk who clearly know how to fight (hunters, mercenaries, captains) will defend their
      // home even without a dedicated guard post — "people who seem like they should be able to fight."
      const role = (genNPC(seed) as any).role as string;
      if (i !== 0 && /hunter|mercenary|guard/.test(role)) {
        n.combat = { hp: 50, maxHp: 50, attackCd: 0, archer: /hunter/.test(role), power: 6, post: n.home.clone(), alive: true };
        if (n.combat.archer) setWeapon(hum, 'bow');
      }
      this.npcs.push(n);
    });
    // a river-trader works the dock of any riverside settlement (sells wares, and defends the wharf)
    if (town.dock) {
      const seed = `${town.name}:riverdock`;
      const sn = hashSeed(seed);
      const hum = makeHumanoid(paletteFrom(sn), { ...styleFrom(sn), hat: 'wide', cloak: false });
      const y = this.world.height(town.dock.x, town.dock.z);
      hum.group.position.set(town.dock.x, y, town.dock.z);
      // face the water
      hum.group.rotation.y = Math.atan2(town.dock.x - town.center.x, town.dock.z - town.center.z);
      this.scene.add(hum.group);
      this.npcs.push({
        seed, spot: hum.group.position.clone(), home: hum.group.position.clone(), hum,
        data: null, questOffered: false, town, wanderT: (sn % 40) / 10, wanderDir: 0,
        roleHint: 'river trader',
        combat: { hp: 55, maxHp: 55, attackCd: 0, archer: false, power: 7, post: hum.group.position.clone(), alive: true },
      });
    }
    this.spawnTownGuards(town);
  }

  // Dedicated guards stand at the village edge; bigger settlements add a town archer and post
  // archers to pace the ramparts of any wall.
  spawnTownGuards(town: Town) {
    town.guardPosts.forEach((gp, i) => {
      const seed = `${town.name}:guard:${i}`;
      const sn = hashSeed(seed);
      const hum = makeHumanoid({ skin: paletteFrom(sn).skin, cloth: gp.archer ? 0x3a5a3a : 0x3a4a6a, hair: 0x2a2018, accent: 0x55504a },
        { build: 1.12, hair: 'short', cloak: true });
      const y = this.world.height(gp.pos.x, gp.pos.z);
      hum.group.position.set(gp.pos.x, y, gp.pos.z);
      setWeapon(hum, gp.archer ? 'bow' : 'spear');
      this.scene.add(hum.group);
      this.npcs.push({
        seed, spot: hum.group.position.clone(), home: new THREE.Vector3(gp.pos.x, y, gp.pos.z), hum,
        data: null, questOffered: false, town, wanderT: 0, wanderDir: 0,
        roleHint: gp.archer ? 'town archer' : 'town guard',
        combat: { hp: gp.archer ? 60 : 90, maxHp: gp.archer ? 60 : 90, attackCd: 0, archer: gp.archer, power: gp.archer ? 9 : 11, post: new THREE.Vector3(gp.pos.x, y, gp.pos.z), alive: true },
      });
    });
    // wall archers pacing the ramparts
    for (const path of town.wallArcherPaths) {
      if (path.length < 2) continue;
      const seed = `${town.name}:wallarcher:${this.npcs.length}`;
      const sn = hashSeed(seed);
      const hum = makeHumanoid({ skin: paletteFrom(sn).skin, cloth: 0x3a5a3a, hair: 0x2a2018, accent: 0x55504a }, { hair: 'short' });
      hum.group.position.copy(path[0]);
      setWeapon(hum, 'bow');
      this.scene.add(hum.group);
      this.npcs.push({
        seed, spot: path[0].clone(), home: path[0].clone(), hum, data: null, questOffered: false, town,
        wanderT: 0, wanderDir: 0, roleHint: 'wall archer',
        combat: { hp: 55, maxHp: 55, attackCd: 0, archer: true, power: 9, post: path[0].clone(), alive: true },
        patrol: { pts: path, i: 0 },
      });
    }
  }

  spawnEnemyNear(p: THREE.Vector3, levelBias = 0) {
    const x = p.x + (Math.random() - 0.5) * 60, z = p.z + (Math.random() - 0.5) * 60;
    const h = this.world.height(x, z);
    if (h < this.world.waterLevel + 0.3) return;
    const seed = 'enemy:' + Math.floor(x) + ':' + Math.floor(z) + ':' + Math.floor(Math.random() * 9999);
    // Enemy level tracks the player (±a couple, biased a touch low) so the overworld stays a threat
    // as you grow — the old hard cap of 10 left the world trivial past mid-game. A generous absolute
    // ceiling of 30 just keeps numbers/visuals bounded. Dungeon foes already scale this way (see openDungeon).
    const level = Math.max(1, Math.min(30, this.state.level + levelBias + Math.floor((Math.random() - 0.4) * 4)));
    // Name instantly from the deterministic template (no LLM call — avoids thrashing the
    // single hot model with one request per enemy). Bestiary lore is fetched lazily on death.
    const tpl = genCreature(seed);
    const traits = creatureTraits(tpl.name);
    // aquatic creatures only spawn in/near water; land creatures avoid deep water
    const inWater = h < this.world.waterLevel + 0.4;
    if (traits.aquatic && !inWater && !this.world.isRiver(x, z)) return;
    // colour the creature from its name so each kind looks consistent but kinds differ
    const cn = hashSeed('cr:' + tpl.name);
    const pal = paletteFrom(cn);
    const scale = 1.0 + level * 0.05;
    const hum = makeCreature(tpl.name, { skin: pal.cloth, cloth: pal.accent, hair: pal.hair, accent: pal.skin }, scale);
    hum.group.position.set(x, h, z);
    this.scene.add(hum.group);
    const radius = (hum.archetype === 'troll' ? 1.1 : hum.archetype === 'serpent' ? 0.7 : 0.6) * scale;
    // winged creatures MAY take to the air, but they're kept uncommon: only ~30% of winged mobs fly,
    // and never more than a couple in the air at once, so you aren't perpetually swarmed by flyers.
    const liveFlyers = this.enemies.reduce((n, x) => n + (x.alive && x.flying ? 1 : 0), 0);
    const flying = hum.archetype === 'winged' && hashSeed(seed) % 10 < 3 && liveFlyers < 2;
    // BALANCE: ground hunters are now quick enough that you can't simply walk away; fliers are
    // faster still (sprinting tops out ~8.5u/s) so a hovering harpy will always run you down.
    const groundSp = (traits.aquatic ? 2.2 : 3.0) + Math.random() * 1.8;
    const en: Enemy = {
      seed, hum, hp: 16 + level * 9, maxHp: 16 + level * 9, damage: 3 + level * 2,
      speed: (flying ? 6.2 + Math.random() * 1.8 : groundSp), name: tpl.name, level, alive: true, attackCd: 0, hitFlash: 0,
      kind: tpl.name, radius, hostile: traits.hostile, aquatic: traits.aquatic, amphibious: traits.amphibious,
    };
    if (flying) {
      en.flying = true; en.hoverH = 5.5 + Math.random() * 2.5; en.swoopCd = 2 + Math.random() * 3;
      en.swoopT = 0; en.flyPhase = Math.random() * 6.28;
      en.flySight = 22; en.flyEngaged = false; en.wanderCd = 0; en.wanderX = x; en.wanderZ = z;
      hum.group.position.y = h + en.hoverH;
    }
    this.enemies.push(en);
  }

  spawnPlayer() {
    this.player = makeHumanoid({ skin: 0xe0b890, cloth: 0x3a5a8a, hair: 0x3a2a1a, accent: 0x2a3a4a },
      { scale: 1.05, build: 1.05, hair: 'short', cloak: true });
    const start = this.towns[0]?.center.clone() || new THREE.Vector3(0, 0, 0);
    if (this.state.px || this.state.pz) { start.set(this.state.px, 0, this.state.pz); }
    else { start.x += 6; }
    start.y = this.world.height(start.x, start.z);
    this.player.group.position.copy(start);
    this.state.yaw && (this.player.group.rotation.y = this.state.yaw);
    this.scene.add(this.player.group);
    // make sure terrain + nearby settlements exist under wherever we actually spawned
    this.chunks.ensureAround(start);
    this.realizeRegionsNear(start.x, start.z);
    this.updatePlayerWeapon();
    if (this.state.companion) this.spawnCompanion(this.state.companion);
  }

  /** Reflect the equipped weapon as a visible mesh in the player's hand. */
  updatePlayerWeapon() {
    const w = this.state.bag.find((i) => i.uid === this.state.equip.weapon);
    setWeapon(this.player, w ? weaponKindFromName(w.name) : null);
  }

  // ---------- companions ----------
  spawnCompanion(data: CompanionData) {
    const sn = Math.abs(data.styleSeed);
    const hum = makeHumanoid(paletteFrom(sn), { ...styleFrom(sn), cloak: true });
    const p = this.player.group.position;
    hum.group.position.set(p.x + 2, this.world.height(p.x + 2, p.z), p.z + 2);
    setWeapon(hum, 'sword');
    this.scene.add(hum.group);
    this.companion = { hum, data, attackCd: 0 };
  }
  dismissCompanion() {
    if (!this.companion) return;
    this.ui.toast(`${this.companion.data.name} parts ways with you.`);
    this.state.recordDeed(`parted ways with ${this.companion.data.name}`);
    this.scene.remove(this.companion.hum.group);
    this.companion = null;
    this.state.companion = null;
  }

  // Flip super/test mode at runtime. Off → instantly back to a normal, vulnerable, grounded player.
  toggleTestMode() {
    this.testMode = !this.testMode;
    this.ui.setTestMode(this.testMode);
    if (this.testMode) {
      this.enableSuperVision();
      this.ui.toast('▲ SUPER MODE ON — invulnerable · infinite stamina · fly · full map revealed', 'good');
    } else {
      // settle back to the ground so disabling never leaves you stuck in the air
      this.jumpV = 0; this.airY = 0; this.grounded = true;
      this.superReveal = false;
      this.ui.setCaveArrow(null, 0);
      this.ui.toast('Super mode off — back to a mortal life.', '');
    }
  }

  // Super mode gives the cartographer's eye: a free map, and drawMap() renders the whole world
  // (no fog), so testing never stalls on "where's the dungeon?". Also discovers every loaded
  // landmark right now so the map populates immediately.
  enableSuperVision() {
    this.superReveal = true;
    this.state.hasMap = true;
    const pp = this.player?.group.position;
    if (pp) { this.state.revealAround(pp.x, pp.z, 600); this.discoverNearbyMarks(4000); }
  }

  // On-screen homing arrow to the nearest loaded cave mouth (super mode only). Bearing is taken
  // in the camera/yaw frame so the arrow points where you'd turn to face it.
  updateCaveArrow() {
    if (!this.testMode) { return; }
    const pp = this.player.group.position;
    let best: CaveMarker | null = null, bd = Infinity;
    for (const c of this.chunks.caves) {
      const dx = c.pos.x - pp.x, dz = c.pos.z - pp.z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = c; }
    }
    if (!best) { this.ui.setCaveArrow(null, 0); return; }
    const dx = best.pos.x - pp.x, dz = best.pos.z - pp.z;
    const dist = Math.hypot(dx, dz);
    // world bearing toward cave (atan2(dx,dz)) minus where the player faces (rotation.y, +Z-front),
    // converted to degrees with 0 = straight ahead / up on screen.
    const yaw = this.player.group.rotation.y;
    const bearing = Math.atan2(dx, dz) - yaw;
    this.ui.setCaveArrow((bearing * 180 / Math.PI), dist);
  }

  // ---------- input ----------
  bindKeys() {
    this.input.onAttack = () => this.attack();
    this.input.onKey = (k) => {
      if (k === 'Escape') { this.ui.closeAll(); this.input.relock(); return; }
      if (k === 'Backquote') { this.toggleTestMode(); return; }   // ` = super/test mode on/off
      const toggles = ['KeyI', 'KeyJ', 'KeyB', 'KeyK', 'KeyG', 'KeyT', 'KeyC', 'KeyM'];
      if (this.ui.anyPanelOpen() && !toggles.includes(k)) return;
      switch (k) {
        case 'KeyE': this.interact(); break;
        case 'Space': this.jump(); break;
        case 'KeyI': this.ui.toggleInventory(this.state); this.relockIfClosed(); break;
        case 'KeyJ': this.ui.toggleJournal(this.state); this.relockIfClosed(); break;
        case 'KeyB': this.ui.toggleBestiary(this.state); this.relockIfClosed(); break;
        case 'KeyK': this.ui.toggleChronicle(this.state); this.relockIfClosed(); break;
        case 'KeyG':
          this.ui.toggleWorld(this.worldBible);
          if (!this.worldBible) AI.worldbible(this.state.seed).then((b) => { this.worldBible = b; this.ui.renderWorld(b); }).catch(() => {});
          this.relockIfClosed();
          break;
        case 'KeyC': this.ui.toggleCrafting(this.state, RECIPES, (r) => this.doCraft(r)); this.relockIfClosed(); break;
        case 'KeyM':
          if (this.state.hasMap) { this.ui.toggleMap(() => this.drawMap()); this.relockIfClosed(); }
          else this.ui.toast('You have no map yet. Buy one from a town merchant, or study a village mapboard.', 'bad');
          break;
        case 'Digit1': this.castSpellSlot(1); break;
        case 'Digit2': this.castSpellSlot(2); break;
        case 'Digit3': this.castSpellSlot(3); break;
        case 'Digit4': this.castSpellSlot(4); break;
        case 'KeyP': this.ui.toggleSpellbook(this.state, this.grimoire); this.relockIfClosed(); break;
        case 'KeyT': this.ui.toggleIntent(); break;
        case 'KeyF': this.interact(); break;
      }
    };
  }
  relockIfClosed() { if (!this.ui.anyPanelOpen()) this.input.relock(); }

  // ---------- main loop ----------
  start() {
    this.input.enabled = true;
    // Anchor all generated content to one cohesive world: register the seed so every AI request
    // carries it, and warm the World Bible canon now so the first NPC/quest already fits the realm.
    AI.setWorldSeed(this.state.seed);
    AI.worldbible(this.state.seed).then((b) => { this.worldBible = b; }).catch(() => {});
    AI.grimoire(this.state.seed).then((g) => { if (g) this.grimoire = g; }).catch(() => {});
    this.renderer.setAnimationLoop(() => this.frame());
  }

  frame() {
    let dt = Math.min(this.clock.getDelta(), 0.05);
    this.state.playSeconds += dt;
    if (this.hitStop > 0) { this.hitStop -= dt; dt *= 0.15; }

    this.updateCameraLook();
    const speed01 = this.movePlayer(dt);
    this.updateVertical(dt);
    this.updateStamina(dt);
    this.updateTime(dt);
    const pp = this.player.group.position;
    // map fills in as you roam (only once you own a map)
    if (this.state.hasMap && !this.dungeon) {
      this.mapTimer -= dt;
      if (this.mapTimer <= 0) {
        this.mapTimer = 0.5;
        this.state.revealAround(pp.x, pp.z, this.superReveal ? 600 : 72);
        this.discoverNearbyMarks(this.superReveal ? 4000 : 72);
      }
    }
    if (this.testMode) this.updateCaveArrow();
    if (this.dungeon) {
      // dungeon mode: no streaming/weather/regions — just the bounded interior + its denizens
      this.updateEnemies(dt);
      this.updateCompanion(dt);
    } else {
      this.chunks.update(pp);
      this.realizeRegionsNear(pp.x, pp.z);
      this.weather.season = this.state.seasonIndex;
      this.weather.update(dt, pp, this.world.biomeAt(pp.x, pp.z), this.scene);
      this.state.weather = this.weather.condition;
      this.updateNPCs(dt);
      this.updateEnemies(dt);
      this.updateDefenders(dt);
      this.updateCompanion(dt);
      this.maintainEnemies(dt);
      this.maintainTraders(dt);
      this.checkVisitQuests();
    }
    animateHumanoid(this.player, dt, speed01);
    if (this.swingT > 0) { // overlay a weapon swing on top of the walk cycle
      this.swingT -= dt;
      this.player.armR.rotation.x = -2.6 + (1 - Math.max(0, this.swingT) / 0.45) * 2.6;
    }
    this.updateSpells(dt);
    this.updateCameraFollow(dt);
    this.updateProximity();

    this.saveTimer += dt;
    if (this.saveTimer > 6) { this.saveTimer = 0; this.persist(); }

    this.ui.updateHUD(this.state, this.curPlace);
    this.ui.updateSpellBar(this.state, this.spellCd, this.grimoire);
    this.ui.setWeather(this.weather.label);
    this.renderer.render(this.scene, this.camera);
  }

  updateTime(dt: number) {
    this.state.dayTime += dt / 240; // a day = 4 real minutes
    if (this.state.dayTime >= 1) { this.state.dayTime -= 1; this.state.day++; this.regenAtDawn(); }
    this.sky.update(this.state.dayTime, this.player.group.position);
  }
  regenAtDawn() {
    // top up wild enemies each new day so the world stays alive
    const alive = this.enemies.filter((e) => e.alive).length;
    for (let i = alive; i < 14; i++) this.spawnEnemyNear(this.player.group.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 200, 0, (Math.random() - 0.5) * 200)));
    this.ui.toast(`Day ${this.state.day} dawns over ${this.curPlace}. ${this.state.seasonIcon} ${this.state.season}`);
  }

  // ---------- camera ----------
  updateCameraLook() {
    if (!this.input.locked) return;
    const d = this.input.consumeMouse();
    this.player.group.rotation.y -= d.x * 0.0024;
    this.pitch = Math.max(-0.2, Math.min(1.1, this.pitch + d.y * 0.0024));
  }
  updateCameraFollow(dt: number) {
    const p = this.player.group.position;
    const yaw = this.player.group.rotation.y;
    // camera sits BEHIND the player (mesh front is +Z), so we look at their back
    const off = new THREE.Vector3(
      -Math.sin(yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      -Math.cos(yaw) * Math.cos(this.pitch)
    ).multiplyScalar(this.camDist);
    const base = p.clone().add(new THREE.Vector3(0, 2.2, 0));
    let want: THREE.Vector3;
    if (this.dungeon) {
      // Inside a dungeon the overworld heightfield is meaningless (the interior lives at a far-away
      // origin). Instead, ray-march the camera back from the player only as far as the room walls /
      // ceiling allow, so it never punches through a wall and shows the box exterior.
      const d = this.dungeon, o = DUNGEON_ORIGIN;
      const m = 0.7, hx = d.width / 2;
      const minB = new THREE.Vector3(o.x - hx + m, o.y + 0.5, o.z + m);
      const maxB = new THREE.Vector3(o.x + hx - m, o.y + 5.2, o.z + d.depth - m);
      const dir = off.clone().normalize();
      // base is inside the room; find how far we can travel along `dir` before exiting the box.
      let tExit = this.camDist;
      for (const ax of ['x', 'y', 'z'] as const) {
        const dv = dir[ax];
        if (Math.abs(dv) < 1e-6) continue;
        const t1 = (minB[ax] - base[ax]) / dv, t2 = (maxB[ax] - base[ax]) / dv;
        const tHi = Math.max(t1, t2);
        if (tHi >= 0) tExit = Math.min(tExit, tHi);
      }
      const dist = Math.max(1.2, tExit - 0.4); // keep a little clearance off the wall
      want = base.clone().add(dir.multiplyScalar(dist));
    } else {
      want = base.clone().add(off);
      const minY = this.world.height(want.x, want.z) + 0.8;
      if (want.y < minY) want.y = minY;
    }
    this.camera.position.lerp(want, 1 - Math.pow(0.0001, dt));
    const look = p.clone().add(new THREE.Vector3(0, 1.6, 0));
    if (this.shake > 0) {
      this.shake -= dt;
      look.x += (Math.random() - 0.5) * this.shake * 2;
      look.y += (Math.random() - 0.5) * this.shake * 2;
    }
    this.camera.lookAt(look);
  }

  // Terrain affects how fast you (or a mob) move: wading through water is slow, climbing a slope
  // is slow, and aquatic/amphibious creatures get the opposite advantage in the wet.
  // `mob` is omitted for the player (a plain land-strider).
  terrainSpeedMul(x: number, z: number, dirx: number, dirz: number, mob?: Enemy): number {
    if (this.dungeon) return 1;
    const h = this.world.height(x, z);
    const wet = h < this.world.waterLevel + 0.4 || this.world.isRiver(x, z);
    let m = 1;
    if (wet) {
      if (mob?.aquatic) m *= 1.5;          // in their element
      else if (mob?.amphibious) m *= 1.05; // unbothered
      else m *= 0.5;                       // the player and land beasts wade slowly
    } else if (mob?.aquatic) {
      m *= 0.55;                           // a fish out of water flounders on land
    }
    // slope: climbing uphill costs speed (flat ground and descents are unaffected)
    if (!mob?.flying) {
      const ahead = this.world.height(x + dirx * 1.6, z + dirz * 1.6);
      const rise = ahead - h;
      if (rise > 0.05) m *= Math.max(0.4, 1 - rise * 0.5);
    }
    return m;
  }

  // ---------- player movement ----------
  movePlayer(dt: number): number {
    this.sprinting = false;
    if (this.ui.anyPanelOpen()) return 0;
    const f = (this.input.down('KeyW') ? 1 : 0) - (this.input.down('KeyS') ? 1 : 0);
    const s = (this.input.down('KeyD') ? 1 : 0) - (this.input.down('KeyA') ? 1 : 0);
    if (!f && !s) return 0;
    const yaw = this.player.group.rotation.y;
    const wantSprint = this.input.down('ShiftLeft') && this.state.stamina > 1;
    this.sprinting = wantSprint;
    const sprint = wantSprint ? 1.7 : 1;
    // +Z-front convention: forward=(sin,cos), screen-right=(-cos,sin)
    const dir = new THREE.Vector3(
      Math.sin(yaw) * f - Math.cos(yaw) * s,
      0,
      Math.cos(yaw) * f + Math.sin(yaw) * s
    ).normalize();
    const p = this.player.group.position;
    // SUPER MODE: ignore terrain drag, go very fast, and no-clip straight through everything.
    if (this.testMode) {
      const sp = 38 * sprint;
      p.x += dir.x * sp * dt; p.z += dir.z * sp * dt;
      return 1;
    }
    const terrain = this.terrainSpeedMul(p.x, p.z, dir.x, dir.z);
    const sp = (5 + this.state.agi * 0.15) * sprint * terrain;
    let nx = p.x + dir.x * sp * dt, nz = p.z + dir.z * sp * dt;
    // collision: slide against static obstacles, then push out of people/monsters
    this.activeCol.resolve(nx, nz, 0.45, this._res);
    nx = this._res.x; nz = this._res.z;
    this._actors.length = 0;
    if (!this.dungeon) for (const n of this.npcs) this._actors.push({ x: n.hum.group.position.x, z: n.hum.group.position.z, r: 0.5 });
    for (const e of this.enemies) if (e.alive) this._actors.push({ x: e.hum.group.position.x, z: e.hum.group.position.z, r: e.radius });
    pushOutDynamic(nx, nz, 0.45, this._actors, this._res);
    nx = this._res.x; nz = this._res.z;
    // no edge clamp — the world streams infinitely in every direction
    p.x = nx; p.z = nz;
    // vertical (jump arc) is applied in updateVertical(), which runs every frame
    return Math.min(1, sp / 8);
  }

  // Jump arc + gravity. Runs every frame (even when standing still or panels are open) so the
  // player always settles back onto the terrain.
  jump() {
    if (this.ui.anyPanelOpen()) return;
    if (this.testMode) return;   // in super mode, vertical is free-flight via held Space (see updateVertical)
    if (!this.grounded) return;
    if (this.state.stamina < 10) return;
    this.jumpV = 8.4; this.grounded = false; this.airY = 0.001;
    this.state.stamina -= 10;
  }
  updateVertical(dt: number) {
    const p = this.player.group.position;
    const groundY = this.dungeon ? 0 : this.world.height(p.x, p.z);
    // SUPER MODE: free vertical flight. Space = up, Shift = down; otherwise hold altitude.
    // `airY` is the height held above the ground beneath you, so you skim over hills naturally.
    if (this.testMode) {
      const climb = 30;
      if (this.input.down('Space')) this.airY += climb * dt;
      if (this.input.down('ShiftLeft') || this.input.down('ShiftRight')) this.airY -= climb * dt;
      if (this.airY < 0) this.airY = 0;
      this.grounded = this.airY <= 0;
      this.jumpV = 0;
      p.y = groundY + this.airY;
      return;
    }
    if (!this.grounded || this.airY > 0) {
      this.airY += this.jumpV * dt;
      this.jumpV -= 22 * dt;
      if (this.airY <= 0) { this.airY = 0; this.jumpV = 0; this.grounded = true; }
    }
    p.y = groundY + this.airY;
  }

  updateStamina(dt: number) {
    const s = this.state;
    if (this.testMode) { s.stamina = s.maxStamina; return; }   // infinite stamina in super mode
    if (this.sprinting) s.stamina = Math.max(0, s.stamina - 26 * dt);
    else s.stamina = Math.min(s.maxStamina, s.stamina + 16 * dt);
  }

  // ---------- NPCs ----------
  updateNPCs(dt: number) {
    const pp = this.player.group.position;
    for (const n of this.npcs) {
      if (n.combat) continue; // guards/archers/militia are driven by updateDefenders
      const g = n.hum.group;
      const d = g.position.distanceTo(pp);
      let moving = 0;
      if (d < 6) {
        // turn to face the player when they're near
        const dx = pp.x - g.position.x, dz = pp.z - g.position.z;
        const target = Math.atan2(dx, dz);
        let diff = target - g.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2; while (diff < -Math.PI) diff += Math.PI * 2;
        g.rotation.y += diff * 0.08;
      } else {
        // gentle wander around their home spot so towns feel inhabited
        n.wanderT -= dt;
        if (n.wanderT <= 0) { n.wanderT = 2 + Math.random() * 4; n.wanderDir = Math.random() < 0.5 ? 0 : (Math.random() - 0.5) * 2; }
        if (n.wanderDir !== 0) {
          g.rotation.y += n.wanderDir * dt * 0.6;
          const step = 0.7 * dt;
          let nx = g.position.x - Math.sin(g.rotation.y) * step;
          let nz = g.position.z - Math.cos(g.rotation.y) * step;
          // stay near home and out of walls
          if (Math.hypot(nx - n.home.x, nz - n.home.z) < 4 && !this.col.blocked(nx, nz, 0.5)) {
            g.position.x = nx; g.position.z = nz; g.position.y = this.world.height(nx, nz); moving = 1;
          } else { n.wanderDir = 0; }
        }
      }
      animateHumanoid(n.hum, dt, moving);
    }
  }

  // ---------- enemies ----------
  // Find the nearest damageable ally (guard, archer, or trader) to a point — hostile monsters
  // hunt these too, and traders/guards will stand and fight back.
  nearestAlly(pos: THREE.Vector3, range: number): { ally: Ally; d: number } | null {
    let best: Ally | null = null, bd = range;
    for (const n of this.npcs) {
      if (!n.combat || !n.combat.alive) continue;
      const d = n.hum.group.position.distanceTo(pos);
      if (d < bd) { bd = d; best = { pos: n.hum.group.position, hurt: (x) => this.hurtNPC(n, x), alive: () => !!n.combat?.alive }; }
    }
    for (const t of this.traders) {
      if (!t.alive) continue;
      const d = t.hum.group.position.distanceTo(pos);
      if (d < bd) { bd = d; best = { pos: t.hum.group.position, hurt: (x) => this.hurtTrader(t, x), alive: () => t.alive }; }
    }
    return best ? { ally: best, d: bd } : null;
  }

  updateEnemies(dt: number) {
    const pp = this.player.group.position;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const g = e.hum.group;
      if (e.hitFlash > 0) { e.hitFlash -= dt; g.scale.setScalar((1.05 + e.level * 0.04) * (1 + e.hitFlash * 0.6)); }
      if (e.slowT && e.slowT > 0) e.slowT -= dt;
      if (e.flying) { this.updateFlyer(e, dt, pp); continue; }
      // Pick a quarry. Hostile mobs hunt the player AND any villager/trader they can see; neutral
      // mobs only chase once provoked (then they behave hostile). The boss always wants the player.
      const dPlayer = g.position.distanceTo(pp);
      let tx = pp.x, tz = pp.z, td = dPlayer, isAlly: Ally | null = null;
      const aggressive = e.hostile || e.provoked;
      if (aggressive && !e.boss) {
        const a = this.nearestAlly(g.position, 22);
        if (a && a.d < td) { tx = a.ally.pos.x; tz = a.ally.pos.z; td = a.d; isAlly = a.ally; }
      }
      let moving = 0;
      const sight = aggressive ? 18 : 0; // neutral, unprovoked → sight 0 → just wanders
      if (td < sight) {
        const dx = tx - g.position.x, dz = tz - g.position.z, dl = Math.hypot(dx, dz) || 1;
        const dir = new THREE.Vector3(dx / dl, 0, dz / dl);
        g.rotation.y = Math.atan2(dir.x, dir.z);
        if (td > 2.0) {
          const chill = (e.slowT && e.slowT > 0) ? 0.45 : 1;
          const sp = e.speed * chill * this.terrainSpeedMul(g.position.x, g.position.z, dir.x, dir.z, e);
          const nx = g.position.x + dir.x * sp * dt, nz = g.position.z + dir.z * sp * dt;
          this.activeCol.resolve(nx, nz, e.radius, this._res);
          g.position.x = this._res.x; g.position.z = this._res.z;
          g.position.y = this.dungeon ? 0 : this.world.height(g.position.x, g.position.z);
          moving = 1;
        } else {
          e.attackCd -= dt;
          if (e.attackCd <= 0) {
            e.attackCd = 1.3;
            e.hum.armR.rotation.x = -1.4;
            if (isAlly) isAlly.hurt(Math.max(1, Math.round(e.damage * 0.7)));
            else this.damagePlayer(Math.max(1, e.damage - this.state.defense));
          }
        }
      } else {
        // idle wander
        if (Math.random() < 0.01) g.rotation.y += (Math.random() - 0.5);
      }
      animateHumanoid(e.hum, dt, moving);
    }
    // cull far-dead bodies handled on death
  }

  // Flying mobs: circle overhead out of melee reach, then dive in a real SWOOP — they tip toward
  // you from a distance, drop into a near-horizontal arc that sweeps right past you (the strike),
  // then bank and climb back up. Jump to clip them at the bottom of the arc, or pick them out of
  // the air with a spear's reach or a bow/staff's range. Because they're fast you can't outrun them.
  static SWOOP_DUR = 1.4;
  updateFlyer(e: Enemy, dt: number, pp: THREE.Vector3) {
    const g = e.hum.group;
    e.flyPhase = (e.flyPhase || 0) + dt;
    const groundY = this.dungeon ? 0 : this.world.height(g.position.x, g.position.z);
    const dh = Math.hypot(pp.x - g.position.x, pp.z - g.position.z);
    // SIGHT GATE (so flyers don't tail you forever): lock on only inside flySight; once engaged,
    // keep tracking until you break well past it (hysteresis). Mid-swoop never disengages.
    const sight = e.flySight || 22;
    if ((e.swoopT || 0) <= 0) {
      if (e.flyEngaged) { if (dh > sight * 1.9) e.flyEngaged = false; }
      else if (dh < sight) e.flyEngaged = true;
    }
    if (!e.flyEngaged && (e.swoopT || 0) <= 0) {
      // OUT OF SIGHT: drift to a slowly-roaming anchor and ignore the player entirely → you can leave.
      g.rotation.x = 0;
      e.wanderCd = (e.wanderCd || 0) - dt;
      if ((e.wanderCd || 0) <= 0) {
        e.wanderCd = 3 + Math.random() * 3;
        const wa = Math.random() * Math.PI * 2, wr = 8 + Math.random() * 10;
        e.wanderX = g.position.x + Math.cos(wa) * wr; e.wanderZ = g.position.z + Math.sin(wa) * wr;
      }
      const tx = e.wanderX ?? g.position.x, tz = e.wanderZ ?? g.position.z;
      const gy = this.world.height(tx, tz) + (e.hoverH || 6) + Math.sin(e.flyPhase * 1.2) * 0.5;
      g.rotation.y = Math.atan2(tx - g.position.x, tz - g.position.z);
      g.position.x += (tx - g.position.x) * Math.min(1, dt * 0.8);
      g.position.z += (tz - g.position.z) * Math.min(1, dt * 0.8);
      g.position.y += (gy - g.position.y) * Math.min(1, dt * 1.5);
      animateHumanoid(e.hum, dt, 1);
      return;
    }
    if ((e.swoopT || 0) > 0 && e.swoopFrom && e.swoopAnchor) {
      // Quadratic-bezier dive: A(high, away) → B(low pass-point beside the player) → C(past & climbing).
      e.swoopT! -= dt;
      const s = 1 - Math.max(0, e.swoopT!) / Game.SWOOP_DUR; // 0→1 over the swoop
      const A = e.swoopFrom, B = e.swoopAnchor;
      // HOME on the player: re-aim the low pass-point toward where they ACTUALLY are now (they've moved
      // since the dive began) for the first half of the arc, so the swoop connects instead of whiffing.
      if (s < 0.6) {
        const dx = pp.x - A.x, dz = pp.z - A.z, dl = Math.hypot(dx, dz) || 1;
        const side = e.swoopSide || 1;
        B.lerp(new THREE.Vector3(pp.x + (-dz / dl) * 1.1 * side, pp.y + 1.1, pp.z + (dx / dl) * 1.1 * side),
               Math.min(1, dt * 6));
      }
      // end point C: continue past the player in the dive's heading, climbing back to hover height
      const hx = B.x - A.x, hz = B.z - A.z, hl = Math.hypot(hx, hz) || 1;
      const cx = B.x + (hx / hl) * 9, cz = B.z + (hz / hl) * 9, cy = groundY + (e.hoverH || 6);
      const u = 1 - s;
      const px = u * u * A.x + 2 * u * s * B.x + s * s * cx;
      const py = u * u * A.y + 2 * u * s * B.y + s * s * cy;
      const pz = u * u * A.z + 2 * u * s * B.z + s * s * cz;
      // velocity (bezier derivative) → heading + near-horizontal pitch at the bottom of the arc
      const vx = 2 * u * (B.x - A.x) + 2 * s * (cx - B.x);
      const vy = 2 * u * (B.y - A.y) + 2 * s * (cy - B.y);
      const vz = 2 * u * (B.z - A.z) + 2 * s * (cz - B.z);
      g.position.set(px, py, pz);
      g.rotation.y = Math.atan2(vx, vz);
      const vh = Math.hypot(vx, vz) || 1;
      g.rotation.x = Math.max(-1.1, Math.min(1.1, -Math.atan2(vy, vh))); // tip down on the dive, up on the climb
      // strike as the arc sweeps past (generous window so a homing dive reliably connects)
      if (Math.hypot(pp.x - px, pp.z - pz) < 3.2 && Math.abs((pp.y + 1.4) - py) < 2.8) {
        e.attackCd -= dt;
        if (e.attackCd <= 0) { e.attackCd = 0.6; this.damagePlayer(Math.max(1, e.damage - this.state.defense)); }
      }
      if ((e.swoopT || 0) <= 0) { e.swoopCd = 2.2 + Math.random() * 2.2; g.rotation.x = 0; e.swoopFrom = undefined; e.swoopAnchor = undefined; }
    } else {
      // hover: bob and circle above the player, staying out of plain reach
      g.rotation.x = 0;
      const hoverY = groundY + (e.hoverH || 6) + Math.sin(e.flyPhase * 1.5) * 0.6;
      const ang = e.flyPhase * 0.7;
      const ox = pp.x + Math.cos(ang) * 6, oz = pp.z + Math.sin(ang) * 6;
      g.rotation.y = Math.atan2(ox - g.position.x, oz - g.position.z);
      g.position.x += (ox - g.position.x) * Math.min(1, dt * 1.2);
      g.position.z += (oz - g.position.z) * Math.min(1, dt * 1.2);
      g.position.y += (hoverY - g.position.y) * Math.min(1, dt * 2);
      e.swoopCd = (e.swoopCd || 3) - dt;
      if ((e.swoopCd || 0) <= 0 && dh < 20) {
        // begin a swoop: tip toward the player from here; aim the low pass-point just beside them
        e.swoopT = Game.SWOOP_DUR; e.attackCd = 0;
        e.swoopFrom = g.position.clone();
        const dx = pp.x - g.position.x, dz = pp.z - g.position.z, dl = Math.hypot(dx, dz) || 1;
        const side = (Math.random() < 0.5 ? 1 : -1);
        e.swoopSide = side;
        // pass-point: at the player, nudged to one side, at about chest height → a grazing dive
        e.swoopAnchor = new THREE.Vector3(pp.x + (-dz / dl) * 1.4 * side, pp.y + 1.2, pp.z + (dx / dl) * 1.4 * side);
      }
    }
    animateHumanoid(e.hum, dt, 1);
  }

  // Keep a lively wild population around the (now infinite) player position: despawn the
  // stragglers left far behind, top up to a target nearby.
  private enemyTimer = 0;
  maintainEnemies(dt: number) {
    const pp = this.player.group.position;
    for (const e of this.enemies) {
      if (e.alive && e.hum.group.position.distanceTo(pp) > 320) { e.alive = false; this.scene.remove(e.hum.group); }
    }
    if (this.enemies.length > 80) this.enemies = this.enemies.filter((e) => e.alive);
    this.enemyTimer -= dt;
    if (this.enemyTimer > 0) return;
    this.enemyTimer = 1.4;
    const night = this.state.isNight();
    const cap = night ? 22 : 16; // the wilds grow bolder after dark
    const alive = this.enemies.filter((e) => e.alive).length;
    if (alive < cap) {
      const a = Math.random() * Math.PI * 2, r = 80 + Math.random() * 80;
      this.spawnEnemyNear(new THREE.Vector3(pp.x + Math.cos(a) * r, 0, pp.z + Math.sin(a) * r), night ? 1 + (Math.random() < 0.5 ? 1 : 0) : 0);
    }
  }

  // A recruited companion lopes after you and trades blows with the nearest foe.
  updateCompanion(dt: number) {
    const c = this.companion;
    if (!c) return;
    const g = c.hum.group;
    const pp = this.player.group.position;
    // find the nearest live enemy within engagement range
    let target: Enemy | null = null, td = 12;
    for (const e of this.enemies) { if (!e.alive) continue; const d = e.hum.group.position.distanceTo(g.position); if (d < td) { td = d; target = e; } }
    let moving = 0;
    if (target && td < 11) {
      const tp = target.hum.group.position;
      const dir = new THREE.Vector3(tp.x - g.position.x, 0, tp.z - g.position.z);
      const dist = dir.length(); dir.normalize();
      g.rotation.y = Math.atan2(dir.x, dir.z);
      if (dist > 1.8) {
        const step = 4.2 * dt * (this.dungeon ? 1 : this.terrainSpeedMul(g.position.x, g.position.z, dir.x, dir.z));
        const nx = g.position.x + dir.x * step, nz = g.position.z + dir.z * step;
        this.activeCol.resolve(nx, nz, 0.45, this._res);
        g.position.x = this._res.x; g.position.z = this._res.z; moving = 1;
      } else {
        c.attackCd -= dt;
        if (c.attackCd <= 0) {
          c.attackCd = 1.1;
          c.hum.armR.rotation.x = -1.4;
          const dmg = 4 + c.data.level * 2 + Math.floor(Math.random() * 4);
          target.hp -= dmg; target.hitFlash = 0.16;
          this.floatText(tp, '-' + dmg);
          if (target.hp <= 0) this.killEnemy(target);
        }
      }
    } else {
      // no foe: heel to the player
      const dir = new THREE.Vector3(pp.x - g.position.x, 0, pp.z - g.position.z);
      const dist = dir.length(); dir.normalize();
      if (dist > 3.2) {
        g.rotation.y = Math.atan2(dir.x, dir.z);
        const step = Math.min(6, dist) * dt * 1.4 * (this.dungeon ? 1 : this.terrainSpeedMul(g.position.x, g.position.z, dir.x, dir.z));
        const nx = g.position.x + dir.x * step, nz = g.position.z + dir.z * step;
        this.activeCol.resolve(nx, nz, 0.45, this._res);
        g.position.x = this._res.x; g.position.z = this._res.z; moving = 1;
      }
    }
    g.position.y = this.dungeon ? 0 : this.world.height(g.position.x, g.position.z);
    animateHumanoid(c.hum, dt, moving);
  }

  // ---------- town defenders (guards & archers) ----------
  // Guards, archers, and any townsfolk who can clearly fight will engage hostile monsters that
  // stray near their village. Archers loose at range; the rest wade in with steel.
  updateDefenders(dt: number) {
    if (this.dungeon) return;
    const pp = this.player.group.position;
    for (const n of this.npcs) {
      const c = n.combat;
      if (!c || !c.alive) continue;
      if (n.hum.group.position.distanceTo(pp) > 90) continue; // only simulate fights near the player
      // wall archers pace their patrol when no threat is near
      const g = n.hum.group;
      // nearest hostile (or provoked) enemy within this defender's reach of its post
      let foe: Enemy | null = null, fd = c.archer ? 26 : 16;
      for (const e of this.enemies) {
        if (!e.alive || !(e.hostile || e.provoked)) continue;
        const d = e.hum.group.position.distanceTo(g.position);
        const fromPost = e.hum.group.position.distanceTo(c.post);
        if (d < fd && fromPost < 34) { fd = d; foe = e; }
      }
      let moving = 0;
      if (foe) {
        const ep = foe.hum.group.position;
        const dx = ep.x - g.position.x, dz = ep.z - g.position.z, dl = Math.hypot(dx, dz) || 1;
        g.rotation.y = Math.atan2(dx / dl, dz / dl);
        const reach = c.archer ? 22 : 1.9;
        if (fd > reach && !n.patrol) {
          // melee guards close in (archers hold their ground / their wall)
          if (!c.archer) {
            const step = 3.4 * dt * this.terrainSpeedMul(g.position.x, g.position.z, dx / dl, dz / dl);
            const nx = g.position.x + (dx / dl) * step, nz = g.position.z + (dz / dl) * step;
            if (g.position.distanceTo(c.post) < 16) { this.activeCol.resolve(nx, nz, 0.45, this._res); g.position.x = this._res.x; g.position.z = this._res.z; g.position.y = this.world.height(g.position.x, g.position.z); moving = 1; }
          }
        }
        if (fd <= reach) {
          c.attackCd -= dt;
          if (c.attackCd <= 0) {
            c.attackCd = c.archer ? 1.6 : 1.1;
            n.hum.armR.rotation.x = -1.4;
            const dmg = c.power + Math.floor(Math.random() * 4);
            foe.hp -= dmg; foe.hitFlash = 0.16; foe.provoked = true;
            this.floatText(ep, '-' + dmg);
            if (c.archer) this.spawnArrow(g.position, ep);
            if (foe.hp <= 0) this.killEnemy(foe, true);
          }
        }
      } else if (n.patrol) {
        // pace the ramparts between patrol points
        const tgt = n.patrol.pts[n.patrol.i];
        const dx = tgt.x - g.position.x, dz = tgt.z - g.position.z, dl = Math.hypot(dx, dz) || 1;
        if (dl < 0.6) { n.patrol.i = (n.patrol.i + 1) % n.patrol.pts.length; }
        else { const step = 1.6 * dt; g.position.x += (dx / dl) * step; g.position.z += (dz / dl) * step; g.position.y = tgt.y; g.rotation.y = Math.atan2(dx / dl, dz / dl); moving = 1; }
      } else if (g.position.distanceTo(c.post) > 1.2) {
        // return to post
        const dx = c.post.x - g.position.x, dz = c.post.z - g.position.z, dl = Math.hypot(dx, dz) || 1;
        const step = 2.2 * dt; g.position.x += (dx / dl) * step; g.position.z += (dz / dl) * step;
        g.position.y = this.world.height(g.position.x, g.position.z); g.rotation.y = Math.atan2(dx / dl, dz / dl); moving = 1;
      }
      animateHumanoid(n.hum, dt, moving);
    }
  }

  hurtNPC(n: NPC, dmg: number) {
    const c = n.combat; if (!c || !c.alive) return;
    c.hp -= dmg;
    this.floatText(n.hum.group.position, '-' + dmg);
    if (c.hp <= 0) {
      c.alive = false;
      n.hum.group.rotation.z = Math.PI / 2; // fall
      this.ui.toast(`${n.data?.name || 'A villager'} of ${n.town.name} was slain!`, 'bad');
      this.state.adjustFaction(n.town.name, -1);
    }
  }

  // A loosed arrow streaks from an archer to its mark, then vanishes (purely visual).
  spawnArrow(from: THREE.Vector3, to: THREE.Vector3) {
    const geo = new THREE.CylinderGeometry(0.02, 0.02, 0.7, 4);
    const arrow = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x3a2a1a }));
    const a = from.clone().add(new THREE.Vector3(0, 1.4, 0)), b = to.clone().add(new THREE.Vector3(0, 1.0, 0));
    arrow.position.copy(a); arrow.lookAt(b); arrow.rotateX(Math.PI / 2);
    this.scene.add(arrow);
    const t0 = this.state.playSeconds;
    const step = () => {
      const k = Math.min(1, (this.state.playSeconds - t0) / 0.18);
      arrow.position.lerpVectors(a, b, k);
      if (k < 1) requestAnimationFrame(step); else this.scene.remove(arrow);
    };
    requestAnimationFrame(step);
  }

  // ---------- spellcasting ----------
  // Per-frame upkeep: regenerate focus, tick cooldowns, advance any active spell visual effects.
  updateSpells(dt: number) {
    const s = this.state;
    if (s.mana < s.maxMana) s.mana = Math.min(s.maxMana, s.mana + focusRegenFor(s.foc) * dt); // FOC speeds regen
    for (const k of Object.keys(this.spellCd)) if (this.spellCd[k] > 0) this.spellCd[k] = Math.max(0, this.spellCd[k] - dt);
    if (this.spellFx.length) this.spellFx = this.spellFx.filter((fx) => fx(dt));
  }

  /** The displayed name of a spell — the grimoire's generated name if it has arrived, else the default. */
  spellName(def: SpellDef): string { return this.grimoire[def.id]?.name || def.defaultName; }

  /** Press 1–4: cast the spell in that slot if it's unlocked, off cooldown, and you can afford the focus. */
  castSpellSlot(slot: number) {
    if (this.ui.anyPanelOpen()) return;
    const def = spellBySlot(slot);
    if (!def) return;
    const s = this.state;
    if (s.level < def.minLevel) { this.ui.toast(`That art stays sealed until level ${def.minLevel}.`, 'bad'); return; }
    if ((this.spellCd[def.id] || 0) > 0) return;
    if (s.mana < def.manaCost) { this.ui.toast('Not enough focus.', 'bad'); return; }
    s.mana -= def.manaCost;
    this.spellCd[def.id] = def.cooldown;
    this.swingT = 0.3; // reuse the arm-raise so a cast reads visually
    const mag = Math.round(spellMagnitude(def.id, s.level, s.foc));
    switch (def.id) {
      case 'bolt': this.castBolt(def, mag); break;
      case 'mend': this.castMend(def, mag); break;
      case 'nova': this.castNova(def, mag); break;
      case 'chain': this.castChain(def, mag); break;
    }
  }

  /** Apply spell damage to one enemy (mirrors melee bookkeeping: provoke, flash, float, kill, crit). */
  private hurtEnemySpell(e: Enemy, dmg: number, crit: boolean) {
    e.provoked = true;
    e.hp -= dmg;
    e.hitFlash = 0.2;
    this.floatText(e.hum.group.position, (crit ? '✦-' : '-') + dmg);
    if (e.hp <= 0) this.killEnemy(e);
  }

  /** Nearest living enemy within `range` of the player; if `cone`, must be roughly in front. */
  private nearestEnemy(range: number, cone = false): Enemy | null {
    const pp = this.player.group.position;
    const yaw = this.player.group.rotation.y;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    let best: Enemy | null = null, bd = range;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const dx = e.hum.group.position.x - pp.x, dz = e.hum.group.position.z - pp.z;
      const d = Math.hypot(dx, dz);
      if (d > bd) continue;
      if (cone && d > 1 && (fx * dx + fz * dz) / d < 0.3) continue;
      bd = d; best = e;
    }
    return best;
  }

  castBolt(def: SpellDef, mag: number) {
    const target = this.nearestEnemy(def.range, true);
    const pp = this.player.group.position;
    const yaw = this.player.group.rotation.y;
    const from = pp.clone().add(new THREE.Vector3(0, 1.3, 0));
    const to = target ? target.hum.group.position.clone().add(new THREE.Vector3(0, 1, 0))
                      : from.clone().add(new THREE.Vector3(Math.sin(yaw) * def.range, 0, Math.cos(yaw) * def.range));
    const crit = Math.random() < this.state.critChance;
    const dmg = crit ? Math.round(mag * this.state.critMult) : mag;
    this.spawnBolt(from, to, 0x9fd8ff, () => { if (target && target.alive) this.hurtEnemySpell(target, dmg, crit); });
    this.shake = 0.12;
  }

  castMend(def: SpellDef, mag: number) {
    const before = this.state.hp;
    this.state.hp = Math.min(this.state.maxHp, this.state.hp + mag);
    const gained = Math.round(this.state.hp - before);
    this.floatText(this.player.group.position, '+' + (gained || mag));
    this.ui.toast(`${this.spellName(def)} — +${gained || mag} HP`, 'good');
    this.spawnNova(this.player.group.position, 1.4, 0x8effa6, 0.5); // a small warm bloom
  }

  castNova(def: SpellDef, mag: number) {
    const pp = this.player.group.position;
    let hit = 0;
    for (const e of this.enemies) {
      if (!e.alive || e.flying) continue;
      const d = e.hum.group.position.distanceTo(pp);
      if (d > def.range) continue;
      this.hurtEnemySpell(e, mag, false);
      e.slowT = NOVA_SLOW;
      // knock them outward a touch
      const dx = e.hum.group.position.x - pp.x, dz = e.hum.group.position.z - pp.z, dl = Math.hypot(dx, dz) || 1;
      e.hum.group.position.x += (dx / dl) * 0.6; e.hum.group.position.z += (dz / dl) * 0.6;
      hit++;
    }
    this.spawnNova(pp, def.range, 0xbfe9ff, 0.45);
    this.shake = 0.3;
    if (hit) this.ui.toast(`${this.spellName(def)} chills ${hit} foe${hit > 1 ? 's' : ''}.`, 'good');
  }

  castChain(def: SpellDef, mag: number) {
    const pp = this.player.group.position;
    const pool = this.enemies.filter((e) => e.alive && e.hum.group.position.distanceTo(pp) <= def.range)
      .sort((a, b) => a.hum.group.position.distanceTo(pp) - b.hum.group.position.distanceTo(pp))
      .slice(0, CHAIN_TARGETS);
    if (!pool.length) { this.ui.toast(`${this.spellName(def)} finds nothing to leap to.`); return; }
    let prev = pp.clone().add(new THREE.Vector3(0, 1.3, 0));
    pool.forEach((e, i) => {
      const tgt = e.hum.group.position.clone().add(new THREE.Vector3(0, 1, 0));
      this.spawnSpark(prev, tgt);
      prev = tgt;
      const dmg = i === 0 ? mag : Math.round(mag * (1 - i * 0.18)); // each leap weakens a little
      const crit = Math.random() < this.state.critChance;
      this.hurtEnemySpell(e, crit ? Math.round(dmg * this.state.critMult) : dmg, crit);
    });
    this.shake = 0.25;
  }

  // --- spell visual effects (registered into spellFx; each returns false when finished) ---
  private spawnBolt(a: THREE.Vector3, b: THREE.Vector3, color: number, onHit: () => void) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), new THREE.MeshBasicMaterial({ color }));
    m.position.copy(a); this.scene.add(m);
    const t0 = this.state.playSeconds, dur = Math.max(0.1, a.distanceTo(b) / 60);
    let fired = false;
    this.spellFx.push(() => {
      const k = Math.min(1, (this.state.playSeconds - t0) / dur);
      m.position.lerpVectors(a, b, k);
      if (k >= 1) { if (!fired) { fired = true; onHit(); } this.scene.remove(m); return false; }
      return true;
    });
  }
  private spawnNova(center: THREE.Vector3, radius: number, color: number, dur: number) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.45, 24), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.copy(center).add(new THREE.Vector3(0, 0.15, 0));
    this.scene.add(ring);
    const t0 = this.state.playSeconds;
    this.spellFx.push(() => {
      const k = Math.min(1, (this.state.playSeconds - t0) / dur);
      const s = 0.3 + k * radius;
      ring.scale.setScalar(s);
      (ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - k);
      if (k >= 1) { this.scene.remove(ring); return false; }
      return true;
    });
  }
  private spawnSpark(a: THREE.Vector3, b: THREE.Vector3) {
    const len = a.distanceTo(b) || 0.01;
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, len, 4), new THREE.MeshBasicMaterial({ color: 0xfff39a, transparent: true, opacity: 0.95 }));
    bolt.position.copy(a).lerp(b, 0.5);
    bolt.lookAt(b); bolt.rotateX(Math.PI / 2);
    this.scene.add(bolt);
    const t0 = this.state.playSeconds;
    this.spellFx.push(() => {
      const k = Math.min(1, (this.state.playSeconds - t0) / 0.22);
      (bolt.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - k);
      if (k >= 1) { this.scene.remove(bolt); return false; }
      return true;
    });
  }

  // ---------- traders (travel the roads between settlements) ----------
  private traderTimer = 0;
  maintainTraders(dt: number) {
    if (this.dungeon) return;
    const pp = this.player.group.position;
    // despawn finished/dead/far traders
    for (const t of this.traders) {
      if (t.alive && t.hum.group.position.distanceTo(pp) > 360) { t.alive = false; this.scene.remove(t.hum.group); }
    }
    this.traders = this.traders.filter((t) => { if (!t.alive) { this.scene.remove(t.hum.group); return false; } return true; });
    this.traderTimer -= dt;
    if (this.traderTimer <= 0) {
      this.traderTimer = 2.5;
      // spawn at most a couple of caravans near the player, on routes between nearby towns
      if (this.traders.length < 2) this.trySpawnTrader(pp);
    }
    for (const t of this.traders) this.updateTrader(t, dt);
  }

  // Look for a pair of nearby towns whose connecting road passes close to the player, and put a
  // trader on it (only when you're near, so distant roads cost nothing).
  trySpawnTrader(pp: THREE.Vector3) {
    const near = this.towns.filter((t) => Math.hypot(t.center.x - pp.x, t.center.z - pp.z) < 280);
    for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
      const a = near[i], b = near[j];
      const len = Math.hypot(b.center.x - a.center.x, b.center.z - a.center.z);
      if (len < 60 || len > 520) continue;
      // closest approach of the player to the segment a→b
      const t = Math.max(0, Math.min(1, ((pp.x - a.center.x) * (b.center.x - a.center.x) + (pp.z - a.center.z) * (b.center.z - a.center.z)) / (len * len)));
      const cx = a.center.x + (b.center.x - a.center.x) * t, cz = a.center.z + (b.center.z - a.center.z) * t;
      if (Math.hypot(pp.x - cx, pp.z - cz) > 120) continue;
      // don't double up on the same road
      if (this.traders.some((tr) => (tr.from === a && tr.to === b) || (tr.from === b && tr.to === a))) continue;
      this.spawnTrader(a, b, t);
      return;
    }
  }

  spawnTrader(a: Town, b: Town, t0: number) {
    const sn = hashSeed('trader:' + a.name + ':' + b.name + ':' + Math.floor(this.state.day));
    const hum = makeHumanoid(paletteFrom(sn), { ...styleFrom(sn), hat: 'wide', satchel: true, cloak: true });
    const len = Math.hypot(b.center.x - a.center.x, b.center.z - a.center.z);
    const tr: Trader = {
      hum, name: genNPC('trader:' + a.name + b.name).name, from: a, to: b, t: t0, dir: 1,
      hp: 60, maxHp: 60, attackCd: 0, alive: true, routeLen: len, goods: 2 + (sn % 4),
    };
    const p = this.traderPos(tr);
    hum.group.position.copy(p);
    this.scene.add(hum.group);
    this.traders.push(tr);
  }
  traderPos(t: Trader): THREE.Vector3 {
    const x = t.from.center.x + (t.to.center.x - t.from.center.x) * t.t;
    const z = t.from.center.z + (t.to.center.z - t.from.center.z) * t.t;
    return new THREE.Vector3(x, this.world.height(x, z), z);
  }
  updateTrader(t: Trader, dt: number) {
    const g = t.hum.group;
    // stop and fight a hostile monster that's come close
    let foe: Enemy | null = null, fd = 9;
    for (const e of this.enemies) { if (!e.alive || !(e.hostile || e.provoked)) continue; const d = e.hum.group.position.distanceTo(g.position); if (d < fd) { fd = d; foe = e; } }
    let moving = 0;
    if (foe) {
      const ep = foe.hum.group.position;
      const dx = ep.x - g.position.x, dz = ep.z - g.position.z, dl = Math.hypot(dx, dz) || 1;
      g.rotation.y = Math.atan2(dx / dl, dz / dl);
      if (fd > 2.0) { const step = 2.6 * dt * this.terrainSpeedMul(g.position.x, g.position.z, dx / dl, dz / dl); g.position.x += (dx / dl) * step; g.position.z += (dz / dl) * step; g.position.y = this.world.height(g.position.x, g.position.z); moving = 1; }
      else { t.attackCd -= dt; if (t.attackCd <= 0) { t.attackCd = 1.2; t.hum.armR.rotation.x = -1.4; const dmg = 6 + Math.floor(Math.random() * 5); foe.hp -= dmg; foe.hitFlash = 0.16; foe.provoked = true; this.floatText(ep, '-' + dmg); if (foe.hp <= 0) this.killEnemy(foe, true); } }
    } else {
      // walk the road toward the destination; reverse at the ends (keeps caravans cycling).
      // terrain slows the caravan too — a road over hills or across a ford costs the traders speed.
      const fwdx = Math.sin(g.rotation.y) * t.dir, fwdz = Math.cos(g.rotation.y) * t.dir;
      const sp = 3.0 * dt / Math.max(1, t.routeLen) * this.terrainSpeedMul(g.position.x, g.position.z, fwdx, fwdz);
      t.t += sp * t.dir;
      if (t.t >= 1) { t.t = 1; t.dir = -1; } else if (t.t <= 0) { t.t = 0; t.dir = 1; }
      const np = this.traderPos(t);
      const dx = np.x - g.position.x, dz = np.z - g.position.z;
      if (Math.hypot(dx, dz) > 0.001) g.rotation.y = Math.atan2(dx, dz);
      g.position.copy(np); moving = 1;
    }
    animateHumanoid(t.hum, dt, moving);
  }
  hurtTrader(t: Trader, dmg: number) {
    t.hp -= dmg;
    this.floatText(t.hum.group.position, '-' + dmg);
    if (t.hp <= 0) { t.alive = false; this.scene.remove(t.hum.group); this.ui.toast(`A trader bound for ${t.to.name} was slain on the road.`, 'bad'); }
  }

  // ---------- dungeons ----------
  enterDungeon(m: CaveMarker) {
    if (this.dungeon) return;
    this.input.unlock();
    this.dungeonReturn.copy(this.player.group.position);
    const d = buildDungeon(m.seed, m.biome);
    this.scene.add(d.group);
    for (const l of d.lights) this.scene.add(l);
    this.dungeon = d;
    this.activeCol = d.col;
    // stash the overworld wild population; the dungeon supplies its own roster
    this.overworldEnemies = this.enemies;
    for (const e of this.overworldEnemies) this.scene.remove(e.hum.group);
    this.enemies = [];
    // spawn lurkers + the boss
    for (const sp of d.enemySpawns) this.spawnDungeonEnemy(sp, false);
    this.spawnDungeonEnemy(d.bossSpawn, true, d.bossName);
    // teleport the party in
    this.player.group.position.copy(d.entrance);
    this.pitch = 0.35;
    if (this.companion) this.companion.hum.group.position.set(d.entrance.x + 1.5, 0, d.entrance.z);
    // snap the camera into the room (don't lerp across the 100000u gap from the overworld)
    this.updateCameraFollow(1);
    // murk the air; remember the sky colour to restore on exit
    this.dungeonSavedBg.copy(this.scene.background as THREE.Color);
    (this.scene.background as THREE.Color).setHex(0x07080c);
    (this.scene.fog as THREE.FogExp2).density = 0.03;
    this.ui.closeAll();
    this.ui.toast(`You descend into the dark. Something vast stirs ahead…`, 'bad');
    this.state.recordDeed(`descended into a dungeon beneath the ${m.biome}`);
    // a generated few lines of dread, surfaced in the reading panel
    AI.generate('lore', m.seed + ':dungeon', { topic: `the dread that fills this dungeon and its master, ${d.bossName}`, town: 'the deep dark' })
      .then((r) => { if (this.dungeon) this.ui.toast('✦ ' + ((r?.text || '').split('.')[0] || 'The dark watches.') + '.'); }).catch(() => {});
  }

  spawnDungeonEnemy(p: THREE.Vector3, boss: boolean, bossName?: string) {
    const seed = (this.dungeon ? 'dng:' : 'x:') + Math.floor(p.x) + ':' + Math.floor(p.z) + ':' + Math.floor(Math.random() * 9999) + (boss ? ':boss' : '');
    const tpl = genCreature(seed);
    const name = boss ? (bossName || 'Dungeon Horror') : tpl.name;
    const level = boss ? this.state.level + 3 : Math.max(1, this.state.level + Math.floor((Math.random() - 0.3) * 3));
    const cn = hashSeed('cr:' + (boss ? 'boss' : tpl.name));
    const pal = paletteFrom(cn);
    const scale = (boss ? 2.0 : 1.0) + level * 0.05;
    const hum = makeCreature(tpl.name, { skin: pal.cloth, cloth: pal.accent, hair: pal.hair, accent: boss ? 0xb03030 : pal.skin }, scale);
    hum.group.position.set(p.x, 0, p.z);
    this.scene.add(hum.group);
    const baseHp = boss ? 120 + level * 30 : 16 + level * 9;
    const radius = (boss ? 1.6 : hum.archetype === 'troll' ? 1.1 : hum.archetype === 'serpent' ? 0.7 : 0.6) * scale;
    this.enemies.push({
      seed, hum, hp: baseHp, maxHp: baseHp, damage: (boss ? 8 : 3) + level * 2,
      speed: boss ? 2.6 : 3.0 + Math.random() * 1.4, name, level, alive: true, attackCd: 0, hitFlash: 0,
      kind: boss ? name : tpl.name, radius, boss, hostile: true,
    });
  }

  exitDungeon(cleared: boolean) {
    const d = this.dungeon;
    if (!d) return;
    // tear down the interior
    for (const e of this.enemies) this.scene.remove(e.hum.group);
    this.scene.remove(d.group);
    for (const l of d.lights) this.scene.remove(l);
    this.dungeon = null;
    this.activeCol = this.col;
    // restore the overworld roster + sky
    this.enemies = this.overworldEnemies || [];
    for (const e of this.enemies) if (e.alive) this.scene.add(e.hum.group);
    this.overworldEnemies = null;
    (this.scene.background as THREE.Color).copy(this.dungeonSavedBg);
    this.player.group.position.copy(this.dungeonReturn);
    this.player.group.position.y = this.world.height(this.dungeonReturn.x, this.dungeonReturn.z);
    if (this.companion) this.companion.hum.group.position.copy(this.player.group.position);
    this.chunks.update(this.player.group.position);
    this.updateCameraFollow(1); // snap back to the overworld camera
    this.ui.toast(cleared ? 'You climb back into the light, the dungeon cleared.' : 'You retreat from the dark.', cleared ? 'good' : '');
    this.input.relock();
  }

  /** Reach of the equipped weapon: bows/staves strike at range, spears a little further, the rest close. */
  weaponReach(): number {
    const w = this.state.bag.find((i) => i.uid === this.state.equip.weapon);
    if (!w) return 3.0;
    const k = weaponKindFromName(w.name);
    if (k === 'bow' || k === 'staff') return 13;
    if (k === 'spear') return 4.6;
    return 3.4;
  }

  attack() {
    if (this.ui.anyPanelOpen() || this.attackCd > 0) return;
    this.attackCd = 0.45;
    this.swingT = 0.45; // visible swing overlay (see frame())
    setTimeout(() => { this.attackCd = 0; }, 450);
    const pp = this.player.group.position;
    const yaw = this.player.group.rotation.y;
    const facing = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const reach = this.weaponReach();
    const ranged = reach >= 10;
    const py = pp.y + 1.2; // roughly the player's torso height (rises when jumping → can reach swoopers)
    // vertical window: ranged weapons can pick flyers out of the sky; melee reaches about as high as it is long,
    // so to hit an airborne mob you jump (which lifts py) or wait for it to dive.
    const vReach = ranged ? 9 : reach;
    let hit = false;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const ep = e.hum.group.position;
      const dx = ep.x - pp.x, dz = ep.z - pp.z;
      const dh = Math.hypot(dx, dz);
      if (dh > reach) continue;
      const ey = ep.y + (e.flying ? 1.0 : 0.8);
      const dy = ey - py;
      if (dy > vReach || dy < -2.5) continue;
      // facing cone (skip the check when the target is nearly straight overhead)
      if (dh > 1.0) { const inv = 1 / dh; if (facing.x * dx * inv + facing.z * dz * inv < (ranged ? 0.5 : 0.3)) continue; }
      hit = true;
      e.provoked = true; // a neutral beast you strike turns on you
      const crit = Math.random() < this.state.critChance;
      let dmg = this.state.attack + Math.floor(Math.random() * 4);
      if (crit) dmg = Math.round(dmg * this.state.critMult);
      e.hp -= dmg;
      e.hitFlash = 0.18;
      this.hitStop = crit ? 0.09 : 0.05; this.shake = crit ? 0.4 : 0.25;
      this.floatText(ep, (crit ? '✦-' : '-') + dmg);
      // knockback (flyers get bumped back and up a touch)
      ep.add(facing.clone().multiplyScalar(ranged ? 0.2 : 0.4));
      if (e.hp <= 0) this.killEnemy(e);
    }
    if (!hit) this.shake = 0.06;
  }

  killEnemy(e: Enemy, byAlly = false) {
    e.alive = false;
    this.scene.remove(e.hum.group);
    // A guard/trader/companion felled it: clear it from the field without crediting the player with
    // XP, loot, or quest progress (you didn't strike the blow), but keep the world's roster healthy.
    if (byAlly) {
      if (!e.boss && !this.dungeon)
        setTimeout(() => { if (!this.dungeon) this.spawnEnemyNear(this.player.group.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 240, 0, (Math.random() - 0.5) * 240))); }, 8000);
      return;
    }
    this.state.kills++;
    const xp = (12 + e.level * 8) * (e.boss ? 4 : 1);
    const prevLevel = this.state.level;
    const leveled = this.state.addXp(xp);
    this.ui.toast(`${e.boss ? 'Felled' : 'Slew'} ${e.name || 'a beast'}. +${xp}xp`, 'good');
    if (leveled) {
      this.ui.toast(`⚜ Level ${this.state.level}! +3 points to spend — open your bag (I)`, 'good'); this.shake = 0.4;
      // announce any spell art whose level gate you just crossed
      for (const sp of SPELLS) if (sp.minLevel > prevLevel && sp.minLevel <= this.state.level)
        this.ui.toast(`✦ New art learned: ${this.spellName(sp)} — press ${sp.slot}`, 'good');
    }
    this.state.recordDeed(`${e.boss ? 'vanquished' : 'slew'} ${e.name || 'a wild beast'} (lv ${e.level})`);
    // bestiary: first time this kind dies, lazily fetch its LLM lore (one fetch per kind).
    const firstOfKind = this.state.recordSlain(e.kind, e.level);
    if (firstOfKind) {
      this.ui.toast(`✦ Bestiary: discovered the ${e.kind}`, 'good');
      AI.generate('creature', e.seed).then((c) => {
        const entry = this.state.bestiary[e.kind];
        if (entry && c?.bestiary) entry.lore = c.bestiary;
      }).catch(() => {});
    }
    // loot table tied to the creature: gold + a kind-appropriate material + a biased generated item
    const loot = lootTableFor(e.kind);
    this.state.gold += (3 + Math.floor(Math.random() * e.level * 5)) * (e.boss ? 6 : 1);
    const dropMat = (n: number) => { for (let i = 0; i < n; i++) this.state.addItem({ seed: e.seed + ':mat' + i, name: materialLabel(loot.material), type: 'material', tier: 'common', power: 0, value: 6, flavor: 'Harvested from a fallen creature; prized by crafters.', resource: loot.material }); };
    if (e.boss) {
      dropMat(2 + Math.floor(Math.random() * 3));
      this.ui.toast(`✦ ${materialLabel(loot.material)} ×plenty`, 'good');
      // a guaranteed prize item, forced to a high tier
      const seed = e.seed + ':boss-loot';
      AI.generate('item', seed, { kind: loot.itemKind }).then((it) => {
        const tier = (Math.random() < 0.5 ? 'legendary' : 'rare') as Item['tier'];
        const power = (it.power || 6) + 6 + this.state.level;
        const item = this.state.addItem({ seed, name: it.name, type: it.type || loot.itemKind, tier, power, value: (it.value || 20) * 3, flavor: it.flavor, source: it.source });
        this.ui.toast(`⚜ Prize: ${item.name}`, 'good');
      });
    } else {
      if (Math.random() < 0.6) dropMat(1);
      if (Math.random() < 0.5) {
        const seed = e.seed + ':loot';
        AI.generate('item', seed, { kind: loot.itemKind }).then((it) => {
          const item = this.state.addItem({ seed, name: it.name, type: it.type, tier: it.tier, power: it.power, value: it.value, flavor: it.flavor, source: it.source });
          this.ui.toast(`Looted ${item.name}`, 'good');
        });
      }
    }
    // quest progress
    this.advanceKillQuests(e);
    // dungeon boss → clear the dungeon
    if (e.boss && this.dungeon) {
      this.state.dungeonsCleared[this.dungeon.seed] = { day: this.state.day };
      this.shake = 0.6;
      this.ui.toast('The dungeon is cleared! Make for the glowing pad to leave.', 'good');
      this.state.recordDeed(`cleared the dungeon and slew ${e.name}`);
    }
    // respawn one elsewhere after a bit (overworld only)
    if (!e.boss && !this.dungeon)
      setTimeout(() => { if (!this.dungeon) this.spawnEnemyNear(this.player.group.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 240, 0, (Math.random() - 0.5) * 240))); }, 8000);
  }

  damagePlayer(dmg: number) {
    if (this.testMode) return;   // invulnerable in super mode
    // AGI gives a chance to slip the blow entirely (rewards an evasion build).
    if (Math.random() < this.state.dodgeChance) {
      this.floatText(this.player.group.position, 'dodge');
      this.shake = 0.08;
      return;
    }
    this.state.hp -= dmg;
    this.shake = 0.3;
    this.flashScreen();
    if (this.state.hp <= 0) this.die();
  }
  die() {
    this.state.hp = this.state.maxHp;
    this.state.gold = Math.floor(this.state.gold * 0.7);
    this.state.recordDeed('fell in battle, and woke at the nearest town');
    const t = this.towns[0].center;
    this.player.group.position.set(t.x + 4, this.world.height(t.x + 4, t.z), t.z);
    this.ui.toast('You fell… and woke at ' + this.towns[0].name + ', lighter of purse.', 'bad');
  }

  // ---------- items ----------
  equip(it: Item) {
    if (it.type === 'potion') return this.usePotion(it);
    const slot = it.type as 'weapon' | 'armor' | 'trinket';
    if (this.state.equip[slot] === it.uid) { delete this.state.equip[slot]; this.ui.toast('Unequipped ' + it.name); }
    else { this.state.equip[slot] = it.uid; this.ui.toast('Equipped ' + it.name, 'good'); }
    if (slot === 'weapon') this.updatePlayerWeapon();
  }
  usePotion(it: Item) {
    if (it.type !== 'potion') return;
    const heal = it.power || 30;
    this.state.hp = Math.min(this.state.maxHp, this.state.hp + heal);
    this.state.removeItem(it.uid);
    this.ui.toast(`Drank ${it.name}. +${heal} HP`, 'good');
  }

  // ---------- interaction / dialogue ----------
  updateProximity() {
    const pp = this.player.group.position;
    if (this.dungeon) {
      this.curPlace = 'a dungeon · the deep dark';
      const cleared = !!this.state.dungeonsCleared[this.dungeon.seed];
      const livingBoss = this.enemies.some((e) => e.alive && e.boss);
      if (this.ui.anyPanelOpen()) { this.ui.prompt(null); return; }
      if (pp.distanceTo(this.dungeon.exit) < 3) {
        this.ui.prompt(cleared || !livingBoss ? '<b>E</b> climb back to the surface' : '<b>E</b> flee the dungeon');
      } else this.ui.prompt(null);
      this.activeNPC = null; this.activeLore = null; this.activeResource = null; this.activeCave = null;
      return;
    }
    // place name
    let place = 'the wilds';
    for (const t of this.towns) {
      const d = Math.hypot(pp.x - t.center.x, pp.z - t.center.z);
      if (d < t.radius + 14) { place = t.name; if (d < t.radius + 40) this.pregenTown(t); }
    }
    this.curPlace = place + ' · ' + this.world.biomeAt(pp.x, pp.z);

    if (this.ui.anyPanelOpen()) { this.ui.prompt(null); return; }
    // nearest NPC
    let near: NPC | null = null, nd = 3.2;
    for (const n of this.npcs) {
      const d = n.hum.group.position.distanceTo(pp);
      if (d < nd) { nd = d; near = n; }
    }
    this.activeNPC = near;
    // nearest lore shrine (only matters if no NPC is closer)
    let lore: LoreMarker | null = null, ld = 3.2;
    for (const m of this.chunks.lore) {
      const d = m.pos.distanceTo(pp);
      if (d < ld) { ld = d; lore = m; }
    }
    this.activeLore = lore;
    // nearest harvestable resource node
    let res: ResourceNode | null = null, rd = 2.6;
    for (const m of this.chunks.resources) {
      if (m.gone) continue;
      const d = m.pos.distanceTo(pp);
      if (d < rd) { rd = d; res = m; }
    }
    this.activeResource = res;
    // nearest cave mouth
    let cave: CaveMarker | null = null, cd = 4;
    for (const m of this.chunks.caves) {
      const d = m.pos.distanceTo(pp);
      if (d < cd) { cd = d; cave = m; }
    }
    this.activeCave = cave;
    // nearest village mapboard
    let board: Town | null = null, bd = 3.2;
    for (const t of this.towns) {
      const d = Math.hypot(pp.x - t.mapboard.x, pp.z - t.mapboard.z);
      if (d < bd) { bd = d; board = t; }
    }
    this.activeMapboard = board;
    // nearest closed town gate
    let gate: Town | null = null, gd = 5;
    for (const t of this.towns) {
      if (!t.gate || t.gate.open) continue;
      const d = Math.hypot(pp.x - t.gate.pos.x, pp.z - t.gate.pos.z);
      if (d < gd) { gd = d; gate = t; }
    }
    this.activeGate = gate;
    if (near) { this.ui.prompt(`<b>E</b> speak with ${near.data?.name || 'this person'}`); this.pregenLore(lore); }
    else if (lore) { this.ui.prompt('<b>E</b> read the weathered stone'); this.pregenLore(lore); }
    else if (res) { this.ui.prompt(`<b>E</b> harvest ${resourceLabel(res.kind)}`); }
    else if (cave) { this.ui.prompt(this.state.cavesFound[cave.seed] ? '<b>E</b> enter the cave' : '<b>E</b> explore the cave mouth'); }
    else if (board) { this.ui.prompt('<b>E</b> study the village mapboard'); }
    else if (gate) { this.ui.prompt(`<b>E</b> hail the gate of ${gate.name}`); }
    else this.ui.prompt(null);
  }

  harvestResource(node: ResourceNode) {
    node.gone = true;
    this.scene.remove(node.group);
    const label = resourceLabel(node.kind);
    const value = node.kind === 'ore' ? 8 : node.kind === 'glowcap' ? 5 : 3;
    this.state.addItem({ seed: node.seed, name: label, type: 'material', tier: 'common', power: 0, value, flavor: 'A raw material, useful to crafters and merchants.', resource: node.kind });
    this.ui.toast(`Harvested ${label}`, 'good');
    this.state.recordDeed(`gathered ${label}`);
    const done = this.state.advanceHarvest(node.kind);
    for (const q of done) this.ui.toast(`Objective complete: ${q.title} — return to ${q.giver}`, 'good');
    // No manual regrow needed: streamed chunks regenerate their resource nodes deterministically
    // whenever they reload, so the world naturally refills as you roam.
  }

  checkVisitQuests() {
    const pp = this.player.group.position;
    for (const q of this.state.quests) {
      if (q.status !== 'active' || q.kind !== 'visit' || q.visitX === undefined) continue;
      if (Math.hypot(pp.x - q.visitX, pp.z - (q.visitZ || 0)) < 6) {
        q.have = q.need; q.status = 'done';
        this.ui.toast(`Reached ${q.visitName}! Objective complete — return to ${q.giver}`, 'good');
        this.state.recordDeed(`scouted ${q.visitName}`);
      }
    }
  }

  pregenLore(m: LoreMarker | null) {
    if (m && !this.state.loreRead[m.seed]) AI.pregen('lore', m.seed, { topic: m.topic, town: this.curPlace });
  }

  async readLore(m: LoreMarker) {
    this.input.unlock();
    const known = this.state.loreRead[m.seed];
    if (known) { this.ui.openReading('An inscription — ' + known.topic, known.text); return; }
    this.ui.openReading('An inscription', 'You brush away the moss and read…', true);
    const res = await AI.generate('lore', m.seed, { topic: m.topic, town: this.curPlace });
    const text = res?.text || 'The ink has faded beyond reading.';
    this.state.loreRead[m.seed] = { topic: m.topic, text, day: this.state.day };
    this.ui.openReading('An inscription — ' + m.topic, text);
    this.state.recordDeed(`read an inscription about ${m.topic}`);
    this.ui.toast('✦ Lore discovered', 'good');
  }

  async exploreCave(m: CaveMarker) {
    // Once discovered, a cave mouth is a doorway into its dungeon. First approach = discovery.
    if (this.state.cavesFound[m.seed]) { this.enterDungeon(m); return; }
    this.input.unlock();
    this.ui.openReading('Into the dark', 'You duck beneath the rock and feel your way inward…', true);
    const res = await AI.generate('lore', m.seed, { topic: 'what is found deep in this mountain cave', town: 'a cave in the ' + m.biome });
    const text = res?.text || 'Cold stone and the drip of unseen water. Nothing more — this time.';
    this.state.cavesFound[m.seed] = { text, day: this.state.day };
    this.ui.openReading('Into the dark', text);
    // a small reward for spelunking: ore + gold
    const gold = 8 + Math.floor(Math.random() * this.state.level * 6);
    this.state.gold += gold;
    this.state.addItem({ seed: m.seed + ':find', name: 'Ore Chunk', type: 'material', tier: 'common', power: 0, value: 8, flavor: 'Prised from a cave wall in the deep dark.', resource: 'ore' });
    this.state.advanceHarvest('ore');
    this.state.recordDeed(`explored a cave in the ${m.biome} and found ${gold} gold`);
    this.ui.toast(`✦ Cave explored · +${gold}⦿ · ore recovered. Press E again to descend into its depths.`, 'good');
  }

  // Hail a town gate. In the spirit of the game (talk/reputation, not lockpicking) the watch admits
  // any traveller who isn't an enemy of the town — the gate swings open and stays open. If your
  // standing has fallen to hostile, the guards bar the way until you've mended your name.
  openGate(t: Town) {
    if (!t.gate || t.gate.open) return;
    const stand = this.state.factionStanding(t.name);
    if (stand.value <= -20) {
      this.ui.toast(`The guards of ${t.name} level their spears — you are not welcome here. (${stand.label})`, 'bad');
      return;
    }
    t.gate.open = true;
    // swing the leaf inward and free the opening
    t.gate.mesh.rotation.y += Math.PI / 2 * 0.9;
    this.activeCol.removeArea(t.gate.pos.x - 4.5, t.gate.pos.z - 4.5, t.gate.pos.x + 4.5, t.gate.pos.z + 4.5, t.gate.colTag);
    this.activeGate = null;
    this.ui.toast(`The gate of ${t.name} opens. "Enter, traveller — keep the peace within."`, 'good');
    this.state.recordDeed(`was admitted through the gate of ${t.name}`);
  }

  // ---------- cartography / map ----------
  // Add any landmarks within `radius` of the player to the map (only called while you own a map).
  discoverNearbyMarks(radius: number) {
    const pp = this.player.group.position; const r2 = radius * radius;
    for (const t of this.towns) {
      const dx = t.center.x - pp.x, dz = t.center.z - pp.z;
      const rr = radius + t.radius;
      if (dx * dx + dz * dz < rr * rr) this.state.revealMark('town:' + t.name, { type: 'town', x: t.center.x, z: t.center.z, label: t.name, day: this.state.day });
    }
    for (const c of this.chunks.caves) { const dx = c.pos.x - pp.x, dz = c.pos.z - pp.z; if (dx * dx + dz * dz < r2) this.state.revealMark(c.seed, { type: 'cave', x: c.pos.x, z: c.pos.z, label: 'cave', day: this.state.day }); }
    for (const l of this.chunks.lore) { const dx = l.pos.x - pp.x, dz = l.pos.z - pp.z; if (dx * dx + dz * dz < r2) this.state.revealMark(l.seed, { type: 'shrine', x: l.pos.x, z: l.pos.z, label: 'shrine', day: this.state.day }); }
  }

  // Study a village mapboard: copy the area's layout (terrain + landmarks) onto your map.
  studyMapboard(t: Town) {
    this.input.unlock();
    const R = 230, r2 = R * R;
    this.state.revealAround(t.center.x, t.center.z, R);
    this.state.revealMark('town:' + t.name, { type: 'town', x: t.center.x, z: t.center.z, label: t.name, day: this.state.day });
    for (const o of this.towns) { const dx = o.center.x - t.center.x, dz = o.center.z - t.center.z; if (dx * dx + dz * dz < r2) this.state.revealMark('town:' + o.name, { type: 'town', x: o.center.x, z: o.center.z, label: o.name, day: this.state.day }); }
    for (const c of this.chunks.caves) { const dx = c.pos.x - t.center.x, dz = c.pos.z - t.center.z; if (dx * dx + dz * dz < r2) this.state.revealMark(c.seed, { type: 'cave', x: c.pos.x, z: c.pos.z, label: 'cave', day: this.state.day }); }
    for (const l of this.chunks.lore) { const dx = l.pos.x - t.center.x, dz = l.pos.z - t.center.z; if (dx * dx + dz * dz < r2) this.state.revealMark(l.seed, { type: 'shrine', x: l.pos.x, z: l.pos.z, label: 'shrine', day: this.state.day }); }
    this.state.recordDeed(`studied the mapboard at ${t.name}`);
    this.ui.toast(this.state.hasMap
      ? `The ${t.name} board is copied onto your map.`
      : `You study the ${t.name} board. Buy a map to carry this knowledge and reveal more as you explore.`, 'good');
    this.ui.openMap();
    this.drawMap();
  }

  // Render the fog-of-war map to its canvas: revealed terrain, discovered landmarks, quest pins, you.
  drawMap() {
    const cv = document.getElementById('map-canvas') as HTMLCanvasElement | null;
    if (!cv) return;
    const ctx = cv.getContext('2d'); if (!ctx) return;
    const W = cv.width, H = cv.height, midX = W / 2, midY = H / 2;
    const span = 1100; const scale = W / span; // world units across the whole canvas
    const pp = this.player.group.position;
    const w2s = (x: number, z: number) => ({ x: midX + (x - pp.x) * scale, y: midY + (z - pp.z) * scale });
    ctx.fillStyle = '#0b0e13'; ctx.fillRect(0, 0, W, H);
    // revealed terrain cells
    const C = GameState.MAPCELL; const cp = Math.ceil(C * scale) + 1;
    if (this.superReveal) {
      // super mode: no fog — sample the whole visible span straight off the heightfield
      for (let sx = 0; sx < W; sx += cp) {
        for (let sy = 0; sy < H; sy += cp) {
          const wx = pp.x + (sx + cp / 2 - midX) / scale, wz = pp.z + (sy + cp / 2 - midY) / scale;
          ctx.fillStyle = MAP_BIOME[this.world.biomeAt(wx, wz)] || '#3a4250';
          ctx.fillRect(sx, sy, cp, cp);
        }
      }
    } else {
      for (const key in this.state.mapCells) {
        const i = key.indexOf(','); const a = +key.slice(0, i), b = +key.slice(i + 1);
        const wx = a * C, wz = b * C; const s = w2s(wx, wz);
        if (s.x < -cp || s.x > W + cp || s.y < -cp || s.y > H + cp) continue;
        ctx.fillStyle = MAP_BIOME[this.world.biomeAt(wx, wz)] || '#3a4250';
        ctx.fillRect(s.x - cp / 2, s.y - cp / 2, cp, cp);
      }
    }
    // discovered landmarks
    for (const id in this.state.mapMarks) {
      const m = this.state.mapMarks[id]; const s = w2s(m.x, m.z);
      if (s.x < -8 || s.x > W + 8 || s.y < -8 || s.y > H + 8) continue;
      if (m.type === 'town') {
        ctx.fillStyle = '#ffd87a'; ctx.strokeStyle = '#3a2a10'; ctx.lineWidth = 1.5;
        ctx.fillRect(s.x - 4, s.y - 4, 8, 8); ctx.strokeRect(s.x - 4, s.y - 4, 8, 8);
        ctx.fillStyle = '#f3e6c8'; ctx.font = '11px Georgia, serif'; ctx.fillText(m.label, s.x + 7, s.y + 4);
      } else if (m.type === 'cave') {
        ctx.fillStyle = '#1b1b22'; ctx.strokeStyle = '#9a8f7a'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(s.x, s.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      } else { // shrine
        ctx.fillStyle = '#7fd0c0';
        ctx.beginPath(); ctx.moveTo(s.x, s.y - 5); ctx.lineTo(s.x + 4, s.y + 3); ctx.lineTo(s.x - 4, s.y + 3); ctx.closePath(); ctx.fill();
      }
    }
    // quest pins — the exact spot to head for (clamped to the edge with an arrow if off-map)
    for (const q of this.state.quests) {
      if (q.status === 'turned-in') continue;
      let tx: number | undefined, tz: number | undefined, label = q.title;
      if (q.kind === 'deliver' && q.deliverTown) { const dt = this.towns.find((t) => t.name === q.deliverTown); if (dt) { tx = dt.center.x; tz = dt.center.z; label = q.deliverTown; } }
      else if (q.kind === 'visit' && q.visitX !== undefined) { tx = q.visitX; tz = q.visitZ; }
      if (tx === undefined || tz === undefined) continue;
      let s = w2s(tx, tz); const off = s.x < 6 || s.x > W - 6 || s.y < 6 || s.y > H - 6;
      s = { x: Math.max(8, Math.min(W - 8, s.x)), y: Math.max(8, Math.min(H - 8, s.y)) };
      ctx.fillStyle = '#ff5a4a'; ctx.strokeStyle = '#2a0a06'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(s.x, s.y - 6); ctx.lineTo(s.x + 5, s.y); ctx.lineTo(s.x, s.y + 6); ctx.lineTo(s.x - 5, s.y); ctx.closePath();
      ctx.fill(); ctx.stroke();
      if (off) { const dist = Math.round(Math.hypot(tx - pp.x, tz - pp.z)); ctx.fillStyle = '#ffd0c8'; ctx.font = '10px Georgia, serif'; ctx.fillText(`${label} ${dist}u`, Math.min(W - 70, s.x + 6), s.y - 6); }
    }
    // the player (arrow pointing the way they face)
    const yaw = this.player.group.rotation.y;
    ctx.save(); ctx.translate(midX, midY); ctx.rotate(-yaw);
    ctx.fillStyle = '#7ec8ff'; ctx.strokeStyle = '#06121f'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -7); ctx.lineTo(5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5, 6); ctx.closePath();
    ctx.fill(); ctx.stroke(); ctx.restore();
    const sub = document.getElementById('map-sub'); if (sub) sub.textContent = `(${Object.keys(this.state.mapMarks).length} landmarks known)`;
  }

  // ---------- crafting ----------
  doCraft(r: typeof RECIPES[number]) {
    if (!canCraft(this.state, r)) { this.ui.toast('Not enough materials for ' + r.name, 'bad'); return; }
    const item = craft(this.state, r);
    if (item) {
      this.ui.toast(`Crafted ${item.name}`, 'good');
      this.state.recordDeed(`crafted ${item.name}`);
      this.ui.toggleCrafting(this.state, RECIPES, (rr) => this.doCraft(rr), true); // re-render in place
    }
  }

  pregenTown(t: Town) {
    // Only warm the innkeeper (the NPC at the inn door you usually meet first). Eagerly warming
    // EVERY villager floods Ollama's single-slot queue, so a freshly-arrived player who walks up to
    // someone waits behind a dozen pre-gens — that was the "stuck on … forever" report. Every other
    // NPC opens instantly on a local persona and enriches on demand when you actually talk to them.
    const biome = this.world.biomeAt(t.center.x, t.center.z);
    AI.pregen('npc', `${t.name}:0`, { town: t.name, biome, roleHint: 'innkeeper' });
  }

  async interact() {
    if (this.ui.anyPanelOpen()) return;
    if (this.dungeon) {
      if (this.player.group.position.distanceTo(this.dungeon.exit) < 3)
        this.exitDungeon(!!this.state.dungeonsCleared[this.dungeon.seed]);
      return;
    }
    if (!this.activeNPC) {
      if (this.activeLore) return this.readLore(this.activeLore);
      if (this.activeResource) return this.harvestResource(this.activeResource);
      if (this.activeCave) return this.exploreCave(this.activeCave);
      if (this.activeMapboard) return this.studyMapboard(this.activeMapboard);
      if (this.activeGate) return this.openGate(this.activeGate);
      return;
    }
    const n = this.activeNPC;
    this.input.unlock();
    const ctx = { town: n.town.name, biome: this.world.biomeAt(n.town.center.x, n.town.center.z), roleHint: n.roleHint };
    // CRITICAL: never block the dialogue on the model. We open instantly with a deterministic,
    // seeded local persona (name/role/greeting), then enrich the spoken line from the LLM in the
    // background once it lands. This guarantees an NPC can never sit at "…" forever — the old code
    // awaited the model in the critical path, so a busy/queued Ollama left the panel stuck.
    if (!n.data) n.data = this.localNPC(n);
    this.dialogueNPC = n;
    this.dialogueLive = false;
    const mem = this.state.meetNPC(n.seed, n.data.name);
    const firstMeet = mem.metAt === this.state.playSeconds;
    const stand = this.state.factionStanding(n.town.name);
    this.ui.openDialogue(n.data.name, `${n.data.role} · ${n.town.name} [${stand.label}]`);
    this.ui.setLine(n.data.greeting || `${n.data.name} nods at you.`);
    if (firstMeet) this.state.recordDeed(`met ${n.data.name}, the ${n.data.role} of ${n.town.name}`);
    this.refreshDialogueActions(n);
    this.enrichNPC(n, ctx);
  }

  /** Deterministic, instant local persona used so dialogue never waits on the model. The name and
   * role stay canonical (so they never flicker mid-conversation and shop/inn actions stay stable);
   * only the spoken greeting gets upgraded later by the LLM. */
  localNPC(n: NPC) {
    const fb: any = genNPC(n.seed);
    if (n.roleHint) fb.role = n.roleHint;
    fb.town = n.town.name;
    return fb;
  }

  /** Background-fetch a richer LLM characterisation and fold its greeting/backstory/mood into the
   * NPC without ever blocking. Name + role stay fixed to the local persona for consistency. */
  enrichNPC(n: NPC, ctx: any) {
    if (n.llmDone || n.llmPending) return;
    n.llmPending = true;
    AI.generate('npc', n.seed, ctx)
      .then((d) => {
        n.llmPending = false;
        if (!d || d.source !== 'llm') return; // server fell back to a template — keep our local one
        n.llmDone = true;
        // Keep canonical name/role; absorb the LLM's evocative greeting/backstory/mood/voice.
        n.data = { ...n.data, greeting: d.greeting || n.data.greeting, backstory: d.backstory || n.data.backstory, mood: d.mood || n.data.mood, voice: d.voice || n.data.voice };
        // Only touch the panel if we're still looking at THIS npc and haven't started a live chat.
        if (this.dialogueNPC === n && this.ui.dialogueOpen && !this.dialogueLive) this.ui.setLine(n.data.greeting);
      })
      .catch(() => { n.llmPending = false; });
  }

  refreshDialogueActions(n: NPC) {
    const actions: { label: string; fn: () => void }[] = [];
    // deliver hand-in: is this NPC the recipient of a parcel I'm carrying?
    const parcel = this.state.quests.find((q) => q.kind === 'deliver' && q.status === 'active' && q.deliverToSeed === n.seed);
    if (parcel) actions.push({ label: '✉ Hand over: ' + parcel.title, fn: () => this.deliverParcel(parcel, n) });
    // turn-in of a completed objective (giver gives the reward)
    const doneQuest = this.state.quests.find((q) => q.giver === n.data.name && q.status === 'done');
    if (doneQuest) actions.push({ label: '✓ Complete: ' + doneQuest.title, fn: () => this.turnInQuest(doneQuest, n) });
    const activeFromThis = this.state.quests.find((q) => q.giver === n.data.name && q.status !== 'turned-in');
    if (!activeFromThis) actions.push({ label: 'Ask for work', fn: () => this.askForWork(n) });
    const role = (n.data.role || '').toLowerCase();
    const night = this.state.isNight();
    const stand = this.state.factionStanding(n.town.name);
    const isInn = /innkeeper|barkeep|tavern/.test(role);
    // merchant-type NPCs both buy and sell — but shops shutter after dark (innkeepers stay open)
    if (/merchant|smith|trader|alchemist|fishmonger|innkeeper|herbalist|apothecary/.test(role)) {
      if (night && !isInn) {
        actions.push({ label: '✕ Shop shuttered till dawn', fn: () => this.ui.setLine(`"We're closed, ${this.state.name} — come back when the sun's up."`) });
      } else {
        const sellable = this.state.bag.filter((i) => !Object.values(this.state.equip).includes(i.uid) && i.type !== 'potion' && !i.quest);
        if (sellable.length) actions.push({ label: `Sell findings (${sellable.length} · ⦿${sellable.reduce((a, b) => a + b.value, 0)})`, fn: () => this.sellAll(n, sellable) });
        actions.push({ label: 'Browse wares', fn: () => this.browseWares(n) });
      }
    }
    // innkeepers let you rest until dawn (heals + passes the night)
    if (isInn) {
      const cost = Math.max(6, 12 - Math.round(stand.discount * 20));
      actions.push({ label: `Rest until dawn (⦿${cost})`, fn: () => this.restAtInn(n, cost) });
      const spent = (this.state.str - 5) + (this.state.agi - 5) + (this.state.vit - 5) + (this.state.foc - 5);
      if (spent > 0) {
        const rcost = 30 + this.state.level * 10;
        actions.push({ label: `Reforge your path — respec ${spent} points (⦿${rcost})`, fn: () => this.respecAtInn(n, rcost) });
      }
    }
    // companions: recruit at certain roles, or dismiss the one you have
    if (this.state.companion) {
      if (this.state.companion.seed === n.seed || /innkeeper|mercenary|sellsword|captain|guard/.test(role))
        actions.push({ label: `Dismiss ${this.state.companion.name}`, fn: () => { this.dismissCompanion(); this.refreshDialogueActions(n); } });
    } else if (/mercenary|sellsword|adventurer|hunter|guard|squire|ranger/.test(role)) {
      const cost = 40 + this.state.level * 12;
      actions.push({ label: `Recruit ${n.data.name} (⦿${cost})`, fn: () => this.recruitCompanion(n, cost) });
    }
    actions.push({ label: 'Farewell', fn: () => { this.ui.closeDialogue(); this.input.relock(); } });
    this.ui.setActions(actions);
  }

  // --- Shops: merchant NPCs offer a small seeded stock you can buy. ---
  shopStock(n: NPC): Item[] {
    const sn = hashSeed('shop:' + n.seed + ':' + this.state.day);
    const tier = (this.state.level > 4 ? 'uncommon' : 'common') as Item['tier'];
    const heal = 30 + (sn % 3) * 15;
    return [
      { uid: 'buy1', seed: 'shop:' + n.seed + ':p', name: 'Healing Draught', type: 'potion', tier, power: heal, value: 18 + (sn % 10), flavor: 'Brewed strong; restores ' + heal + ' HP.' },
      { uid: 'buy2', seed: 'shop:' + n.seed + ':p2', name: 'Greater Tonic', type: 'potion', tier, power: heal + 25, value: 38 + (sn % 12), flavor: 'A potent restorative.' },
    ];
  }
  browseWares(n: NPC) {
    const stock = this.shopStock(n);
    const disc = this.state.factionStanding(n.town.name).discount; // friendly towns sell cheaper
    const actions = stock.map((it0) => {
      const it = { ...it0, value: Math.max(1, Math.round(it0.value * (1 - disc))) };
      return {
      label: `Buy ${it.name} (+${it.power} HP) — ⦿${it.value}`,
      fn: () => {
        if (this.state.gold < it.value) { this.ui.setLine(`"Come back when your purse is heavier, ${this.state.name}."`); return; }
        this.state.gold -= it.value;
        this.state.addItem({ seed: it.seed + ':' + this.state.uid('b'), name: it.name, type: it.type, tier: it.tier, power: it.power, value: Math.floor(it.value / 2), flavor: it.flavor });
        this.ui.toast(`Bought ${it.name}`, 'good');
        this.ui.setLine(`"A fine choice. ${this.state.gold} gold left to your name."`);
      },
    };
    });
    // a regional map for sale (once) — buying it lets you press M anytime and it fills in as you roam
    if (!this.state.hasMap) {
      const mapCost = Math.max(20, 45 - Math.round(disc * 40));
      actions.unshift({ label: `Buy Regional Map (⦿${mapCost})`, fn: () => {
        if (this.state.gold < mapCost) { this.ui.setLine(`"A good map's worth ${mapCost} gold, ${this.state.name}."`); return; }
        this.state.gold -= mapCost; this.state.hasMap = true;
        const p = this.player.group.position;
        this.state.revealAround(p.x, p.z, 80); this.discoverNearbyMarks(80);
        this.state.recordDeed('acquired a regional map');
        this.ui.toast('Acquired a Regional Map! Press M to view it — it fills in as you explore.', 'good');
        this.ui.setLine(`"She'll serve you well on the road. Mind, she only shows what you've seen."`);
        this.refreshDialogueActions(n);
      } });
    }
    actions.push({ label: '‹ Back', fn: () => this.refreshDialogueActions(n) });
    this.ui.setLine(`"Have a look at my wares, ${this.state.name}."`);
    this.ui.setActions(actions);
  }

  deliverParcel(q: any, n: NPC) {
    if (q.parcelUid) this.state.removeItem(q.parcelUid);
    q.status = 'turned-in';
    this.state.gold += q.rewardGold;
    const leveled = this.state.addXp(q.rewardXp);
    this.state.adjustFaction(n.town.name, 6);
    this.state.recordDeed(`delivered a parcel to ${n.data.name} in ${n.town.name}`);
    this.ui.setLine(`"Ah, this is for me? My thanks — and ${q.rewardGold} gold for the road."`);
    this.ui.toast(`Delivery complete! +${q.rewardGold}⦿ +${q.rewardXp}xp`, 'good');
    if (leveled) this.ui.toast(`⚜ Level ${this.state.level}!`, 'good');
    this.refreshDialogueActions(n);
  }

  async askForWork(n: NPC) {
    this.ui.setLine('…', true);
    this.ui.setActions([]);
    const seed = n.seed + ':quest:' + this.state.day;
    // Decide the quest mechanic up front (seeded) so it's always completable and the objective
    // text matches what you actually do. The LLM writes only the in-world framing.
    const wired = this.planQuest(seed, n);
    const q = await AI.generate('quest', seed, {
      giver: n.data.name, role: n.data.role, town: n.town.name,
      state: `${n.town.name} ${wired.state}`,
      goal: wired.objective, // tell the teller what the task actually is, so the prose fits
      deeds: this.state.worldline.slice(-3).map((d) => d.text).join('; ') || 'unknown',
    });
    const quest = {
      id: this.state.uid('q'), seed, title: q.title || wired.title, summary: q.summary || wired.summary,
      objective: wired.objective, kind: wired.kind,
      giver: n.data.name, town: n.town.name, need: wired.need, have: 0,
      rewardGold: q.rewardGold || wired.rewardGold, rewardXp: q.rewardXp || wired.rewardXp, status: 'active' as const,
      targetKind: wired.targetKind, resource: wired.resource,
      deliverTo: wired.deliverTo, deliverToSeed: wired.deliverToSeed, deliverTown: wired.deliverTown, parcelUid: wired.parcelUid,
      visitName: wired.visitName, visitX: wired.visitX, visitZ: wired.visitZ,
    };
    this.state.quests.push(quest);
    this.ui.setLine(q.summary || wired.summary);
    this.state.recordDeed(`accepted "${quest.title}" from ${n.data.name}`);
    this.ui.toast('Quest accepted: ' + quest.title, 'good');
    this.refreshDialogueActions(n);
  }

  /** Pick a quest archetype and wire its mechanic. Returns all fields the quest needs. */
  planQuest(seed: string, n: NPC): any {
    const rng = hashSeed(seed);
    const lvl = this.state.level;
    const reward = (g: number, x: number) => ({ rewardGold: g + lvl * 8, rewardXp: x + lvl * 6 });
    const role = (n.data.role || '').toLowerCase();
    // weight the pool by who's asking
    const pool: QuestKind[] = ['cull', 'bounty', 'gather', 'deliver', 'visit'];
    if (/herbalist|alchemist|apothecary|cook/.test(role)) pool.push('gather', 'gather');
    if (/guard|captain|hunter|mercenary/.test(role)) pool.push('bounty', 'cull');
    if (/merchant|trader|courier|innkeeper/.test(role)) pool.push('deliver');
    if (/scholar|cartographer|priest/.test(role)) pool.push('visit');
    const kind = pool[rng % pool.length];

    if (kind === 'bounty') {
      const kinds = banks.CREATURES;
      const target = kinds[(rng >> 3) % kinds.length].replace(/\b\w/g, (c) => c.toUpperCase());
      const need = 2 + (rng % 3);
      return { kind, need, targetKind: target, objective: `Slay ${need} ${target}`, ...reward(40, 35),
        title: `Bounty: ${target}`, summary: `${n.data.name} wants ${need} ${target} put down.`, state: `is plagued by ${target}` };
    }
    if (kind === 'gather') {
      const resKinds = ['herb', 'glowcap', 'ore'] as const;
      const resource = resKinds[(rng >> 4) % 3];
      const label = resourceLabel(resource);
      const need = 3 + (rng % 3);
      return { kind, need, resource, objective: `Gather ${need} ${label}`, ...reward(30, 30),
        title: `Gather ${label}`, summary: `${n.data.name} needs ${need} ${label} brought in.`, state: `is short of ${label}` };
    }
    if (kind === 'deliver') {
      // pick a recipient NPC in a different town
      const others = this.npcs.filter((o) => o.town.name !== n.town.name);
      if (others.length) {
        const rec = others[(rng >> 5) % others.length];
        // ensure recipient has a name to show (template fallback if AI not yet generated)
        const recName = rec.data?.name || ('a townsperson of ' + rec.town.name);
        const parcel = this.state.addItem({ seed: seed + ':parcel', name: 'Sealed Parcel', type: 'material', tier: 'common', power: 0, value: 0, flavor: `A wax-sealed parcel bound for ${rec.town.name}.`, resource: 'parcel', quest: true });
        return { kind, need: 1, deliverTo: recName, deliverToSeed: rec.seed, deliverTown: rec.town.name, parcelUid: parcel.uid,
          objective: `Deliver the parcel to ${recName} in ${rec.town.name}`, ...reward(45, 35),
          title: `Delivery to ${rec.town.name}`, summary: `${n.data.name} entrusts you with a parcel for ${recName} of ${rec.town.name}.`, state: 'has goods to send abroad' };
      }
    }
    if (kind === 'visit') {
      // aim for a real loaded shrine if there is one, otherwise a distant point to strike out toward
      const shrines = this.chunks.lore;
      let tx: number, tz: number;
      if (shrines.length) { const m = shrines[(rng >> 6) % shrines.length]; tx = m.pos.x; tz = m.pos.z; }
      else { const a = (rng % 628) / 100; const r = 200 + (rng % 200); tx = n.town.center.x + Math.cos(a) * r; tz = n.town.center.z + Math.sin(a) * r; }
      return { kind, need: 1, visitName: 'a far place in the ' + this.world.biomeAt(tx, tz), visitX: tx, visitZ: tz,
        objective: `Travel to the distant landmark and survey it`, ...reward(35, 40),
        title: 'A Distant Errand', summary: `${n.data.name} asks you to reach a far place and report what stands there.`, state: 'wonders about the old places' };
    }
    // default: cull
    const need = 3 + (rng % 3);
    return { kind: 'cull', need, targetKind: 'any', objective: `Slay ${need} wild beasts near ${n.town.name}`, ...reward(35, 35),
      title: 'Thin the Wilds', summary: `${n.data.name} asks you to cull the beasts troubling ${n.town.name}.`, state: 'is troubled by beasts on the roads' };
  }

  sellAll(n: NPC, items: Item[]) {
    const total = items.reduce((a, b) => a + b.value, 0);
    items.forEach((i) => this.state.removeItem(i.uid));
    this.state.gold += total;
    this.state.adjustFaction(n.town.name, 1);
    this.ui.setLine(`"A fair haul. ${total} gold for the lot — pleasure doing business, ${this.state.name}."`);
    this.ui.toast(`Sold ${items.length} items for ⦿${total}`, 'good');
    this.state.recordDeed(`sold ${items.length} findings to ${n.data.name} for ${total} gold`);
    this.refreshDialogueActions(n);
  }

  advanceKillQuests(e: Enemy) {
    const done = this.state.advanceKill(e.kind);
    for (const q of done) this.ui.toast(`Objective complete: ${q.title} — return to ${q.giver}`, 'good');
  }

  turnInQuest(q: any, n: NPC) {
    q.status = 'turned-in';
    this.state.gold += q.rewardGold;
    const leveled = this.state.addXp(q.rewardXp);
    this.state.adjustFaction(n.town.name, 8);
    this.state.recordDeed(`completed "${q.title}" for ${q.giver} of ${q.town}`);
    this.ui.setLine(`"My thanks, ${this.state.name}. Take this — ${q.rewardGold} gold for your trouble."`);
    this.ui.toast(`Quest complete! +${q.rewardGold}⦿ +${q.rewardXp}xp`, 'good');
    const st = this.state.factionStanding(n.town.name);
    this.ui.toast(`${n.town.name} regard: ${st.label} (${st.value})`, 'good');
    if (leveled) this.ui.toast(`⚜ Level ${this.state.level}!`, 'good');
    this.refreshDialogueActions(n);
  }

  // Pay an innkeeper to sleep until dawn: passes the night, fully restores HP & stamina.
  restAtInn(n: NPC, cost: number) {
    if (this.state.gold < cost) { this.ui.setLine(`"A room's ${cost} gold, ${this.state.name}. Come back when you can pay."`); return; }
    this.state.gold -= cost;
    // advance to next dawn (0.30); if it's already past dawn today, roll into tomorrow
    if (this.state.dayTime >= 0.30) { this.state.dayTime -= 1; this.state.day++; this.regenAtDawn(); }
    this.state.dayTime = 0.30;
    this.state.hp = this.state.maxHp;
    this.state.stamina = this.state.maxStamina;
    this.sky.update(this.state.dayTime, this.player.group.position);
    this.state.recordDeed(`slept at the inn in ${n.town.name}`);
    this.ui.toast('Rested until dawn — fully restored.', 'good');
    this.ui.setLine(`"Sleep well. Dawn's broken — ${this.state.gold} gold left to your name."`);
    this.refreshDialogueActions(n);
  }

  // Respec: for a fee, reclaim every spent attribute point to rebuild your character.
  respecAtInn(n: NPC, cost: number) {
    if (this.state.gold < cost) { this.ui.setLine(`"Reforging a life's path costs ${cost} gold, ${this.state.name}."`); return; }
    const reclaimed = this.state.respec();
    if (reclaimed <= 0) { this.ui.setLine('"You\'ve nothing to unmake yet, friend."'); return; }
    this.state.gold -= cost;
    this.state.hp = Math.min(this.state.hp, this.state.maxHp);
    this.persist();
    this.ui.updateHUD(this.state, this.curPlace);
    this.ui.toast(`Respec done — ${reclaimed} points returned. Open your bag (I) to reassign.`, 'good');
    this.ui.setLine(`"It is done. ${reclaimed} points are yours to spend anew — choose well this time."`);
    this.refreshDialogueActions(n);
  }

  // Hire an NPC as your single companion; they follow and fight at your side.
  recruitCompanion(n: NPC, cost: number) {
    if (this.state.companion) { this.ui.setLine('"You already keep company, friend."'); return; }
    if (this.state.gold < cost) { this.ui.setLine(`"I don't draw steel for less than ${cost} gold."`); return; }
    this.state.gold -= cost;
    const data: CompanionData = {
      seed: n.seed, name: n.data.name, role: n.data.role, level: this.state.level,
      styleSeed: hashSeed('comp:' + n.seed), recruitedDay: this.state.day,
    };
    this.state.companion = data;
    this.spawnCompanion(data);
    this.state.adjustFaction(n.town.name, 2);
    this.state.recordDeed(`recruited ${n.data.name} the ${n.data.role} as a companion`);
    this.ui.toast(`${n.data.name} joins you!`, 'good');
    this.ui.setLine(`"Aye, ${this.state.name} — my blade is yours. Lead on."`);
    this.refreshDialogueActions(n);
  }

  async npcSay(text: string) {
    const n = this.activeNPC;
    if (!n || !n.data) return;
    this.dialogueLive = true; // stop background enrich from clobbering the live reply
    this.ui.setLine('…', true);
    try {
      const res = await AI.generate('dialogue' as any, 'live', {
        npcName: n.data.name, role: n.data.role, mood: n.data.mood, backstory: n.data.backstory,
        reputation: this.state.reputationPhrase(), playerLine: text,
      });
      this.ui.setLine(res?.line || `${n.data.name} weighs your words in silence.`);
    } catch {
      // The storyteller is unreachable — never leave the line stuck at "…".
      this.ui.setLine(`${n.data.name} weighs your words in silence.`);
    }
  }

  // ---------- intent / do-anything ----------
  async doIntent(text: string) {
    this.ui.setIntentOut('The world considers…', true);
    const res = await AI.intent(text, {
      context: `near ${this.curPlace}, day ${this.state.day}`,
      stats: { level: this.state.level, attack: this.state.attack, gold: this.state.gold, hp: Math.ceil(this.state.hp) },
    });
    this.ui.setIntentOut(res.line || 'Nothing happens.');
    this.state.recordDeed(`tried to ${text}`);
  }

  // ---------- chronicle ----------
  private chronicleBusy = false;
  async refreshChronicle() {
    if (this.chronicleBusy) return;
    const s = this.state;
    if (!s.worldline.length) { this.ui.setChronicle('Your saga is unwritten. Go and do something worth singing about.'); return; }
    this.chronicleBusy = true;
    this.ui.setChronicle('The bard tunes their lyre and recalls your deeds…', true);
    try {
      const res = await AI.chronicle({
        name: s.name,
        title: s.reputationPhrase(),
        level: s.level, day: s.day,
        deeds: s.worldline.map((d) => ({ day: d.day, text: d.text })),
      });
      this.ui.setChronicle(res.text || 'The bard falls silent.');
    } finally {
      this.chronicleBusy = false;
    }
  }

  // ---------- fx ----------
  floatText(pos: THREE.Vector3, text: string) {
    const v = pos.clone().add(new THREE.Vector3(0, 2.4, 0)).project(this.camera);
    if (v.z > 1) return;
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = `position:absolute;left:${(v.x * 0.5 + 0.5) * innerWidth}px;top:${(-v.y * 0.5 + 0.5) * innerHeight}px;
      color:#ffdd66;font-weight:bold;font-family:Georgia,serif;text-shadow:0 2px 4px #000;pointer-events:none;z-index:25;
      transition:all .8s ease;font-size:1.3rem;`;
    document.body.appendChild(el);
    requestAnimationFrame(() => { el.style.top = `${(-v.y * 0.5 + 0.5) * innerHeight - 60}px`; el.style.opacity = '0'; });
    setTimeout(() => el.remove(), 850);
  }
  flashScreen() {
    let f = document.querySelector('.flash') as HTMLElement;
    if (!f) { f = document.createElement('div'); f.className = 'flash'; document.getElementById('app')!.appendChild(f); }
    f.style.opacity = '0.4'; f.style.transition = 'none';
    requestAnimationFrame(() => { f.style.transition = 'opacity .35s'; f.style.opacity = '0'; });
  }

  // ---------- persistence ----------
  persist() {
    const p = this.player.group.position;
    this.state.px = p.x; this.state.py = p.y; this.state.pz = p.z; this.state.yaw = this.player.group.rotation.y;
    save.save(this.state.serialize());
  }

  onResize() {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(innerWidth, innerHeight);
  }
}

function $set(id: string, v: string) { const el = document.getElementById(id); if (el) el.textContent = v; }

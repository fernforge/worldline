import * as THREE from 'three';
import { toonMat } from '../render/gfx';
import { Colliders } from './collision';
import { RNG } from '@shared/rng.js';

// Instanced dungeon interiors. A cave mouth in the overworld opens into one of these: a bounded,
// torch-lit stone hall built deterministically from the cave's seed, populated with lurking
// creatures and a single boss at the far end. Defeating the boss clears the dungeon. The dungeon
// lives at a fixed far-away origin so it never overlaps the streamed overworld; the game teleports
// the player in, swaps to a dungeon-local collider, and teleports them back out on exit.

export const DUNGEON_ORIGIN = new THREE.Vector3(100000, 0, 100000);

export interface Dungeon {
  seed: string;
  group: THREE.Group;
  entrance: THREE.Vector3;
  exit: THREE.Vector3;
  enemySpawns: THREE.Vector3[];
  bossSpawn: THREE.Vector3;
  col: Colliders;
  lights: THREE.Light[];
  width: number;
  depth: number;
  bossName: string;
}

const BOSS_TITLES = ['the Deep-Dweller', 'Warden of the Dark', 'the Hollow King', 'the Gnawing Hunger',
  'Mother of Stone', 'the Sunless Tyrant', 'the Buried Wrath', 'the Pale Sovereign'];

/** Build a dungeon interior from a seed. Wall/pillar solids are registered on the returned collider. */
export function buildDungeon(seed: string, biome = 'mountain'): Dungeon {
  const r = new RNG('dungeon:' + seed);
  const group = new THREE.Group();
  const col = new Colliders();
  const o = DUNGEON_ORIGIN;

  const width = 26 + r.int(0, 14);   // x extent
  const depth = 40 + r.int(0, 24);   // z extent (entrance near z=0, boss at far z)
  const wallH = 6;
  const floorTint = biome === 'snow' ? 0x3a4048 : biome === 'forest' ? 0x2f342c : 0x35322e;
  const wallTint = biome === 'snow' ? 0x4a5058 : 0x44403a;

  // floor
  const floor = new THREE.Mesh(new THREE.BoxGeometry(width, 1, depth), toonMat(floorTint));
  floor.position.set(o.x, o.y - 0.5, o.z + depth / 2); floor.receiveShadow = true;
  group.add(floor);
  // ceiling (subtle, so it reads as enclosed)
  const ceil = new THREE.Mesh(new THREE.BoxGeometry(width, 0.6, depth), toonMat(0x1c1a18));
  ceil.position.set(o.x, o.y + wallH, o.z + depth / 2); group.add(ceil);

  // perimeter walls (boxes for looks; circle colliders along each run for collision)
  const addWall = (cx: number, cz: number, w: number, d: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), toonMat(wallTint));
    m.position.set(o.x + cx, o.y + wallH / 2, o.z + cz); m.castShadow = m.receiveShadow = true; group.add(m);
  };
  const lineSolids = (x0: number, z0: number, x1: number, z1: number) => {
    const len = Math.hypot(x1 - x0, z1 - z0); const steps = Math.max(1, Math.round(len / 2.5));
    for (let i = 0; i <= steps; i++) { const t = i / steps; col.add(o.x + x0 + (x1 - x0) * t, o.z + z0 + (z1 - z0) * t, 1.5); }
  };
  const hx = width / 2;
  addWall(-hx, depth / 2, 1, depth); lineSolids(-hx, 0, -hx, depth);   // left
  addWall(hx, depth / 2, 1, depth); lineSolids(hx, 0, hx, depth);      // right
  addWall(0, depth, width, 1); lineSolids(-hx, depth, hx, depth);      // far (behind boss)
  // near wall has a gap (the entrance) — two stubs flanking it
  addWall(-hx / 2 - 1, 0, width / 2 - 2, 1); lineSolids(-hx, 0, -2, 0);
  addWall(hx / 2 + 1, 0, width / 2 - 2, 1); lineSolids(2, 0, hx, 0);

  // pillars (also solid) for cover and silhouette
  const pillars = 3 + r.int(0, 4);
  for (let i = 0; i < pillars; i++) {
    const px = r.float(-hx + 3, hx - 3), pz = r.float(6, depth - 8);
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 1.0, wallH, 7), toonMat(0x3c3833));
    p.position.set(o.x + px, o.y + wallH / 2, o.z + pz); p.castShadow = true; group.add(p);
    col.add(o.x + px, o.z + pz, 1.1);
    // rubble at the base (decor only)
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.6, 0), toonMat(0x4a463f));
    rock.position.set(o.x + px + r.float(-1, 1), o.y + 0.3, o.z + pz + r.float(-1, 1)); group.add(rock);
  }

  // torches → flickering point lights for atmosphere
  const lights: THREE.Light[] = [];
  const torchAt = (x: number, z: number) => {
    const bracket = new THREE.Mesh(new THREE.IcosahedronGeometry(0.18, 0), toonMat(0xffb24a));
    bracket.position.set(o.x + x, o.y + 3.2, o.z + z); group.add(bracket);
    const l = new THREE.PointLight(0xffa64a, 1.4, 18, 1.6); l.position.copy(bracket.position); group.add(l); lights.push(l);
  };
  for (let z = 6; z < depth; z += 9) { torchAt(-hx + 0.8, z); torchAt(hx - 0.8, z); }
  // a brazier glow behind the boss
  const bz = depth - 5;
  const brazier = new THREE.PointLight(0x66ccff, 1.6, 22, 1.4); brazier.position.set(o.x, o.y + 2.5, o.z + bz); group.add(brazier); lights.push(brazier);

  // entrance/exit pad (where you arrive and where you leave)
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 0.2, 16), toonMat(0x6a5a3a));
  pad.position.set(o.x, o.y + 0.1, o.z + 2.5); group.add(pad);
  const glow = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.12, 8, 20), new THREE.MeshBasicMaterial({ color: 0xffe08a }));
  glow.rotation.x = -Math.PI / 2; glow.position.set(o.x, o.y + 0.25, o.z + 2.5); group.add(glow);

  const entrance = new THREE.Vector3(o.x, o.y, o.z + 4);
  const exit = new THREE.Vector3(o.x, o.y, o.z + 2.5);
  const bossSpawn = new THREE.Vector3(o.x + r.float(-2, 2), o.y, o.z + bz);
  const enemySpawns: THREE.Vector3[] = [];
  const mobs = 3 + r.int(0, 3);
  for (let i = 0; i < mobs; i++) enemySpawns.push(new THREE.Vector3(o.x + r.float(-hx + 3, hx - 3), o.y, o.z + r.float(10, depth - 10)));

  const bossName = 'The ' + biomeBeast(biome, r) + ' ' + r.pick(BOSS_TITLES);
  return { seed, group, entrance, exit, enemySpawns, bossSpawn, col, lights, width, depth, bossName };
}

function biomeBeast(biome: string, r: RNG): string {
  const by: Record<string, string[]> = {
    snow: ['Frostmaw', 'Glacier', 'Rime'], forest: ['Bramble', 'Mosswood', 'Thornback'],
    mountain: ['Granite', 'Stonejaw', 'Cragspawn'], highland: ['Windscarred', 'Tor', 'Heathmother'],
  };
  return r.pick(by[biome] || by.mountain);
}

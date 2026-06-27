import * as THREE from 'three';
import { World, Biome } from './terrain';
import { toonMat } from '../render/gfx';
import { RNG } from '@shared/rng.js';
import { genTownName } from '@shared/content.js';
import { Colliders } from './collision';

// Scatter vegetation/rocks with instancing, build procedural toon towns, and assemble the
// per-CHUNK decor used by the streaming world (trees, rocks, reeds, resource nodes, lore
// shrines, cave mouths). Everything is seeded so a chunk rebuilds identically each visit.

const tmp = new THREE.Object3D();

// --- Terrain-conforming helpers (so settlements sit ON the hills, not floating flat over them) ---

// Up-vector of the ground at (x,z), derived from height samples. The slope is CAPPED so a building
// on a steep hillside tips realistically but never lies down flat on a cliff.
function groundUp(world: World, x: number, z: number, maxTilt = 0.42): THREE.Vector3 {
  const e = 1.6;
  const gx = (world.height(x + e, z) - world.height(x - e, z)) / (2 * e); // dh/dx
  const gz = (world.height(x, z + e) - world.height(x, z - e)) / (2 * e); // dh/dz
  const slope = Math.hypot(gx, gz);
  const cap = Math.tan(maxTilt);
  const s = slope > cap && slope > 0 ? cap / slope : 1;
  return new THREE.Vector3(-gx * s, 1, -gz * s).normalize();
}

// Seat a building group flush on the terrain: align its up-axis to the ground normal (so it TILTS
// into a hill instead of clipping through it), apply its facing yaw around that tilted axis, and
// sink it a touch so the downhill footing doesn't float on a slope.
function seatOnGround(g: THREE.Group, world: World, x: number, z: number, yaw: number, sink = 0.12) {
  const up = groundUp(world, x, z);
  g.quaternion.setFromUnitVectors(_yAxis, up);
  g.rotateY(yaw);
  g.position.set(x, world.height(x, z) - sink, z);
}
const _yAxis = new THREE.Vector3(0, 1, 0);

// A ground disc whose vertices follow the terrain height — the packed-earth town square curves
// with the hill underneath instead of staying a flat plate you walk through.
function conformDisc(world: World, cx: number, cz: number, cy: number, R: number, color: number,
                     segR = 12, segA = 44): THREE.Mesh {
  const positions: number[] = [], indices: number[] = [];
  positions.push(0, world.height(cx, cz) - cy + 0.05, 0); // centre vertex (index 0)
  for (let ri = 1; ri <= segR; ri++) {
    const rad = (R * ri) / segR;
    for (let ai = 0; ai < segA; ai++) {
      const a = (ai / segA) * Math.PI * 2;
      const vx = Math.cos(a) * rad, vz = Math.sin(a) * rad;
      positions.push(vx, world.height(cx + vx, cz + vz) - cy + 0.05, vz);
    }
  }
  const idx = (ri: number, ai: number) => (ri === 0 ? 0 : 1 + (ri - 1) * segA + (ai % segA));
  for (let ai = 0; ai < segA; ai++) indices.push(0, idx(1, ai + 1), idx(1, ai));
  for (let ri = 1; ri < segR; ri++)
    for (let ai = 0; ai < segA; ai++) {
      const a = idx(ri, ai), b = idx(ri, ai + 1), c = idx(ri + 1, ai), d = idx(ri + 1, ai + 1);
      indices.push(a, b, c, b, d, c);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, toonMat(color, { side: THREE.DoubleSide }));
  m.position.set(cx, cy, cz); m.receiveShadow = true;
  return m;
}

// shared geometries (reused across every chunk — never disposed)
const G = {
  trunk: new THREE.CylinderGeometry(0.18, 0.28, 1.6, 5),
  leaf: new THREE.ConeGeometry(1.5, 3.4, 6),
  pine: new THREE.ConeGeometry(1.2, 4.2, 7),
  rock: new THREE.DodecahedronGeometry(0.9, 0),
  reed: new THREE.ConeGeometry(0.05, 1.2, 4),
};

export function scatter(world: World, scene: THREE.Scene, count = 1400, col?: Colliders) {
  // Legacy whole-map scatter (kept for tests / non-streaming use).
  const r = new RNG('scatter:' + world.seed);
  const trunks = new THREE.InstancedMesh(G.trunk, toonMat(0x5a4327), count);
  const leaves = new THREE.InstancedMesh(G.leaf, toonMat(0x37623f), count);
  const rocks = new THREE.InstancedMesh(G.rock, toonMat(0x6e6a63), Math.floor(count / 3));
  trunks.castShadow = leaves.castShadow = rocks.castShadow = true;
  trunks.receiveShadow = leaves.receiveShadow = rocks.receiveShadow = true;
  let ti = 0, ri = 0;
  const leafColor = new THREE.Color();
  for (let i = 0; i < count * 2 && (ti < count || ri < rocks.count); i++) {
    const x = r.float(-world.size / 2 + 5, world.size / 2 - 5);
    const z = r.float(-world.size / 2 + 5, world.size / 2 - 5);
    const h = world.height(x, z);
    if (h < world.waterLevel + 0.3) continue;
    const biome = world.biomeAt(x, z);
    if ((biome === 'forest' || biome === 'meadow') && ti < count) {
      const s = r.float(0.7, 1.5);
      tmp.position.set(x, h + 0.8 * s, z); tmp.scale.setScalar(s); tmp.rotation.set(0, r.float(0, 6.28), 0);
      tmp.updateMatrix(); trunks.setMatrixAt(ti, tmp.matrix);
      tmp.position.set(x, h + 2.4 * s, z);
      tmp.updateMatrix(); leaves.setMatrixAt(ti, tmp.matrix);
      leafColor.setHSL(0.28 + r.float(-0.04, 0.04), 0.4, 0.3 + r.float(-0.05, 0.08));
      leaves.setColorAt(ti, leafColor);
      col?.add(x, z, 0.45 * s);
      ti++;
    } else if ((biome === 'highland' || biome === 'mountain' || biome === 'snow') && ri < rocks.count) {
      const s = r.float(0.6, 2.2);
      tmp.position.set(x, h + 0.3 * s, z); tmp.scale.setScalar(s);
      tmp.rotation.set(r.float(0, 6), r.float(0, 6), r.float(0, 6));
      tmp.updateMatrix(); rocks.setMatrixAt(ri, tmp.matrix);
      col?.add(x, z, 0.7 * s);
      ri++;
    }
  }
  trunks.count = ti; leaves.count = ti; rocks.count = ri;
  if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  scene.add(trunks, leaves, rocks);
}

export interface LoreMarker { pos: THREE.Vector3; seed: string; topic: string; name: string; }

const LORE_TOPICS = [
  'the old war that scarred these lands', 'a god the towns no longer name',
  'the first settlers and what they fled', 'a plague carried on the north wind',
  'the drowned city beneath the lake', 'an oath broken at this very stone',
  'the beasts that woke when the forest was felled', 'a king whose name is now a curse',
  'the comet that fell the year the wells ran black', 'a love buried where no road leads',
  'the road that leads to no town on any map', 'what the miners found and sealed away',
];

function loreSlab(r: RNG): THREE.Group {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.3, 0.9), toonMat(0x5d5650));
  base.position.y = 0.15;
  const slab = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.8, 0.22), toonMat(0x837b71));
  slab.position.y = 1.05; slab.rotation.z = r.float(-0.14, 0.14);
  base.castShadow = slab.castShadow = base.receiveShadow = slab.receiveShadow = true;
  g.add(base, slab);
  return g;
}

/** Legacy whole-map shrine scatter (kept for tests). */
export function scatterLore(world: World, scene: THREE.Scene, count = 24, col?: Colliders): LoreMarker[] {
  const r = new RNG('lore:' + world.seed);
  const markers: LoreMarker[] = [];
  for (let i = 0; i < count * 4 && markers.length < count; i++) {
    const x = r.float(-world.size / 2 + 8, world.size / 2 - 8);
    const z = r.float(-world.size / 2 + 8, world.size / 2 - 8);
    const h = world.height(x, z);
    if (h < world.waterLevel + 0.4) continue;
    const g = loreSlab(r);
    g.position.set(x, h, z); g.rotation.y = r.float(0, 6.28);
    scene.add(g);
    col?.add(x, z, 0.8);
    markers.push({ pos: g.position.clone(), seed: `${world.seed}:lore:${markers.length}`, topic: r.pick(LORE_TOPICS), name: 'a weathered shrine' });
  }
  return markers;
}

// --- Harvestable resource nodes (herbs / glowcaps / ore veins) ---

export type ResourceKind = 'herb' | 'glowcap' | 'ore';
export interface ResourceNode { pos: THREE.Vector3; seed: string; kind: ResourceKind; group: THREE.Group; gone: boolean; }

const RESOURCE_LABEL: Record<ResourceKind, string> = { herb: 'Bloodroot Herb', glowcap: 'Glowcap Mushroom', ore: 'Ore Chunk' };
export function resourceLabel(k: ResourceKind) { return RESOURCE_LABEL[k]; }

function resourceMesh(kind: ResourceKind, r: RNG): THREE.Group {
  const g = new THREE.Group();
  if (kind === 'herb') {
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.5, 4), toonMat(0x4a8a3a));
      blade.position.set(r.float(-0.12, 0.12), 0.25, r.float(-0.12, 0.12));
      blade.rotation.z = r.float(-0.3, 0.3); g.add(blade);
    }
    const flower = new THREE.Mesh(new THREE.IcosahedronGeometry(0.1, 0), toonMat(0xc23a5a));
    flower.position.y = 0.5; g.add(flower);
  } else if (kind === 'glowcap') {
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.4, 6), toonMat(0xddd0b0));
    stalk.position.y = 0.2;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), toonMat(0x5ad0c0));
    cap.position.y = 0.42; g.add(stalk, cap);
  } else {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.35, 0), toonMat(0x6a6258));
    rock.position.y = 0.25;
    for (let i = 0; i < 3; i++) {
      const vein = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), toonMat(0xc8a84a));
      vein.position.set(r.float(-0.25, 0.25), 0.25 + r.float(0, 0.2), r.float(-0.25, 0.25)); g.add(vein);
    }
    g.add(rock);
  }
  g.children.forEach((c) => { (c as THREE.Mesh).castShadow = true; });
  return g;
}

/** Legacy whole-map resource scatter (kept for tests). */
export function scatterResources(world: World, scene: THREE.Scene, count = 60): ResourceNode[] {
  const r = new RNG('res:' + world.seed);
  const nodes: ResourceNode[] = [];
  for (let i = 0; i < count * 5 && nodes.length < count; i++) {
    const x = r.float(-world.size / 2 + 6, world.size / 2 - 6);
    const z = r.float(-world.size / 2 + 6, world.size / 2 - 6);
    const kind = resourceFor(world, x, z);
    if (!kind) continue;
    const group = resourceMesh(kind, r);
    group.position.set(x, world.height(x, z), z);
    group.rotation.y = r.float(0, 6.28);
    scene.add(group);
    nodes.push({ pos: group.position.clone(), seed: `${world.seed}:res:${nodes.length}`, kind, group, gone: false });
  }
  return nodes;
}

function resourceFor(world: World, x: number, z: number): ResourceKind | null {
  const h = world.height(x, z);
  if (h < world.waterLevel + 0.4) return null;
  const b = world.biomeAt(x, z);
  if (b === 'meadow') return 'herb';
  if (b === 'forest') return 'glowcap';
  if (b === 'highland' || b === 'mountain' || b === 'snow') return 'ore';
  return null;
}

// --- Cave mouths (discoverable landmarks set into mountain/highland slopes) ---

export interface CaveMarker { pos: THREE.Vector3; seed: string; group: THREE.Group; biome: Biome; }

function caveMesh(r: RNG): THREE.Group {
  const g = new THREE.Group();
  // a dark mouth (half-sphere recess) framed by a rough rock arch
  const mouth = new THREE.Mesh(new THREE.SphereGeometry(1.5, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x05060a }));
  mouth.scale.set(1, 1.2, 0.6); mouth.position.y = 0.2;
  g.add(mouth);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI - 0.1;
    const boulder = new THREE.Mesh(G.rock, toonMat(r.pick([0x5f5950, 0x6b6358, 0x53504a])));
    const s = r.float(0.8, 1.6);
    boulder.scale.setScalar(s);
    boulder.position.set(Math.cos(a) * 2.2, 0.4 + Math.sin(a) * 2.4, -0.2 + r.float(-0.2, 0.2));
    boulder.rotation.set(r.float(0, 6), r.float(0, 6), r.float(0, 6));
    boulder.castShadow = boulder.receiveShadow = true;
    g.add(boulder);
  }
  return g;
}

// --- Per-chunk decor assembly (the streaming world's content) ---

export interface ChunkDecor {
  group: THREE.Group;
  resources: ResourceNode[];
  lore: LoreMarker[];
  caves: CaveMarker[];
}

/**
 * Build all decor for one square chunk [x0,x0+size]×[z0,z0+size]. Deterministic from the
 * chunk seed; registers solids on `col` tagged with `tag` so they can be removed on unload.
 */
export function buildChunkDecor(world: World, x0: number, z0: number, size: number, col: Colliders, tag: string): ChunkDecor {
  const cxk = Math.floor(x0 / size), czk = Math.floor(z0 / size);
  const r = new RNG(`chunk:${world.seed}:${cxk}:${czk}`);
  const group = new THREE.Group();
  const resources: ResourceNode[] = [];
  const lore: LoreMarker[] = [];
  const caves: CaveMarker[] = [];

  const candidates = Math.floor(size * size * 0.011);
  const trunks = new THREE.InstancedMesh(G.trunk, toonMat(0x5a4327), candidates);
  const leaves = new THREE.InstancedMesh(G.leaf, toonMat(0x37623f), candidates);
  const pines = new THREE.InstancedMesh(G.pine, toonMat(0x2f5238), candidates);
  const rocks = new THREE.InstancedMesh(G.rock, toonMat(0x6e6a63), candidates);
  const reeds = new THREE.InstancedMesh(G.reed, toonMat(0x6f8a3a), candidates);
  for (const m of [trunks, leaves, pines, rocks]) { m.castShadow = true; m.receiveShadow = true; }
  let ti = 0, pi = 0, ri = 0, rdi = 0;
  const leafColor = new THREE.Color();

  for (let i = 0; i < candidates; i++) {
    const x = x0 + r.float(0, size), z = z0 + r.float(0, size);
    const h = world.height(x, z);
    const biome = world.biomeAt(x, z);
    if (biome === 'water') continue;
    if (world.inKeepout(x, z)) continue; // never scatter inside a village footprint
    const nearRiver = world.isRiver(x, z) || h < world.waterLevel + 0.7;
    if (nearRiver) {
      // reeds along the banks (not solid)
      const s = r.float(0.7, 1.5);
      tmp.position.set(x, h + 0.5 * s, z); tmp.scale.set(s, s, s); tmp.rotation.set(0, r.float(0, 6.28), 0);
      tmp.updateMatrix(); reeds.setMatrixAt(rdi++, tmp.matrix);
      continue;
    }
    if (biome === 'meadow' || biome === 'forest') {
      const s = r.float(0.7, 1.5);
      tmp.rotation.set(0, r.float(0, 6.28), 0); tmp.scale.setScalar(s);
      if (biome === 'forest' && r.float(0, 1) < 0.5) {
        // conifer
        tmp.position.set(x, h + 1.4 * s, z); tmp.updateMatrix(); pines.setMatrixAt(pi++, tmp.matrix);
      } else {
        tmp.position.set(x, h + 0.8 * s, z); tmp.updateMatrix(); trunks.setMatrixAt(ti, tmp.matrix);
        tmp.position.set(x, h + 2.4 * s, z); tmp.updateMatrix(); leaves.setMatrixAt(ti, tmp.matrix);
        leafColor.setHSL(0.28 + r.float(-0.05, 0.04), 0.42, 0.28 + r.float(-0.05, 0.08));
        leaves.setColorAt(ti, leafColor); ti++;
      }
      col.add(x, z, 0.45 * s, tag);
    } else if (biome === 'highland' || biome === 'mountain' || biome === 'snow') {
      if (r.float(0, 1) < 0.7) {
        const s = r.float(0.6, 2.4);
        tmp.position.set(x, h + 0.3 * s, z); tmp.scale.setScalar(s);
        tmp.rotation.set(r.float(0, 6), r.float(0, 6), r.float(0, 6));
        tmp.updateMatrix(); rocks.setMatrixAt(ri++, tmp.matrix);
        col.add(x, z, 0.7 * s, tag);
      }
    }
  }
  trunks.count = ti; leaves.count = ti; pines.count = pi; rocks.count = ri; reeds.count = rdi;
  if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  group.add(trunks, leaves, pines, rocks, reeds);

  // resource nodes (a few per chunk)
  const resCount = 2 + r.int(0, 3);
  for (let i = 0; i < resCount; i++) {
    const x = x0 + r.float(2, size - 2), z = z0 + r.float(2, size - 2);
    if (world.inKeepout(x, z)) continue;
    const kind = resourceFor(world, x, z);
    if (!kind) continue;
    const mesh = resourceMesh(kind, r);
    mesh.position.set(x, world.height(x, z), z); mesh.rotation.y = r.float(0, 6.28);
    group.add(mesh);
    resources.push({ pos: mesh.position.clone(), seed: `${world.seed}:res:${cxk}:${czk}:${i}`, kind, group: mesh, gone: false });
  }

  // a lore shrine, rarely
  if (r.float(0, 1) < 0.18) {
    const x = x0 + r.float(6, size - 6), z = z0 + r.float(6, size - 6);
    const h = world.height(x, z);
    if (h > world.waterLevel + 0.4 && !world.inKeepout(x, z)) {
      const g = loreSlab(r);
      g.position.set(x, h, z); g.rotation.y = r.float(0, 6.28);
      group.add(g); col.add(x, z, 0.8, tag);
      lore.push({ pos: g.position.clone(), seed: `${world.seed}:lore:${cxk}:${czk}`, topic: r.pick(LORE_TOPICS), name: 'a weathered shrine' });
    }
  }

  // a cave mouth on any hilly chunk (highland/mountain slopes). Tuned so caves are actually
  // findable: ~1 per ~11 chunks in hill country (nearest to origin ~450u), instead of the old
  // 0.28×slope>4 that yielded ~5 caves across ±3000u (nearest 1.4km — effectively unfindable).
  if (r.float(0, 1) < 0.6) {
    for (let tryi = 0; tryi < 10; tryi++) {
      const x = x0 + r.float(6, size - 6), z = z0 + r.float(6, size - 6);
      const biome = world.biomeAt(x, z);
      if ((biome === 'mountain' || biome === 'highland') && world.slopeAt(x, z) > 1.6 && !world.inKeepout(x, z)) {
        const h = world.height(x, z);
        const g = caveMesh(r);
        g.position.set(x, h, z); g.rotation.y = r.float(0, 6.28);
        group.add(g); col.add(x, z, 1.6, tag);
        caves.push({ pos: new THREE.Vector3(x, h, z), seed: `${world.seed}:cave:${cxk}:${czk}`, group: g, biome });
        break;
      }
    }
  }

  return { group, resources, lore, caves };
}

export type TownTier = 'village' | 'town' | 'city';
export interface GuardPost { pos: THREE.Vector3; archer: boolean; }
export interface TownGate {
  pos: THREE.Vector3;          // where the player stands to be admitted (centre of the opening)
  mesh: THREE.Object3D;        // the swinging gate leaf — rotated aside when opened
  pivotX: number; pivotZ: number;
  colTag: string;             // collider tag for the closed gate (removed on opening)
  radius: number;             // wall ring radius
  open: boolean;
}
export interface Town {
  name: string;
  center: THREE.Vector3;
  group: THREE.Group;
  npcSpots: THREE.Vector3[];
  radius: number;
  mapboard: THREE.Vector3; // a village notice-board you can study to reveal the local map
  tier: TownTier;
  guardPosts: GuardPost[];          // ground defenders (guards / town archers)
  wallArcherPaths: THREE.Vector3[][]; // patrol routes for archers atop the ramparts
  gate?: TownGate;                   // present on walled towns/cities
  dock?: THREE.Vector3;              // a riverside pier — a river-trader works it and barges moor here
}

// A wooden trade barge — a low hull with a short mast and a couple of crates — moored at a dock.
function barge(r: RNG): THREE.Group {
  const g = new THREE.Group();
  const hull = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.9, 5.0), toonMat(0x5a4530));
  hull.position.y = 0.1; hull.castShadow = hull.receiveShadow = true;
  const prow = new THREE.Mesh(new THREE.ConeGeometry(1.1, 1.6, 4), toonMat(0x5a4530));
  prow.rotation.x = Math.PI / 2; prow.rotation.y = Math.PI / 4; prow.position.set(0, 0.1, 3.1); prow.scale.set(1, 1, 0.5);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 3.2), toonMat(0x3a2f26)); mast.position.set(0, 1.7, -0.6);
  const sail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.6, 1.8), toonMat(0xd8cfae)); sail.position.set(0, 2.0, -0.6);
  g.add(hull, prow, mast, sail);
  for (let i = 0; i < 2; i++) {
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), toonMat(r.pick([0x7a5a32, 0x6b4f2a])));
    crate.position.set(r.float(-0.5, 0.5), 0.75, r.float(-1.4, 1.2)); crate.castShadow = true; g.add(crate);
  }
  return g;
}

// A squat stone watchtower (decoration + a perch silhouette) for bigger settlements.
function watchtower(r: RNG): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.5, 6, 8), toonMat(0x8a857c));
  body.position.y = 3; body.castShadow = body.receiveShadow = true;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.6, 0.6, 8), toonMat(0x756f66));
  top.position.y = 6.1;
  // crenellations
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.6, 0.4), toonMat(0x756f66));
    m.position.set(Math.cos(a) * 1.55, 6.6, Math.sin(a) * 1.55); g.add(m);
  }
  const roof = new THREE.Mesh(new THREE.ConeGeometry(1.4, 1.6, 8), toonMat(0x5d4037));
  roof.position.y = 7.4; roof.castShadow = true;
  g.add(body, top, roof);
  return g;
}

// A guardhouse: a small stout stone building with a banner, purely decorative.
function guardhouse(r: RNG): { group: THREE.Group; footprint: number } {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.8, 3), toonMat(0x9a948a));
  body.position.y = 1.4; body.castShadow = body.receiveShadow = true;
  const roof = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.4, 3.4), toonMat(0x5d4037));
  roof.position.y = 3.0;
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.6, 0.1), toonMat(0x3a2a1a));
  door.position.set(0, 0.8, 1.52);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.4), toonMat(0x3a2f26));
  pole.position.set(-1.5, 1.7, 1.4);
  const banner = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.1, 0.7), toonMat(r.pick([0x8a2f2f, 0x2f4a8a, 0x2f6b3a])));
  banner.position.set(-1.45, 2.6, 1.05);
  g.add(body, roof, door, pole, banner);
  return { group: g, footprint: 2.0 };
}

// A weathered notice-board near the well: two posts and a board with a scratched local map.
function mapboardMesh(): THREE.Group {
  const g = new THREE.Group();
  for (const dx of [-0.55, 0.55]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 1.7, 6), toonMat(0x5a3f28));
    post.position.set(dx, 0.85, 0); post.castShadow = true; g.add(post);
  }
  const board = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.95, 0.1), toonMat(0x4a3320));
  board.position.set(0, 1.45, 0); board.castShadow = true; g.add(board);
  const parch = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.78, 0.04), toonMat(0xd9c9a3));
  parch.position.set(0, 1.45, 0.07); g.add(parch);
  // a couple of scratched "routes" + a marker dot to read as a little map
  for (const [y, w, rot] of [[1.6, 0.9, 0.2], [1.35, 0.7, -0.3]] as const) {
    const line = new THREE.Mesh(new THREE.BoxGeometry(w, 0.03, 0.02), toonMat(0x7a5a38));
    line.position.set(0, y, 0.1); line.rotation.z = rot; g.add(line);
  }
  const dot = new THREE.Mesh(new THREE.IcosahedronGeometry(0.05, 0), toonMat(0xb5443a));
  dot.position.set(0.2, 1.5, 0.1); g.add(dot);
  return g;
}

function house(r: RNG): { group: THREE.Group; footprint: number } {
  const g = new THREE.Group();
  const w = r.float(2.6, 4), d = r.float(2.6, 4), wallH = r.float(2.2, 3);
  const wallCol = r.pick([0xb9a88a, 0xc8b79a, 0x9d8c70, 0xd6c4a0]);
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), toonMat(wallCol));
  body.position.y = wallH / 2; body.castShadow = body.receiveShadow = true;
  const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.82, r.float(1.4, 2.2), 4),
    toonMat(r.pick([0x7a3b2e, 0x5d4037, 0x6b4423])));
  roof.position.y = wallH + 0.7; roof.rotation.y = Math.PI / 4; roof.castShadow = true;
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.4, 0.1), toonMat(0x3a2a1a));
  door.position.set(0, 0.7, d / 2 + 0.02);
  const win = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.08), toonMat(0x2a3a4a));
  win.position.set(w / 4, wallH * 0.55, d / 2 + 0.02);
  g.add(body, roof, door, win);
  return { group: g, footprint: Math.max(w, d) * 0.55 };
}

// The village INN: deliberately bigger and a different silhouette than the houses so it reads
// as a landmark at a glance — a two-storey L-shaped lodge with a steep gable roof, a stone
// chimney, warm glowing windows, and a hanging tavern sign on a bracket out front.
function inn(r: RNG): { group: THREE.Group; footprint: number } {
  const g = new THREE.Group();
  const wallCol = 0x8a5a3a; // warm timber — distinct from the pale houses
  const trim = toonMat(0x4a3526);
  const glow = () => new THREE.MeshBasicMaterial({ color: 0xffcf73 }); // lit windows at any hour
  // main hall (long, two storeys)
  const w = 7, d = 5, wallH = 5.2;
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), toonMat(wallCol));
  body.position.y = wallH / 2; body.castShadow = body.receiveShadow = true;
  // a perpendicular wing → L-shaped footprint, unlike the simple boxy houses
  const w2 = 3.4, d2 = 4;
  const wing = new THREE.Mesh(new THREE.BoxGeometry(w2, wallH * 0.82, d2), toonMat(wallCol));
  wing.position.set(w / 2 - 0.4, wallH * 0.41, d / 2 + d2 / 2 - 0.4);
  wing.castShadow = wing.receiveShadow = true;
  // steep long gable roof (prism via a rotated box-ish cone-4)
  const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.92, 2.8, 4), toonMat(0x6b2f24));
  roof.position.y = wallH + 1.2; roof.rotation.y = Math.PI / 4; roof.castShadow = true;
  const wingRoof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w2, d2) * 0.85, 2.0, 4), toonMat(0x6b2f24));
  wingRoof.position.set(wing.position.x, wallH * 0.82 + 0.9, wing.position.z); wingRoof.rotation.y = Math.PI / 4; wingRoof.castShadow = true;
  // stone chimney
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.7, 2.6, 0.7), toonMat(0x6e655c));
  chimney.position.set(-w / 2 + 1, wallH + 1.4, -d / 2 + 1); chimney.castShadow = true;
  // double doors
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.0, 0.12), trim);
  door.position.set(0, 1.0, d / 2 + 0.02);
  g.add(body, wing, roof, wingRoof, chimney, door);
  // warm glowing windows along the front, two rows (storeys)
  for (const wy of [wallH * 0.32, wallH * 0.72]) for (const wx of [-w / 3, 0, w / 3]) {
    if (wx === 0 && wy < wallH * 0.5) continue; // leave room for the door
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.8, 0.08), glow());
    win.position.set(wx, wy, d / 2 + 0.03); g.add(win);
  }
  // hanging sign on a bracket beside the door
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 3.4), trim);
  post.position.set(-w / 2 - 0.5, 1.7, d / 2 + 0.3); g.add(post);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.1, 0.1), trim);
  arm.position.set(-w / 2 + 0.1, 3.2, d / 2 + 0.3); g.add(arm);
  const sign = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.8, 0.08), toonMat(0xc9a14a));
  sign.position.set(-w / 2 + 0.55, 2.7, d / 2 + 0.3); g.add(sign);
  const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.13, 0.3, 8), glow());
  mug.position.set(-w / 2 + 0.55, 2.7, d / 2 + 0.36); g.add(mug);
  return { group: g, footprint: Math.max(w, d) * 0.6 };
}

export function buildTown(world: World, seedKey: string, center2: THREE.Vector2, col?: Colliders): Town {
  const r = new RNG('town:' + seedKey);
  const cx = center2.x, cz = center2.y;
  const cy = world.height(cx, cz);
  const center = new THREE.Vector3(cx, cy, cz);
  const group = new THREE.Group();
  const npcSpots: THREE.Vector3[] = [];
  const guardPosts: GuardPost[] = [];
  const wallArcherPaths: THREE.Vector3[][] = [];

  // Settlement tier: most are villages; some grow into towns (a stockade) and a few into walled cities.
  const tierRoll = r.float(0, 1);
  const tier: TownTier = tierRoll > 0.86 ? 'city' : tierRoll > 0.62 ? 'town' : 'village';
  const houseCount = tier === 'city' ? r.int(16, 24) : tier === 'town' ? r.int(8, 12) : r.int(5, 8);
  const ring = (tier === 'city' ? r.float(18, 24) : tier === 'town' ? r.float(11, 13) : r.float(8, 11));
  const townR = ring + 8;

  // Packed-earth ground under the settlement — sand/gravel/cobble, NOT grass growing through the
  // square. A flat disc laid just over the (flat) town terrain; tint chosen from the surrounding biome.
  {
    const biome = world.biomeAt(cx, cz);
    const groundCol = biome === 'sand' ? 0xcdbd8e : biome === 'snow' ? 0xb9bcc2
      : biome === 'mountain' || biome === 'highland' ? 0x8d857a : 0xb3a585; // gravel / packed dirt
    // the square follows the terrain so on a hill it curves with the ground (no flat plate to clip through)
    group.add(conformDisc(world, cx, cz, cy, townR, groundCol));
    // a few cobble/gravel speckles for texture, each sat on the actual ground
    for (let i = 0; i < (tier === 'village' ? 8 : 16); i++) {
      const a = r.float(0, 6.28), rr = r.float(1, townR - 1);
      const sx = cx + Math.cos(a) * rr, sz = cz + Math.sin(a) * rr;
      const stone = new THREE.Mesh(new THREE.DodecahedronGeometry(r.float(0.12, 0.3), 0), toonMat(r.pick([0x9a948a, 0x847d72, 0xa89a80])));
      stone.position.set(sx, world.height(sx, sz) + 0.08, sz); group.add(stone);
    }
  }

  const well = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.1, 1, 8), toonMat(0x8a857c));
  well.position.set(cx, cy + 0.5, cz); well.castShadow = well.receiveShadow = true;
  group.add(well);
  col?.add(cx, cz, 1.2);

  // Track every placed building footprint so nothing spawns inside anything else (well first).
  const placed: { x: number; z: number; r: number }[] = [{ x: cx, z: cz, r: 2.0 }];
  const overlaps = (x: number, z: number, fr: number, pad = 1.0) =>
    placed.some((p) => { const dx = x - p.x, dz = z - p.z; const rr = p.r + fr + pad; return dx * dx + dz * dz < rr * rr; });

  // The INN goes first (npcSpots[0]) — its keeper always stands at the door. It sits a touch
  // further out so the bigger building has room and stays a clear landmark.
  {
    const a = -Math.PI / 2; // front faces toward the village centre/well
    const rad = ring + 3;
    const ix = cx + Math.cos(a) * rad, iz = cz + Math.sin(a) * rad;
    const { group: ig, footprint } = inn(r);
    seatOnGround(ig, world, ix, iz, -a - Math.PI / 2); // door (built on +Z) faces the centre, tilted to the hill
    group.add(ig);
    col?.add(ix, iz, footprint);
    placed.push({ x: ix, z: iz, r: footprint });
    // door spot: clear of the inn's footprint, toward the centre so the keeper stands out front
    const dx = (cx - ix), dz = (cz - iz), dl = Math.hypot(dx, dz) || 1;
    const sx = ix + (dx / dl) * (footprint + 1.3), sz = iz + (dz / dl) * (footprint + 1.3);
    npcSpots.push(new THREE.Vector3(sx, world.height(sx, sz), sz));
  }
  for (let i = 0; i < houseCount; i++) {
    const { group: h, footprint } = house(r);
    const baseA = (i / houseCount) * Math.PI * 2;
    // try a few staggered spots on the ring until one clears every other building (no more houses-in-houses)
    let hx = 0, hz = 0, ha = 0, ok = false;
    for (let attempt = 0; attempt < 10 && !ok; attempt++) {
      const a = baseA + r.float(-0.18, 0.18);
      const rad = ring + r.float(-2, 4);
      const tx = cx + Math.cos(a) * rad, tz = cz + Math.sin(a) * rad;
      if (!overlaps(tx, tz, footprint)) { hx = tx; hz = tz; ha = a; ok = true; }
    }
    if (!ok) continue; // couldn't fit this house without overlap — leave the gap rather than clip
    seatOnGround(h, world, hx, hz, -ha + Math.PI / 2 + r.float(-0.3, 0.3)); // tilt into the slope, door toward centre
    group.add(h);
    col?.add(hx, hz, footprint);
    placed.push({ x: hx, z: hz, r: footprint });
    // villager stands in FRONT of the door (toward centre), clear of the footprint — never inside a house
    const sx = hx - Math.cos(ha) * (footprint + 1.2), sz = hz - Math.sin(ha) * (footprint + 1.2);
    npcSpots.push(new THREE.Vector3(sx, world.height(sx, sz), sz));
  }

  for (let i = 0; i < 3; i++) {
    let sx = 0, sz = 0, ok = false;
    for (let attempt = 0; attempt < 8 && !ok; attempt++) {
      const a = r.float(0, 6.28), rad = r.float(3, 6);
      const tx = cx + Math.cos(a) * rad, tz = cz + Math.sin(a) * rad;
      if (!overlaps(tx, tz, 1.4, 0.4)) { sx = tx; sz = tz; ok = true; }
    }
    if (!ok) continue;
    const stall = new THREE.Group();
    const top = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.2, 1.6), toonMat(r.pick([0xb5443a, 0x3a6b8a, 0x6b8a3a])));
    top.position.y = 2; top.castShadow = true;
    for (const dx of [-1, 1]) for (const dz of [-0.6, 0.6]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2), toonMat(0x4a3a2a));
      leg.position.set(dx, 1, dz); stall.add(leg);
    }
    stall.add(top); seatOnGround(stall, world, sx, sz, 0); group.add(stall);
    col?.add(sx, sz, 1.0);
    placed.push({ x: sx, z: sz, r: 1.4 });
    npcSpots.push(new THREE.Vector3(sx, world.height(sx, sz), sz + 1.6));
  }

  for (let i = 0; i < 2; i++) {
    const a = r.float(0, 6.28), rad = ring * 0.5;
    const lx = cx + Math.cos(a) * rad, lz = cz + Math.sin(a) * rad, ly = world.height(lx, lz);
    const post = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 3), toonMat(0x3a2f26)); pole.position.y = 1.5; pole.castShadow = true;
    const lamp = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), toonMat(0xffd87a)); lamp.position.y = 3.0;
    post.add(pole, lamp); post.position.set(lx, ly, lz); group.add(post);
    col?.add(lx, lz, 0.3);
  }

  // village mapboard, set a few steps off the well
  const ba = r.float(0, 6.28), brad = 3.2;
  const bx = cx + Math.cos(ba) * brad, bz = cz + Math.sin(ba) * brad, by = world.height(bx, bz);
  const board = mapboardMesh();
  board.position.set(bx, by, bz); board.rotation.y = -ba + Math.PI / 2;
  group.add(board);
  col?.add(bx, bz, 0.7);

  // ---- Guards: every settlement keeps at least one; bigger ones add archers. ----
  // A guard stands a little inside the edge, facing out. (Their NPCs are spawned by the game.)
  const guardN = tier === 'city' ? 3 : tier === 'town' ? 2 : 1;
  for (let i = 0; i < guardN; i++) {
    const a = (i / guardN) * Math.PI * 2 + 0.6;
    const gr = ring + 2;
    const gx = cx + Math.cos(a) * gr, gz = cz + Math.sin(a) * gr;
    guardPosts.push({ pos: new THREE.Vector3(gx, world.height(gx, gz), gz), archer: tier !== 'village' && i === guardN - 1 });
  }

  let gate: TownGate | undefined;
  // ---- Walls + gate for towns/cities (a stockade for towns, a stone wall + gatehouse for cities). ----
  const walled = tier === 'city' || (tier === 'town' && r.float(0, 1) < 0.5);
  if (walled) {
    const wallR = townR + 1.5;
    const wallH = tier === 'city' ? 4.2 : 3.2;
    const stone = tier === 'city';
    const wallMat = toonMat(stone ? 0x8d877c : 0x6b4f32);
    const gateA = -Math.PI / 2; // gate faces -Z
    const segs = 28;
    // A cart-width opening (~4.6u of chord), not a gaping hole — so the swinging leaf can actually
    // cover it and the closed gate genuinely seals the wall (see the filled colliders below).
    const gateW = 4.6;
    const gapHalf = Math.min(0.34, Math.asin(Math.min(0.95, (gateW / 2) / wallR))); // radians of opening at the gate
    const archerPath: THREE.Vector3[] = [];
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      let da = a0 - gateA; while (da > Math.PI) da -= Math.PI * 2; while (da < -Math.PI) da += Math.PI * 2;
      if (Math.abs(da) < gapHalf) continue; // leave the gate gap
      const a = a0 + (Math.PI / segs);
      const wx = cx + Math.cos(a) * wallR, wz = cz + Math.sin(a) * wallR;
      const wy = world.height(wx, wz);
      const segLen = (2 * Math.PI * wallR) / segs + 0.4;
      const seg = new THREE.Mesh(new THREE.BoxGeometry(0.7, wallH, segLen), wallMat);
      seg.position.set(wx, wy + wallH / 2, wz); seg.rotation.y = -a; seg.castShadow = seg.receiveShadow = true;
      group.add(seg);
      // rampart patrol points (sampled around the ring, on top of the wall)
      if (i % 4 === 0) archerPath.push(new THREE.Vector3(wx, wy + wallH + 0.2, wz));
    }
    if (archerPath.length >= 2) wallArcherPaths.push(archerPath);
    // SOLID wall colliders: one small circle per long segment left ~6u gaps you could stroll through.
    // Lay a continuous ring of overlapping colliders (skipping only the gate opening) so the wall is solid.
    {
      const step = 1.3 / wallR; // angular spacing → colliders ~1.3u apart (0.9 radius overlaps to seal)
      for (let aa = 0; aa < Math.PI * 2; aa += step) {
        let da = aa - gateA; while (da > Math.PI) da -= Math.PI * 2; while (da < -Math.PI) da += Math.PI * 2;
        if (Math.abs(da) < gapHalf) continue; // leave the gate opening (sealed separately by gate-tagged colliders)
        col?.add(cx + Math.cos(aa) * wallR, cz + Math.sin(aa) * wallR, 0.9);
      }
    }

    // gateposts + a swinging gate leaf across the opening
    const gpr = wallR;
    const gax = cx + Math.cos(gateA) * gpr, gaz = cz + Math.sin(gateA) * gpr, gay = world.height(gax, gaz);
    // the two opening edges (where the posts stand) and the world-space chord between them
    const hingePa = gateA - gapHalf, otherPa = gateA + gapHalf;
    const hx = cx + Math.cos(hingePa) * gpr, hz = cz + Math.sin(hingePa) * gpr;
    const ox = cx + Math.cos(otherPa) * gpr, oz = cz + Math.sin(otherPa) * gpr;
    for (const [px, pz] of [[hx, hz], [ox, oz]] as const) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(1.0, wallH + 1.2, 1.0), wallMat);
      post.position.set(px, world.height(px, pz) + (wallH + 1.2) / 2, pz); post.castShadow = true;
      group.add(post); col?.add(px, pz, 0.7);
    }
    // a lintel over the gate so it reads as a gatehouse
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(gateW + 1.2, 0.8, 1.2), wallMat);
    lintel.position.set(gax, gay + wallH + 0.4, gaz); lintel.rotation.y = -gateA; group.add(lintel);
    // the gate leaf: hinged at one post, a near-full-width plank that swings inward to admit you
    const leaf = new THREE.Group();
    const leafLen = Math.hypot(ox - hx, oz - hz) - 0.6;
    const plank = new THREE.Mesh(new THREE.BoxGeometry(0.25, wallH, leafLen), toonMat(0x4a3320));
    plank.position.set(0, wallH / 2, leafLen / 2 + 0.3); plank.castShadow = true;
    leaf.add(plank);
    // hinge the leaf at the first post, oriented along the chord toward the other post
    leaf.position.set(hx, gay, hz); leaf.rotation.y = Math.atan2(ox - hx, oz - hz);
    group.add(leaf);
    // SEAL the closed opening: a row of gate-tagged colliders spanning post-to-post. openGate()
    // removes them all by tag, leaving the cart-width gap walkable; until then the wall is solid.
    const gtag = 'gate:' + seedKey;
    const fillN = 4;
    for (let i = 0; i <= fillN; i++) {
      const t = i / fillN;
      col?.add(hx + (ox - hx) * t, hz + (oz - hz) * t, 0.85, gtag);
    }
    gate = { pos: new THREE.Vector3(gax, gay, gaz), mesh: leaf, pivotX: hx, pivotZ: hz, colTag: gtag, radius: wallR, open: false };

    // watchtowers flanking the gate + a guardhouse inside, for cities
    if (tier === 'city') {
      for (const s of [-1, 1]) {
        const ta = gateA + s * 0.9;
        const tx = cx + Math.cos(ta) * wallR, tz = cz + Math.sin(ta) * wallR;
        const tw = watchtower(r); seatOnGround(tw, world, tx, tz, 0); group.add(tw); col?.add(tx, tz, 1.5);
      }
      const gh = guardhouse(r);
      const ga = gateA + Math.PI, grad = ring * 0.5;
      const ghx = cx + Math.cos(ga) * grad, ghz = cz + Math.sin(ga) * grad;
      seatOnGround(gh.group, world, ghx, ghz, -ga); group.add(gh.group); col?.add(ghx, ghz, gh.footprint);
    }
  } else if (tier !== 'village' && r.float(0, 1) < 0.5) {
    // an unwalled town may still post a lone watchtower as a landmark
    const ta = r.float(0, 6.28);
    const tx = cx + Math.cos(ta) * (townR - 1), tz = cz + Math.sin(ta) * (townR - 1);
    const tw = watchtower(r); seatOnGround(tw, world, tx, tz, 0); group.add(tw); col?.add(tx, tz, 1.5);
  }

  // ---- Riverside dock: if a river runs near the settlement, build a pier where river-traders moor. ----
  let dock: THREE.Vector3 | undefined;
  {
    // find the nearest river point in a ring just beyond the town (cheap angular scan)
    let best: { x: number; z: number; d: number } | null = null;
    for (let ai = 0; ai < 24; ai++) {
      const a = (ai / 24) * Math.PI * 2;
      for (let rr = townR + 1; rr <= townR + 26; rr += 2) {
        const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
        if (world.isRiver(x, z)) { if (!best || rr < best.d) best = { x, z, d: rr }; break; }
      }
    }
    if (best) {
      // direction from town centre out to the water; lay a plank pier from the bank over the river
      const dx = best.x - cx, dz = best.z - cz, dl = Math.hypot(dx, dz) || 1;
      const ux = dx / dl, uz = dz / dl;
      const shoreX = best.x - ux * 3.5, shoreZ = best.z - uz * 3.5; // land end (where the trader stands)
      const endX = best.x + ux * 3.0, endZ = best.z + uz * 3.0;     // out over the water (barge moors)
      const deckY = world.waterLevel + 0.5;
      const pierLen = Math.hypot(endX - shoreX, endZ - shoreZ);
      const yaw = Math.atan2(endX - shoreX, endZ - shoreZ);
      const planks = Math.max(4, Math.round(pierLen));
      for (let i = 0; i <= planks; i++) {
        const t = i / planks;
        const px = shoreX + (endX - shoreX) * t, pz = shoreZ + (endZ - shoreZ) * t;
        const plank = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.18, pierLen / planks + 0.1), toonMat(0x6b4f2a));
        plank.position.set(px, deckY, pz); plank.rotation.y = yaw; plank.receiveShadow = true; group.add(plank);
        // support posts every couple of planks, down into the riverbed
        if (i % 2 === 0) {
          for (const s of [-0.85, 0.85]) {
            const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.2), toonMat(0x4a3a2a));
            post.position.set(px - Math.cos(yaw) * s, deckY - 1.1, pz + Math.sin(yaw) * s); group.add(post);
          }
        }
      }
      // moored barge at the far end, a couple of mooring posts and crates on the deck
      const bg = barge(r); bg.position.set(endX + ux * 1.4, world.waterLevel + 0.2, endZ + uz * 1.4); bg.rotation.y = yaw; group.add(bg);
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), toonMat(0x7a5a32));
      crate.position.set(shoreX + ux * 0.6, deckY + 0.4, shoreZ + uz * 0.6); crate.castShadow = true; group.add(crate);
      // the river-trader stands on the bank end of the pier; solid-ish so you bump the crate not them
      dock = new THREE.Vector3(shoreX, world.height(shoreX, shoreZ), shoreZ);
      col?.add(endX, endZ, 1.0); // barge/end is solid
    }
  }

  return { name: genTownName(seedKey), center, group, npcSpots, radius: townR, mapboard: new THREE.Vector3(bx, by, bz), tier, guardPosts, wallArcherPaths, gate, dock };
}

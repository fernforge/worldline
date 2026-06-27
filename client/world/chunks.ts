import * as THREE from 'three';
import { World, Biome } from './terrain';
import { toonGradient } from '../render/gfx';
import { buildChunkDecor, ResourceNode, LoreMarker, CaveMarker } from './decor';
import { Colliders } from './collision';

// Infinite terrain streaming. The world's height/biome field is already an unbounded noise
// function — this manager renders it as a grid of CHUNK-sized tiles around the player, building
// tiles as they come into range and disposing them as they fall out, so you can walk forever.

export const CHUNK = 120;        // world units per chunk
const VIEW = 4;                  // chunks of radius kept loaded (≈ 9×9 tiles)
const KEEP = VIEW + 1;           // hysteresis so edge tiles don't thrash
const SEG = 40;                  // terrain segments per chunk edge

interface Chunk {
  cx: number; cz: number;
  group: THREE.Group;
  resources: ResourceNode[];
  lore: LoreMarker[];
  caves: CaveMarker[];
  tag: string;
}

const SHARED_WATER_MAT = new THREE.MeshToonMaterial({ color: 0x2e5a7a, transparent: true, opacity: 0.8, gradientMap: toonGradient(3) });
const BIOME_COLOR: Record<Biome, number> = {
  water: 0x2e5a7a, sand: 0xcfc08a, meadow: 0x6f9e57, forest: 0x37663f,
  highland: 0x6f7a4e, mountain: 0x6b6358, snow: 0xeef2f6,
};

export class ChunkManager {
  world: World;
  scene: THREE.Scene;
  col: Colliders;
  private chunks = new Map<string, Chunk>();
  private grad = toonGradient(4);
  // aggregated, kept in sync as chunks load/unload — the game reads these each frame
  resources: ResourceNode[] = [];
  lore: LoreMarker[] = [];
  caves: CaveMarker[] = [];
  private lastKey = '';

  constructor(world: World, scene: THREE.Scene, col: Colliders) {
    this.world = world; this.scene = scene; this.col = col;
  }

  private key(cx: number, cz: number) { return cx + ',' + cz; }

  /** Ensure all chunks in range of `p` exist; drop the rest. Cheap (only runs on chunk change). */
  update(p: THREE.Vector3) {
    const pcx = Math.floor(p.x / CHUNK), pcz = Math.floor(p.z / CHUNK);
    const pk = this.key(pcx, pcz);
    if (pk === this.lastKey && this.chunks.size) return;
    this.lastKey = pk;

    for (let dz = -VIEW; dz <= VIEW; dz++)
      for (let dx = -VIEW; dx <= VIEW; dx++) {
        const cx = pcx + dx, cz = pcz + dz;
        if (!this.chunks.has(this.key(cx, cz))) this.load(cx, cz);
      }
    // unload anything beyond KEEP
    for (const [k, c] of this.chunks) {
      if (Math.abs(c.cx - pcx) > KEEP || Math.abs(c.cz - pcz) > KEEP) this.unload(k, c);
    }
  }

  /** Force-load the chunks around a point right now (used at spawn so the ground exists). */
  ensureAround(p: THREE.Vector3) { this.lastKey = ''; this.update(p); }

  /** Rebuild any already-loaded chunks overlapping a circle so freshly-registered town
   *  keep-outs take effect immediately (decor that streamed in before the town is removed). */
  clearDecorIn(x: number, z: number, r: number) {
    for (const [k, c] of [...this.chunks]) {
      const x0 = c.cx * CHUNK, z0 = c.cz * CHUNK;
      // nearest point on the chunk AABB to the circle centre
      const nx = Math.max(x0, Math.min(x, x0 + CHUNK));
      const nz = Math.max(z0, Math.min(z, z0 + CHUNK));
      const dx = x - nx, dz = z - nz;
      if (dx * dx + dz * dz <= r * r) { this.unload(k, c); this.load(c.cx, c.cz); }
    }
  }

  private load(cx: number, cz: number) {
    const x0 = cx * CHUNK, z0 = cz * CHUNK;
    const tag = 'chunk:' + cx + ':' + cz;
    const group = new THREE.Group();
    group.add(this.terrainMesh(x0, z0), this.waterMesh(x0, z0));
    const decor = buildChunkDecor(this.world, x0, z0, CHUNK, this.col, tag);
    group.add(decor.group);
    this.scene.add(group);
    const chunk: Chunk = { cx, cz, group, resources: decor.resources, lore: decor.lore, caves: decor.caves, tag };
    this.chunks.set(this.key(cx, cz), chunk);
    this.resources.push(...decor.resources);
    this.lore.push(...decor.lore);
    this.caves.push(...decor.caves);
  }

  private unload(k: string, c: Chunk) {
    this.scene.remove(c.group);
    this.disposeGroup(c.group);
    this.col.removeArea(c.cx * CHUNK, c.cz * CHUNK, (c.cx + 1) * CHUNK, (c.cz + 1) * CHUNK, c.tag);
    if (c.resources.length) this.resources = this.resources.filter((r) => !c.resources.includes(r));
    if (c.lore.length) this.lore = this.lore.filter((l) => !c.lore.includes(l));
    if (c.caves.length) this.caves = this.caves.filter((v) => !c.caves.includes(v));
    this.chunks.delete(k);
  }

  // Free GPU resources for an unloaded chunk WITHOUT touching geometry/materials that are
  // shared across chunks (the decor geometries in decor.ts, the water geo/material here).
  private disposeGroup(g: THREE.Object3D) {
    g.traverse((o: any) => {
      if (!o.isMesh && !o.isPoints) return;
      if (o.isInstancedMesh) o.dispose?.();                       // frees instance buffers, keeps shared geo
      if (o.geometry && o.geometry.userData?.chunkOwned) o.geometry.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m && m !== SHARED_WATER_MAT) m.dispose?.();
    });
  }

  private _waterGeo = new THREE.PlaneGeometry(CHUNK, CHUNK).rotateX(-Math.PI / 2);

  private waterMesh(x0: number, z0: number): THREE.Mesh {
    const w = new THREE.Mesh(this._waterGeo, SHARED_WATER_MAT);
    w.position.set(x0 + CHUNK / 2, this.world.waterLevel, z0 + CHUNK / 2);
    w.receiveShadow = true;
    return w;
  }

  private terrainMesh(x0: number, z0: number): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(CHUNK, CHUNK, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    geo.userData.chunkOwned = true; // the only big per-chunk geometry we explicitly dispose
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    const rock = new THREE.Color(0x534d44);
    for (let i = 0; i < pos.count; i++) {
      const x = x0 + CHUNK / 2 + pos.getX(i), z = z0 + CHUNK / 2 + pos.getZ(i);
      const h = this.world.height(x, z);
      pos.setY(i, h);
      const biome = this.world.biomeAt(x, z);
      c.setHex(BIOME_COLOR[biome]);
      if ((biome === 'mountain' || biome === 'snow' || biome === 'highland') && this.world.slopeAt(x, z) > 6) c.lerp(rock, 0.5);
      const v = (Math.sin(x * 12.9898 + z * 78.233) * 0.5) * 0.12; // cheap deterministic dither
      c.offsetHSL(0, 0, v);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: this.grad });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x0 + CHUNK / 2, 0, z0 + CHUNK / 2);
    mesh.receiveShadow = true;
    return mesh;
  }
}

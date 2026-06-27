import * as THREE from 'three';
import { toonGradient } from '../render/gfx';
import { hashSeed } from '@shared/rng.js';

// Value-noise fractal terrain. Deterministic from the world seed so the same world
// regenerates identically every session — the foundation the AI narrates over.
//
// This world has real relief: rolling continent + masked MOUNTAIN RANGES (ridged
// multifractal, so they form jagged chains rather than uniform bumps) + winding
// RIVERS carved through the lowland valleys that feed the sea and lakes.

export type Biome = 'meadow' | 'forest' | 'highland' | 'mountain' | 'sand' | 'water' | 'snow';

const BIOME_COLOR: Record<Biome, number> = {
  water: 0x2e5a7a, sand: 0xcfc08a, meadow: 0x6f9e57, forest: 0x37663f,
  highland: 0x6f7a4e, mountain: 0x6b6358, snow: 0xeef2f6,
};

export class World {
  seed: number;
  size: number;
  baseAmp = 24;   // rolling-continent height
  mtnAmp = 62;    // extra height added inside mountain ranges
  waterLevel = 2.2;
  // thresholds (absolute world height) used to classify biomes
  private hHighland = 22;
  private hMountain = 40;
  private hSnow = 60;
  private p: Uint8Array;

  // Settlement keep-out circles. Towns register here when realized so the streamed
  // chunk decor (decor.ts) never scatters trees/rocks inside a village footprint.
  keepouts: { x: number; z: number; r: number }[] = [];
  addKeepout(x: number, z: number, r: number) {
    // de-dupe so re-realizing a region (shouldn't happen, but be safe) doesn't pile up
    if (!this.keepouts.some((k) => k.x === x && k.z === z)) this.keepouts.push({ x, z, r });
  }
  inKeepout(x: number, z: number, pad = 0): boolean {
    for (const k of this.keepouts) {
      const dx = x - k.x, dz = z - k.z, rr = k.r + pad;
      if (dx * dx + dz * dz < rr * rr) return true;
    }
    return false;
  }

  constructor(seed: string | number, size = 900) {
    this.seed = typeof seed === 'number' ? seed : hashSeed(seed);
    this.size = size;
    // permutation table from seed (classic noise gradient lookup)
    this.p = new Uint8Array(512);
    const perm = Array.from({ length: 256 }, (_, i) => i);
    let s = this.seed >>> 0;
    for (let i = 255; i > 0; i--) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const j = s % (i + 1);
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    for (let i = 0; i < 512; i++) this.p[i] = perm[i & 255];
  }

  private fade(t: number) { return t * t * t * (t * (t * 6 - 15) + 10); }
  private lerp(a: number, b: number, t: number) { return a + t * (b - a); }
  private clamp01(t: number) { return t < 0 ? 0 : t > 1 ? 1 : t; }
  private grad(h: number, x: number, y: number) {
    const u = (h & 1) ? x : -x;
    const v = (h & 2) ? y : -y;
    return u + v;
  }
  private noise(x: number, y: number): number {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
    x -= Math.floor(x); y -= Math.floor(y);
    const u = this.fade(x), v = this.fade(y);
    const p = this.p;
    const a = p[X] + Y, b = p[X + 1] + Y;
    return this.lerp(
      this.lerp(this.grad(p[a], x, y), this.grad(p[b], x - 1, y), u),
      this.lerp(this.grad(p[a + 1], x, y - 1), this.grad(p[b + 1], x - 1, y - 1), u),
      v
    );
  }
  private fbm(x: number, y: number, oct = 5): number {
    let amp = 1, freq = 1, sum = 0, norm = 0;
    for (let i = 0; i < oct; i++) {
      sum += amp * this.noise(x * freq, y * freq);
      norm += amp; amp *= 0.5; freq *= 2;
    }
    return sum / norm;
  }
  // ridged multifractal — sharp crests, good for mountains. Returns [0,1].
  private ridged(x: number, y: number, oct = 5): number {
    let amp = 0.5, freq = 1, sum = 0, norm = 0;
    for (let i = 0; i < oct; i++) {
      let n = 1 - Math.abs(this.noise(x * freq, y * freq));
      n *= n;
      sum += amp * n; norm += amp; amp *= 0.5; freq *= 2.1;
    }
    return sum / norm;
  }

  /** Mountain-range mask in [0,1]: large coherent regions where peaks rise. */
  private mountainMask(x: number, z: number): number {
    const m = this.fbm(x * 0.0009 - 300, z * 0.0009 - 300, 3) * 0.5 + 0.5;
    return this.clamp01((m - 0.5) / 0.32);
  }

  /** Signed-ish distance to the nearest river centreline (smaller = closer). */
  private riverField(x: number, z: number): number {
    const warp = this.fbm(x * 0.004 + 11, z * 0.004 + 11, 2) * 0.18;
    return Math.abs(this.fbm(x * 0.0012 + 900, z * 0.0012 + 900, 4) + warp);
  }

  /** Raw land height BEFORE river carving (used internally). */
  private landHeight(x: number, z: number): number {
    const cont = this.fbm(x * 0.0017 + 100, z * 0.0017 + 100, 5);
    const ridged = Math.pow(Math.abs(cont), 0.92) * Math.sign(cont);
    let h = (ridged * 0.5 + 0.5) * this.baseAmp;
    const mask = this.mountainMask(x, z);
    if (mask > 0) {
      const r = this.ridged(x * 0.0026 + 7, z * 0.0026 + 7, 5);
      h += Math.pow(r, 1.3) * this.mtnAmp * mask;
    }
    // flatten the very low areas a touch for walkable valley floors
    if (h < this.waterLevel + 1) h = this.waterLevel - 0.5 + (h - this.waterLevel) * 0.4;
    return h;
  }

  /** True where a river runs (low ground only — rivers wind through valleys, not peaks). */
  isRiver(x: number, z: number): boolean {
    return this.landHeight(x, z) < this.waterLevel + 18 && this.riverField(x, z) < 0.05;
  }

  /** World height at (x,z), with rivers carved in. */
  height(x: number, z: number): number {
    let h = this.landHeight(x, z);
    // carve rivers through the lowlands: a smooth bed that the flat water plane fills
    if (h < this.waterLevel + 18) {
      const rv = this.riverField(x, z);
      const half = 0.05;
      if (rv < half) {
        const t = rv / half;             // 0 at centreline → 1 at bank
        const bed = this.waterLevel - 1.4;
        const carved = bed + (h - bed) * (t * t);
        h = Math.min(h, carved);
      }
    }
    return h;
  }

  moisture(x: number, z: number): number {
    return this.fbm(x * 0.003 - 50, z * 0.003 - 50, 3) * 0.5 + 0.5;
  }

  /** Local steepness (metres of rise over a 5u sample) — used to avoid spawning on cliffs. */
  slopeAt(x: number, z: number): number {
    const h = this.height(x, z);
    return Math.abs(h - this.height(x + 5, z)) + Math.abs(h - this.height(x, z + 5));
  }

  biomeAt(x: number, z: number): Biome {
    const h = this.height(x, z);
    if (h < this.waterLevel) return 'water';
    if (h < this.waterLevel + 1.5) return 'sand';
    if (h > this.hSnow) return 'snow';
    if (h > this.hMountain) return 'mountain';
    if (h > this.hHighland) return 'highland';
    const m = this.moisture(x, z);
    if (m > 0.55) return 'forest';
    return 'meadow';
  }

  /** Build the displaced, vertex-coloured terrain mesh + a water plane. */
  build(): THREE.Group {
    // denser mesh for the bigger world so mountains read crisply
    const seg = Math.min(300, Math.round(this.size / 3.2));
    const geo = new THREE.PlaneGeometry(this.size, this.size, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const h = this.height(x, z);
      pos.setY(i, h);
      const biome = this.biomeAt(x, z);
      c.setHex(BIOME_COLOR[biome]);
      // rock streaks on steep faces so mountains don't look like smooth icing
      if ((biome === 'mountain' || biome === 'snow' || biome === 'highland') && this.slopeAt(x, z) > 6) {
        c.lerp(new THREE.Color(0x534d44), 0.5);
      }
      // subtle per-vertex variation so big flat colours don't look dead
      const v = (this.noise(x * 0.05, z * 0.05) * 0.5 + 0.5 - 0.5) * 0.12;
      c.offsetHSL(0, 0, v);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient(4) });
    const land = new THREE.Mesh(geo, mat);
    land.receiveShadow = true;
    land.castShadow = false;

    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(this.size, this.size),
      new THREE.MeshToonMaterial({ color: 0x2e5a7a, transparent: true, opacity: 0.8, gradientMap: toonGradient(3) })
    );
    water.rotation.x = -Math.PI / 2;
    water.position.y = this.waterLevel;
    water.receiveShadow = true;

    const g = new THREE.Group();
    g.add(land, water);
    g.userData.water = water;
    return g;
  }

  /** A flat-ish, above-water spot to drop a town/spawn, found near a target. */
  findFlatSpot(near = new THREE.Vector2(0, 0), radius = 140): THREE.Vector2 {
    let best = near.clone(), bestScore = Infinity;
    for (let i = 0; i < 320; i++) {
      const a = (i / 320) * Math.PI * 2 * 7;
      const r = (i / 320) * radius;
      const x = near.x + Math.cos(a) * r, z = near.y + Math.sin(a) * r;
      const h = this.height(x, z);
      if (h < this.waterLevel + 1.2 || h > this.hMountain) continue; // dry land, not up a peak
      if (this.isRiver(x, z)) continue;
      const slope = this.slopeAt(x, z);
      if (slope < bestScore) { bestScore = slope; best.set(x, z); if (slope < 0.4) break; }
    }
    return best;
  }
}

// Spatial-hash circle colliders. Cheap enough to register every tree/rock/house/shrine and still
// resolve player movement against thousands of them per frame (only the local cells are checked).

export interface Circle { x: number; z: number; r: number; tag?: string; }

export class Colliders {
  private cell: number;
  private grid = new Map<number, Circle[]>();
  count = 0;

  constructor(cell = 10) { this.cell = cell; }

  private key(cx: number, cz: number) { return (cx + 4096) * 16384 + (cz + 4096); }

  add(x: number, z: number, r: number, tag?: string) {
    const c: Circle = { x, z, r, tag };
    this.count++;
    const minX = Math.floor((x - r) / this.cell), maxX = Math.floor((x + r) / this.cell);
    const minZ = Math.floor((z - r) / this.cell), maxZ = Math.floor((z + r) / this.cell);
    for (let cx = minX; cx <= maxX; cx++)
      for (let cz = minZ; cz <= maxZ; cz++) {
        const k = this.key(cx, cz);
        let b = this.grid.get(k);
        if (!b) this.grid.set(k, (b = []));
        b.push(c);
      }
  }

  /** Remove every collider with the given tag whose cells lie in [minX,maxX]×[minZ,maxZ] (world units). */
  removeArea(minX: number, minZ: number, maxX: number, maxZ: number, tag: string) {
    const c0 = Math.floor(minX / this.cell), c1 = Math.floor(maxX / this.cell);
    const r0 = Math.floor(minZ / this.cell), r1 = Math.floor(maxZ / this.cell);
    for (let cx = c0; cx <= c1; cx++)
      for (let cz = r0; cz <= r1; cz++) {
        const k = this.key(cx, cz);
        const b = this.grid.get(k);
        if (!b) continue;
        const kept = b.filter((c) => c.tag !== tag);
        if (kept.length) this.grid.set(k, kept); else this.grid.delete(k);
        this.count -= b.length - kept.length;
      }
  }

  /** Colliders in the 3x3 block of cells around (x,z). */
  near(x: number, z: number): Circle[] {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    const out: Circle[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const b = this.grid.get(this.key(cx + dx, cz + dz));
        if (b) for (const c of b) out.push(c);
      }
    return out;
  }

  /** Push a moving point of radius selfR out of any overlapping static circle. Mutates+returns out. */
  resolve(x: number, z: number, selfR: number, out: { x: number; z: number }) {
    out.x = x; out.z = z;
    for (let iter = 0; iter < 2; iter++) {
      const list = this.near(out.x, out.z);
      for (const c of list) {
        const dx = out.x - c.x, dz = out.z - c.z;
        const min = c.r + selfR;
        const d2 = dx * dx + dz * dz;
        if (d2 < min * min) {
          if (d2 > 1e-6) {
            const d = Math.sqrt(d2);
            const push = min - d;
            out.x += (dx / d) * push;
            out.z += (dz / d) * push;
          } else {
            out.x += min; // exactly on centre — shove along +x
          }
        }
      }
    }
    return out;
  }

  blocked(x: number, z: number, selfR: number): boolean {
    for (const c of this.near(x, z)) {
      const dx = x - c.x, dz = z - c.z, min = c.r + selfR;
      if (dx * dx + dz * dz < min * min) return true;
    }
    return false;
  }
}

/** Resolve a point against a list of moving actor circles (NPCs/enemies). */
export function pushOutDynamic(
  x: number, z: number, selfR: number,
  actors: Array<{ x: number; z: number; r: number }>,
  out: { x: number; z: number }
) {
  out.x = x; out.z = z;
  for (const a of actors) {
    const dx = out.x - a.x, dz = out.z - a.z;
    const min = a.r + selfR;
    const d2 = dx * dx + dz * dz;
    if (d2 < min * min && d2 > 1e-6) {
      const d = Math.sqrt(d2);
      const push = min - d;
      out.x += (dx / d) * push;
      out.z += (dz / d) * push;
    }
  }
  return out;
}

import * as THREE from 'three';
import type { Sky } from '../render/gfx';
import type { Biome } from './terrain';

// Live weather: a small finite-state system that drifts between conditions, drives
// GPU particle fields (rain / snow) that follow the player, modulates fog + light, and
// throws lightning during storms. Biome biases the next condition (peaks favour snow,
// lowlands favour rain) so the weather feels like it belongs to where you are.

export type Condition = 'clear' | 'cloudy' | 'rain' | 'storm' | 'snow' | 'fog';

interface Profile {
  label: string;
  fogMul: number;   // multiplier on the sky's base fog density
  grey: number;     // how far to pull sky/fog colour toward overcast grey (0..1)
  dim: number;      // how much to dim ambient/hemi light (0..1)
  rain: number;     // rain particle opacity target (0..1)
  snow: number;     // snow particle opacity target (0..1)
  minDur: number; maxDur: number;
}

const PROFILES: Record<Condition, Profile> = {
  clear:  { label: '☀ Clear',  fogMul: 0.8, grey: 0.0,  dim: 0.0,  rain: 0, snow: 0, minDur: 90, maxDur: 200 },
  cloudy: { label: '☁ Cloudy', fogMul: 1.3, grey: 0.35, dim: 0.25, rain: 0, snow: 0, minDur: 70, maxDur: 160 },
  fog:    { label: '🌫 Fog',    fogMul: 4.2, grey: 0.55, dim: 0.3,  rain: 0, snow: 0, minDur: 50, maxDur: 110 },
  rain:   { label: '🌧 Rain',   fogMul: 2.4, grey: 0.55, dim: 0.45, rain: 1, snow: 0, minDur: 60, maxDur: 140 },
  storm:  { label: '⛈ Storm',   fogMul: 3.2, grey: 0.7,  dim: 0.65, rain: 1, snow: 0, minDur: 45, maxDur: 90 },
  snow:   { label: '❄ Snow',    fogMul: 2.6, grey: 0.45, dim: 0.35, rain: 0, snow: 1, minDur: 70, maxDur: 150 },
};

const OVERCAST = new THREE.Color(0x9aa3ad);
const BOX = 46;   // half-width of the particle volume that tracks the player
const TOP = 42;   // particle column height

function makeField(count: number, color: number, size: number): THREE.Points {
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (Math.random() * 2 - 1) * BOX;
    pos[i * 3 + 1] = Math.random() * TOP;
    pos[i * 3 + 2] = (Math.random() * 2 - 1) * BOX;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color, size, transparent: true, opacity: 0, depthWrite: false,
    sizeAttenuation: true, fog: false,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = 2;
  return pts;
}

export class Weather {
  sky: Sky;
  condition: Condition = 'clear';
  private timer = 12;
  private rain: THREE.Points;
  private snow: THREE.Points;
  private fade = { fogMul: 0.8, grey: 0, dim: 0, rain: 0, snow: 0 };
  private wind = 0.4;
  private flash = 0;        // current lightning brightness
  private strikeIn = 6;     // seconds to next strike (storm only)
  private baseFog: number;
  season = 0;               // 0 spring · 1 summer · 2 autumn · 3 winter (biases the next condition)

  constructor(scene: THREE.Scene, sky: Sky) {
    this.sky = sky;
    this.baseFog = (scene.fog as THREE.FogExp2).density;
    this.rain = makeField(1400, 0xaecbe0, 0.16);
    this.snow = makeField(900, 0xffffff, 0.35);
    scene.add(this.rain, this.snow);
  }

  get label() { return PROFILES[this.condition].label; }

  /** Force a condition (used on load / for variety). */
  set(c: Condition) { this.condition = c; const p = PROFILES[c]; this.timer = p.minDur + Math.random() * (p.maxDur - p.minDur); }

  private pickNext(biome: Biome): Condition {
    // weight the next condition by where the player is standing
    const w: Partial<Record<Condition, number>> = { clear: 4, cloudy: 3, fog: 1.5, rain: 2.5, storm: 1, snow: 1 };
    if (biome === 'snow' || biome === 'mountain') { w.snow = 5; w.storm = 0.4; w.rain = 0.6; }
    if (biome === 'water' || biome === 'sand') { w.fog = 3; w.rain = 3; }
    if (biome === 'forest') { w.rain = 3.5; w.fog = 2.2; }
    if (biome === 'meadow') { w.clear = 6; }
    // season bias on top of biome: summer is bright, winter brings snow, spring/autumn are wet
    if (this.season === 0) { w.rain = (w.rain || 0) + 2; w.clear = (w.clear || 0) + 1; }       // spring
    else if (this.season === 1) { w.clear = (w.clear || 0) + 5; w.snow = 0; w.storm = (w.storm || 0) + 1; } // summer
    else if (this.season === 2) { w.fog = (w.fog || 0) + 2.5; w.cloudy = (w.cloudy || 0) + 2; }  // autumn
    else if (this.season === 3) { w.snow = (w.snow || 0) + 5; w.clear = Math.max(1, (w.clear || 0) - 2); } // winter
    // never repeat the same condition twice in a row
    delete w[this.condition];
    const entries = Object.entries(w) as [Condition, number][];
    const total = entries.reduce((a, [, v]) => a + v, 0);
    let r = Math.random() * total;
    for (const [c, v] of entries) { if ((r -= v) <= 0) return c; }
    return 'clear';
  }

  update(dt: number, player: THREE.Vector3, biome: Biome, scene: THREE.Scene) {
    // ---- state machine ----
    this.timer -= dt;
    if (this.timer <= 0) { this.condition = this.pickNext(biome); this.set(this.condition); }
    const p = PROFILES[this.condition];

    // ---- ease the visual parameters toward the active profile ----
    const k = 1 - Math.pow(0.06, dt); // ~smooth transition over a couple seconds
    this.fade.fogMul += (p.fogMul - this.fade.fogMul) * k;
    this.fade.grey += (p.grey - this.fade.grey) * k;
    this.fade.dim += (p.dim - this.fade.dim) * k;
    this.fade.rain += (p.rain - this.fade.rain) * k;
    this.fade.snow += (p.snow - this.fade.snow) * k;

    // ---- fog + sky tint (applied on top of Sky's day/night grade) ----
    const fog = scene.fog as THREE.FogExp2;
    fog.density = this.baseFog * this.fade.fogMul;
    fog.color.lerp(OVERCAST, this.fade.grey * 0.85);
    (scene.background as THREE.Color).lerp(OVERCAST, this.fade.grey * 0.7);
    const dim = 1 - this.fade.dim;
    this.sky.hemi.intensity *= dim;
    this.sky.ambient.intensity *= 0.6 + 0.4 * dim;
    this.sky.sun.intensity *= dim;

    // ---- particle fields follow the player ----
    this.wind += (Math.sin(player.x * 0.01 + player.z * 0.013) - this.wind) * 0.01;
    (this.rain.material as THREE.PointsMaterial).opacity = this.fade.rain * 0.9;
    (this.snow.material as THREE.PointsMaterial).opacity = this.fade.snow;
    this.rain.visible = this.fade.rain > 0.02;
    this.snow.visible = this.fade.snow > 0.02;
    if (this.rain.visible) this.stepField(this.rain, dt, player, 38, this.wind * 6, 7);
    if (this.snow.visible) this.stepField(this.snow, dt, player, 5, this.wind * 4, 2.4);

    // ---- lightning during storms ----
    if (this.condition === 'storm') {
      this.strikeIn -= dt;
      if (this.strikeIn <= 0) { this.flash = 1; this.strikeIn = 4 + Math.random() * 9; }
    }
    if (this.flash > 0) {
      this.flash = Math.max(0, this.flash - dt * 5);
      const f = this.flash * this.flash;
      (scene.background as THREE.Color).lerp(new THREE.Color(0xdfe6f0), f * 0.8);
      this.sky.ambient.intensity += f * 1.6;
      this.sky.hemi.intensity += f * 1.2;
    }
  }

  /** Advance one particle field: fall + wind, wrapped inside a box that tracks the player. */
  private stepField(pts: THREE.Points, dt: number, player: THREE.Vector3, fall: number, drift: number, swirl: number) {
    pts.position.set(player.x, player.y, player.z);
    const pos = pts.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] += drift * dt + Math.sin(arr[i + 1] * 0.3 + i) * swirl * dt * 0.4;
      arr[i + 1] -= fall * dt;
      arr[i + 2] += drift * 0.4 * dt;
      if (arr[i + 1] < -4) {                       // recycle to the top of the column
        arr[i] = (Math.random() * 2 - 1) * BOX;
        arr[i + 1] = TOP - 4;
        arr[i + 2] = (Math.random() * 2 - 1) * BOX;
      }
      // keep within the box horizontally
      if (arr[i] > BOX) arr[i] -= BOX * 2; else if (arr[i] < -BOX) arr[i] += BOX * 2;
      if (arr[i + 2] > BOX) arr[i + 2] -= BOX * 2; else if (arr[i + 2] < -BOX) arr[i + 2] += BOX * 2;
    }
    pos.needsUpdate = true;
  }
}

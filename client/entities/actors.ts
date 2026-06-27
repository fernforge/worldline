import * as THREE from 'three';
import { toonMat } from '../render/gfx';

// Stylized low-poly actors assembled from primitives. Humanoids are procedurally varied (build,
// head size, hats, beards, cloaks…) so a crowd reads as individuals; creatures get real per-kind
// silhouettes instead of a re-tinted human. Everything keeps the same limb rig so one animation
// function (animateHumanoid) drives them all.

export interface Humanoid {
  group: THREE.Group;
  armL: THREE.Object3D; armR: THREE.Object3D;
  legL: THREE.Object3D; legR: THREE.Object3D;
  head: THREE.Object3D;
  phase: number;
  archetype?: string; // 'human' | 'quadruped' | 'serpent' | 'wisp' | 'troll' | 'beetle' | 'winged'
  baseY?: number;     // resting head Y (for idle bob)
  weapon?: THREE.Object3D | null; // the visible equipped-weapon mesh in the right hand
}

export type WeaponKind = 'sword' | 'axe' | 'dagger' | 'mace' | 'spear' | 'bow' | 'staff';

/** Infer a weapon silhouette from a generated item name (falls back to a generic sword). */
export function weaponKindFromName(name: string): WeaponKind {
  const n = (name || '').toLowerCase();
  if (/axe/.test(n)) return 'axe';
  if (/dagger|knife|dirk|shiv/.test(n)) return 'dagger';
  if (/mace|hammer|maul|club|flail/.test(n)) return 'mace';
  if (/spear|lance|pike|glaive|halberd/.test(n)) return 'spear';
  if (/bow/.test(n)) return 'bow';
  if (/staff|rod|wand|scepter|sceptre/.test(n)) return 'staff';
  return 'sword';
}

/**
 * Show (or hide, with kind=null) a weapon mesh in the humanoid's right hand. Built from primitives
 * to match the toon style; parented to the arm pivot so it swings with the existing attack animation.
 */
export function setWeapon(h: Humanoid, kind: WeaponKind | null) {
  if (h.weapon) { h.armR.remove(h.weapon); h.weapon = null; }
  if (!kind) return;
  const steel = toonMat(0xc9d2da), wood = toonMat(0x5a3a22), gold = toonMat(0xc8a84a);
  const g = new THREE.Group();
  // the hand sits at y≈-0.66 in the arm-pivot's local space; build the grip there, blade reaching down/out
  if (kind === 'bow') {
    const limb = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.04, 6, 12, Math.PI * 1.3), wood);
    limb.rotation.z = Math.PI / 2; g.add(limb);
  } else if (kind === 'staff') {
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.7, 6), wood);
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.14, 0), gold); orb.position.y = 0.9;
    g.add(shaft, orb);
  } else if (kind === 'spear') {
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 1.9, 6), wood);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.3, 6), steel); tip.position.y = 1.05;
    g.add(shaft, tip);
  } else {
    // bladed/blunt one-handers: grip + crossguard + head
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.28, 6), wood);
    g.add(grip);
    if (kind === 'axe') {
      const haft = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, 0.9, 6), wood); haft.position.y = 0.35;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.32, 0.34), steel); blade.position.set(0.16, 0.62, 0);
      g.add(haft, blade);
    } else if (kind === 'mace') {
      const haft = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, 0.7, 6), wood); haft.position.y = 0.3;
      const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 0), steel); head.position.y = 0.62;
      g.add(haft, head);
    } else if (kind === 'dagger') {
      const cross = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.05, 0.06), gold); cross.position.y = 0.16;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.5, 0.02), steel); blade.position.y = 0.42;
      g.add(cross, blade);
    } else { // sword
      const cross = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.06, 0.07), gold); cross.position.y = 0.18;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.0, 0.03), steel); blade.position.y = 0.7;
      g.add(cross, blade);
    }
  }
  g.traverse((o: any) => { if (o.isMesh) o.castShadow = true; });
  // place at the hand and angle the weapon forward
  g.position.set(0, -0.66, 0.05);
  g.rotation.x = Math.PI / 2.1; // angle blade toward +Z (the character's facing/forward)
  h.armR.add(g);
  h.weapon = g;
}

export interface Palette { skin: number; cloth: number; hair: number; accent: number; }

export interface HumanoidStyle {
  scale?: number;       // overall height multiplier
  build?: number;       // 0.85..1.25 torso/limb girth
  headScale?: number;   // 0.85..1.2
  hat?: 'none' | 'cap' | 'hood' | 'pointed' | 'wide';
  beard?: boolean;
  hair?: 'short' | 'pony' | 'bald';
  cloak?: boolean;
  satchel?: boolean;
}

export function makeHumanoid(p: Palette, style: HumanoidStyle = {}): Humanoid {
  const scale = style.scale ?? 1;
  const build = style.build ?? 1;
  const headScale = style.headScale ?? 1;
  const g = new THREE.Group();
  const skin = toonMat(p.skin), cloth = toonMat(p.cloth), hair = toonMat(p.hair), accent = toonMat(p.accent);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.55 * build, 0.7, 0.32 * build), cloth);
  torso.position.y = 1.15; torso.castShadow = true; g.add(torso);

  const hips = new THREE.Mesh(new THREE.BoxGeometry(0.5 * build, 0.25, 0.3 * build), accent);
  hips.position.y = 0.78; hips.castShadow = true; g.add(hips);

  const head = new THREE.Group();
  const skull = new THREE.Mesh(new THREE.BoxGeometry(0.34 * headScale, 0.36 * headScale, 0.34 * headScale), skin);
  skull.castShadow = true;
  head.add(skull);
  // hair / scalp
  if (style.hair !== 'bald' && (style.hat === 'none' || style.hat === undefined)) {
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.37 * headScale, 0.16, 0.37 * headScale), hair);
    cap.position.y = 0.18 * headScale; head.add(cap);
  }
  if (style.hair === 'pony') {
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.4, 0.12), hair);
    tail.position.set(0, 0.0, -0.22 * headScale); tail.rotation.x = 0.3; head.add(tail);
  }
  if (style.beard) {
    const beard = new THREE.Mesh(new THREE.BoxGeometry(0.3 * headScale, 0.2, 0.1), hair);
    beard.position.set(0, -0.2 * headScale, 0.17 * headScale); head.add(beard);
  }
  // hats
  if (style.hat && style.hat !== 'none') {
    if (style.hat === 'cap') {
      const c = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.14, 0.4), accent);
      c.position.y = 0.22 * headScale; head.add(c);
    } else if (style.hat === 'wide') {
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 8), accent);
      brim.position.y = 0.22 * headScale;
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 0.22, 8), accent);
      crown.position.y = 0.34 * headScale; head.add(brim, crown);
    } else if (style.hat === 'pointed') {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.5, 7), accent);
      cone.position.y = 0.4 * headScale; head.add(cone);
    } else if (style.hat === 'hood') {
      const hood = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.4, 0.42), cloth);
      hood.position.y = 0.1 * headScale; head.add(hood);
    }
  }
  const headY = 1.72;
  head.position.y = headY; head.scale.setScalar(1); g.add(head);

  // optional cloak: a flat panel down the back
  if (style.cloak) {
    const cloak = new THREE.Mesh(new THREE.BoxGeometry(0.6 * build, 0.95, 0.08), accent);
    cloak.position.set(0, 1.1, -0.2 * build); cloak.castShadow = true; g.add(cloak);
  }
  if (style.satchel) {
    const bag = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.3, 0.14), hair);
    bag.position.set(0.32 * build, 1.0, 0); g.add(bag);
  }

  const mkArm = (side: number) => {
    const pivot = new THREE.Object3D();
    pivot.position.set(side * 0.38 * build, 1.45, 0);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.16 * build, 0.62, 0.16 * build), cloth);
    arm.position.y = -0.31; arm.castShadow = true;
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.16, 0.17), skin);
    hand.position.y = -0.66;
    pivot.add(arm, hand); g.add(pivot); return pivot;
  };
  const mkLeg = (side: number) => {
    const pivot = new THREE.Object3D();
    pivot.position.set(side * 0.15 * build, 0.78, 0);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18 * build, 0.72, 0.18 * build), accent);
    leg.position.y = -0.36; leg.castShadow = true;
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.3), hair);
    foot.position.set(0, -0.74, 0.06);
    pivot.add(leg, foot); g.add(pivot); return pivot;
  };

  const armL = mkArm(-1), armR = mkArm(1), legL = mkLeg(-1), legR = mkLeg(1);
  g.scale.setScalar(scale);
  return { group: g, armL, armR, legL, legR, head, phase: Math.random() * 6.28, archetype: 'human', baseY: headY };
}

// --- Creature archetypes: distinct bodies, same limb rig so the walk cycle still drives them. ---

const ARCHE_OF: Array<[RegExp, string]> = [
  [/wolf|hound|stag|beast|drake|toad|frog|lizard/i, 'quadruped'],
  [/serpent|snake|worm|eel|leech/i, 'serpent'],
  [/wisp|spirit|shade/i, 'wisp'],
  [/troll|giant|golem/i, 'troll'],
  [/beetle|bug|crawler/i, 'beetle'],
  [/harpy|stalker|wretch|lurker/i, 'winged'],
];
export function archetypeFor(kind: string): string {
  for (const [re, a] of ARCHE_OF) if (re.test(kind)) return a;
  return 'winged'; // tall ragged humanoid default for the unknown
}

export function makeCreature(kind: string, p: Palette, scale = 1): Humanoid {
  const arche = archetypeFor(kind);
  const g = new THREE.Group();
  const body = toonMat(p.skin), dark = toonMat(p.cloth), accent = toonMat(p.accent);
  const dummy = () => { const o = new THREE.Object3D(); g.add(o); return o; };
  let armL: THREE.Object3D, armR: THREE.Object3D, legL: THREE.Object3D, legR: THREE.Object3D;
  let head: THREE.Object3D = dummy();
  let baseY = 1.2;

  const legAt = (x: number, z: number, len = 0.7) => {
    const pivot = new THREE.Object3D(); pivot.position.set(x, 0.7, z);
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.14, len, 0.14), dark);
    l.position.y = -len / 2; l.castShadow = true; pivot.add(l); g.add(pivot); return pivot;
  };

  if (arche === 'quadruped') {
    const trunk = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 1.2), body);
    trunk.position.y = 0.95; trunk.castShadow = true; g.add(trunk);
    const neck = new THREE.Group();
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.34, 0.5), body);
    const snout = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.3), dark);
    snout.position.set(0, -0.04, 0.36);
    neck.add(h, snout); neck.position.set(0, 1.15, 0.7); g.add(neck); head = neck;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.6), body);
    tail.position.set(0, 1.0, -0.8); tail.rotation.x = 0.5; g.add(tail);
    legL = legAt(-0.22, 0.55); legR = legAt(0.22, 0.55);   // front
    armL = legAt(-0.22, -0.45); armR = legAt(0.22, -0.45); // back (swing opposite)
    baseY = 1.15;
  } else if (arche === 'serpent') {
    let prev = 0;
    for (let i = 0; i < 5; i++) {
      const seg = new THREE.Mesh(new THREE.BoxGeometry(0.4 - i * 0.05, 0.4 - i * 0.05, 0.5), i % 2 ? dark : body);
      seg.position.set(0, 0.5 + i * 0.05, prev); seg.castShadow = true; g.add(seg); prev -= 0.45;
    }
    const h = new THREE.Group();
    const hm = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.38, 0.5), body);
    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.12, 0.3), dark); jaw.position.set(0, -0.18, 0.3);
    h.add(hm, jaw); h.position.set(0, 0.75, 0.55); g.add(h); head = h;
    armL = dummy(); armR = dummy(); legL = dummy(); legR = dummy();
    baseY = 0.6;
  } else if (arche === 'wisp') {
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.45, 0), accent);
    orb.position.y = 1.4; g.add(orb); head = orb;
    for (let i = 0; i < 4; i++) {
      const mote = new THREE.Mesh(new THREE.TetrahedronGeometry(0.14), body);
      const a = (i / 4) * Math.PI * 2;
      mote.position.set(Math.cos(a) * 0.6, 1.0 + Math.sin(a) * 0.4, Math.sin(a) * 0.6); g.add(mote);
    }
    armL = dummy(); armR = dummy(); legL = dummy(); legR = dummy();
    baseY = 1.4;
  } else if (arche === 'troll') {
    const trunk = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.2, 0.7), body);
    trunk.position.y = 1.5; trunk.castShadow = true; g.add(trunk);
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), body);
    h.position.set(0, 2.25, 0.1); h.castShadow = true; g.add(h); head = h;
    const mkArm = (s: number) => {
      const pv = new THREE.Object3D(); pv.position.set(s * 0.65, 2.05, 0);
      const a = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.0, 0.3), dark); a.position.y = -0.5; a.castShadow = true;
      pv.add(a); g.add(pv); return pv;
    };
    armL = mkArm(-1); armR = mkArm(1);
    legL = legAt(-0.3, 0, 1.0); legR = legAt(0.3, 0, 1.0);
    baseY = 2.25;
  } else if (arche === 'beetle') {
    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.6, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), accent);
    shell.scale.set(1, 0.7, 1.3); shell.position.y = 0.6; shell.castShadow = true; g.add(shell);
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.22, 0.3), dark);
    h.position.set(0, 0.55, 0.7); g.add(h); head = h;
    legL = legAt(-0.5, 0.3, 0.4); legR = legAt(0.5, 0.3, 0.4);
    armL = legAt(-0.5, -0.3, 0.4); armR = legAt(0.5, -0.3, 0.4);
    legAt(-0.5, 0, 0.4); legAt(0.5, 0, 0.4); // middle pair, static
    baseY = 0.6;
  } else { // winged — tall ragged humanoid with wings
    const trunk = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.95, 0.3), body);
    trunk.position.y = 1.35; trunk.castShadow = true; g.add(trunk);
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 0.32), body);
    h.position.y = 2.0; h.castShadow = true; g.add(h); head = h;
    for (const s of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.6, 0.05), dark);
      wing.position.set(s * 0.7, 1.5, -0.1); wing.rotation.z = s * 0.3; g.add(wing);
    }
    const mkArm = (s: number) => {
      const pv = new THREE.Object3D(); pv.position.set(s * 0.34, 1.7, 0);
      const a = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.7, 0.13), dark); a.position.y = -0.35; pv.add(a); g.add(pv); return pv;
    };
    armL = mkArm(-1); armR = mkArm(1);
    legL = legAt(-0.15, 0, 0.8); legR = legAt(0.15, 0, 0.8);
    baseY = 2.0;
  }

  g.scale.setScalar(scale);
  return { group: g, armL, armR, legL, legR, head, phase: Math.random() * 6.28, archetype: arche, baseY };
}

/** Walk/idle animation. speed01 = how fast they're moving (0..1). */
export function animateHumanoid(h: Humanoid, dt: number, speed01: number) {
  h.phase += dt * (4 + speed01 * 8);
  const arche = h.archetype || 'human';
  if (arche === 'serpent') {
    // slither: lateral wave of the whole body, no leg swing
    h.group.rotation.z = Math.sin(h.phase) * 0.12 * (0.4 + speed01);
    h.head && (h.head.rotation.y = Math.sin(h.phase * 1.3) * 0.3);
    return;
  }
  if (arche === 'wisp') {
    const bob = Math.sin(h.phase * 0.8) * 0.12;
    h.head && (h.head.position.y = (h.baseY || 1.4) + bob);
    h.group.rotation.y += dt * 0.6;
    return;
  }
  const swing = (0.15 + speed01 * 0.7) * Math.sin(h.phase);
  h.armL.rotation.x = swing; h.armR.rotation.x = -swing;
  h.legL.rotation.x = -swing; h.legR.rotation.x = swing;
  if (arche === 'winged') { // flap wings via group children near index — gentle bob instead
    h.group.children.forEach((c) => {
      if ((c as any).geometry && (c as any).geometry.parameters && (c as any).geometry.parameters.depth === 0.05) {
        c.rotation.x = Math.sin(h.phase * 2) * 0.3;
      }
    });
  }
  // gentle idle bob on the head
  if (h.head) h.head.position.y = (h.baseY ?? 1.72) + Math.sin(h.phase * 0.5) * 0.012;
}

export function paletteFrom(seedNum: number): Palette {
  const skins = [0xe0b890, 0xc89868, 0xa87850, 0x8a5a3a, 0xf0c8a0, 0xd8a878, 0x9a6a48];
  const cloths = [0x6b4a8a, 0x3a6b8a, 0x8a3a3a, 0x4a7a4a, 0x8a6b3a, 0x5a5a6b, 0x7a4a5a, 0x3a5a5a, 0x6a3a6a, 0x8a5a2a];
  const hairs = [0x2a1a0a, 0x5a3a1a, 0x8a8a8a, 0x3a3a3a, 0x6a4a2a, 0xa08040, 0x1a1a1a];
  const accents = [0x3a2a1a, 0x4a3a2a, 0x2a2a3a, 0x3a3a2a, 0x5a3a3a, 0x2a3a3a];
  const pk = (a: number[], n: number) => a[Math.abs(n) % a.length];
  return { skin: pk(skins, seedNum), cloth: pk(cloths, seedNum >> 3), hair: pk(hairs, seedNum >> 6), accent: pk(accents, seedNum >> 9) };
}

/** Derive a varied humanoid build/accessory style from a seed number. */
export function styleFrom(seedNum: number): HumanoidStyle {
  const n = Math.abs(seedNum);
  const hats: HumanoidStyle['hat'][] = ['none', 'none', 'cap', 'hood', 'wide', 'pointed', 'none'];
  const hairs: HumanoidStyle['hair'][] = ['short', 'short', 'pony', 'bald', 'short'];
  return {
    scale: 0.92 + ((n >> 1) % 5) * 0.045,         // ~0.92..1.10
    build: 0.86 + ((n >> 4) % 6) * 0.07,          // ~0.86..1.21
    headScale: 0.9 + ((n >> 7) % 4) * 0.06,       // ~0.90..1.08
    hat: hats[(n >> 10) % hats.length],
    hair: hairs[(n >> 13) % hairs.length],
    beard: ((n >> 16) % 3) === 0,
    cloak: ((n >> 18) % 4) === 0,
    satchel: ((n >> 20) % 3) === 0,
  };
}

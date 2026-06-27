// Headless construction test: runs the real world/scene-building code (no WebGLRenderer, no render()).
// THREE geometry/material/texture/scene-graph objects all construct fine in Node — only GPU upload
// needs a GL context. This validates terrain.build, decor scatter/buildTown, actors, and Sky.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
async function load(entry) {
  const r = await build({
    entryPoints: [path.join(root, entry)], bundle: true, format: 'esm', write: false, platform: 'node',
    alias: { '@shared': path.join(root, 'shared'), '@': path.join(root, 'client') },
  });
  return import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'));
}

// Minimal browser-ish globals some three paths touch
globalThis.self = globalThis;

const THREE = await load('node_modules/three/build/three.module.js');
const { World } = await load('client/world/terrain.ts');
const { scatter, scatterLore, buildTown, scatterResources, resourceLabel } = await load('client/world/decor.ts');
const { makeHumanoid, makeCreature, animateHumanoid, paletteFrom, styleFrom, archetypeFor } = await load('client/entities/actors.ts');
const { Colliders } = await load('client/world/collision.ts');
const { Sky, toonGradient } = await load('client/render/gfx.ts');

let pass = 0, fail = 0;
function ok(name, fn) { try { fn(); console.log('  ✓', name); pass++; } catch (e) { console.log('  ✗', name, '\n    ', e.stack?.split('\n').slice(0,3).join('\n')); fail++; } }

console.log('scene construction');
const scene = new THREE.Scene();

ok('toonGradient builds a texture', () => {
  const t = toonGradient(4);
  assert(t.image.data.length === 4);
});
ok('terrain.build() produces a displaced, coloured mesh', () => {
  const w = new World('test-seed', 200);
  const g = w.build();
  const land = g.children[0];
  assert(land.geometry.attributes.position.count > 1000, 'has vertices');
  assert(land.geometry.attributes.color, 'has vertex colors');
  assert(land.geometry.attributes.normal, 'has normals');
  scene.add(g);
});
ok('scatter() adds instanced vegetation without throwing', () => {
  const w = new World('test-seed', 200);
  const before = scene.children.length;
  scatter(w, scene, 300);
  assert(scene.children.length > before, 'added instanced meshes');
});
ok('scatterLore() places shrines with seeded topics', () => {
  const w = new World('lore-seed', 200);
  const before = scene.children.length;
  const markers = scatterLore(w, scene, 12);
  assert(markers.length > 0 && markers.length <= 12, 'returns up to N markers');
  assert(scene.children.length > before, 'added shrine groups');
  assert(markers.every((m) => m.seed && m.topic && m.pos), 'markers are well-formed');
  // above water
  assert(markers.every((m) => w.height(m.pos.x, m.pos.z) >= w.waterLevel + 0.3), 'shrines on dry land');
});
ok('buildTown() returns a town with npc spots', () => {
  const w = new World('test-seed', 200);
  const spot = w.findFlatSpot();
  const town = buildTown(w, 'town0', spot);
  assert(town.name && town.group.children.length > 3, 'has buildings');
  assert(town.npcSpots.length > 3, 'has npc stand points');
  assert(typeof town.radius === 'number');
  assert(town.mapboard && Number.isFinite(town.mapboard.x), 'town has a mapboard position');
  assert(town.mapboard.distanceTo(town.center) > 0.5, 'mapboard sits off the town centre');
  assert(['village', 'town', 'city'].includes(town.tier), 'town has a settlement tier');
  assert(Array.isArray(town.guardPosts) && town.guardPosts.length >= 1, 'town has at least one guard post');
  assert(town.guardPosts.every((g) => g.pos && Number.isFinite(g.pos.x) && typeof g.archer === 'boolean'), 'guard posts are well-formed');
  assert(Array.isArray(town.wallArcherPaths), 'town exposes wall-archer patrol paths');
});
ok('buildTown grows walled settlements with gates across seeds', () => {
  const w = new World('walls', 200);
  let sawCity = false, sawGate = false, sawArcher = false;
  for (let i = 0; i < 80; i++) {
    const t = buildTown(w, 'wt' + i, w.findFlatSpot());
    if (t.tier === 'city') sawCity = true;
    if (t.gate) {
      sawGate = true;
      assert(t.gate.colTag && t.gate.mesh && Number.isFinite(t.gate.pivotX), 'gate is well-formed with a collider tag');
      assert(t.gate.open === false, 'gate starts closed');
    }
    if (t.guardPosts.some((g) => g.archer)) sawArcher = true;
  }
  assert(sawCity, 'some settlements become cities over many seeds');
  assert(sawGate, 'walled settlements expose a gate');
  assert(sawArcher, 'larger settlements field archers');
});
ok('a closed gate seals its opening (and opening it frees a walkable gap)', () => {
  const w = new World('seal', 200);
  let tested = false;
  for (let i = 0; i < 120 && !tested; i++) {
    const col = new Colliders();
    const t = buildTown(w, 'sg' + i, w.findFlatSpot(), col);
    if (!t.gate) continue;
    tested = true;
    const before = col.count;
    col.removeArea(t.gate.pos.x - 4.5, t.gate.pos.z - 4.5, t.gate.pos.x + 4.5, t.gate.pos.z + 4.5, t.gate.colTag);
    const removed = before - col.count;
    assert(removed >= 3, 'closed gate is sealed by a row of colliders, removed ' + removed);
    // after opening, the centre of the opening is no longer blocked
    assert(!col.blocked(t.gate.pos.x, t.gate.pos.z, 0.5), 'opened gate leaves a walkable gap');
  }
  assert(tested, 'found a walled town to test the gate seal');
});
ok('a settlement beside a river grows a dock', () => {
  const w = new World('rivertown', 200);
  // find a river cell, then plant a town a short walk inland from it
  let river = null;
  for (let gx = -160; gx <= 160 && !river; gx += 4)
    for (let gz = -160; gz <= 160; gz += 4)
      if (w.isRiver(gx, gz)) { river = { x: gx, z: gz }; break; }
  assert(river, 'the test world has a river somewhere');
  // try centres around the river point until one is on dry land (buildTown will scan back to the water)
  let dockSeen = false;
  for (let i = 0; i < 16 && !dockSeen; i++) {
    const a = (i / 16) * Math.PI * 2;
    const cx = river.x + Math.cos(a) * 16, cz = river.z + Math.sin(a) * 16;
    if (w.isRiver(cx, cz)) continue;
    const t = buildTown(w, 'dock' + i, new THREE.Vector2(cx, cz));
    if (t.dock) {
      dockSeen = true;
      assert(Number.isFinite(t.dock.x) && Number.isFinite(t.dock.z), 'dock has a finite position');
      assert(t.dock.distanceTo(t.center) > 1, 'the dock sits out at the water, off the town centre');
    }
  }
  assert(dockSeen, 'a town placed beside a river builds a dock');
});
ok('makeHumanoid + animateHumanoid run', () => {
  const h = makeHumanoid(paletteFrom(12345), styleFrom(12345));
  assert(h.group.children.length >= 6, 'has body parts');
  for (let i = 0; i < 30; i++) animateHumanoid(h, 0.016, 1);
  assert(Number.isFinite(h.armL.rotation.x), 'arm rotation finite');
});
ok('styleFrom varies between seeds (crowd individuality)', () => {
  const a = styleFrom(1), b = styleFrom(987654);
  const key = (s) => `${s.scale}|${s.build}|${s.hat}|${s.hair}|${s.beard}|${s.cloak}`;
  assert.notEqual(key(a), key(b), 'two seeds produce different builds');
});
ok('town walls are solid all the way round (no walk-through gaps)', () => {
  const w = new World('solidwall', 200);
  let tested = false;
  for (let i = 0; i < 120 && !tested; i++) {
    const col = new Colliders();
    const c = w.findFlatSpot();
    const t = buildTown(w, 'sw' + i, c, col);
    if (!t.gate) continue;
    tested = true;
    const wallR = t.gate.radius;
    // angle of the gate opening (so we can skip it) from the gate position relative to town centre
    const gateAng = Math.atan2(t.gate.pos.z - c.y, t.gate.pos.x - c.x);
    let open = 0, total = 0;
    for (let k = 0; k < 360; k++) {
      const aa = (k / 360) * Math.PI * 2;
      let da = aa - gateAng; while (da > Math.PI) da -= Math.PI * 2; while (da < -Math.PI) da += Math.PI * 2;
      if (Math.abs(da) < 0.32) continue; // skip the gate opening region
      total++;
      const x = c.x + Math.cos(aa) * wallR, z = c.y + Math.sin(aa) * wallR;
      if (!col.blocked(x, z, 0.45)) open++;
    }
    assert(open === 0, `wall has ${open}/${total} walk-through gaps`);
  }
  assert(tested, 'found a walled town to test wall solidity');
});
ok('buildTown registers colliders (solid town)', () => {
  const w = new World('coltown', 200);
  const col = new Colliders();
  buildTown(w, 'ct', w.findFlatSpot(), col);
  assert(col.count > 5, 'houses/well/stalls are solid, got ' + col.count);
});
ok('buildTown never spawns one building inside another', () => {
  for (let s = 0; s < 6; s++) {
    const w = new World('overlap' + s, 240);
    const col = new Colliders();
    const center = w.findFlatSpot();
    buildTown(w, 'ov' + s, center, col);
    // gather unique building-sized colliders (houses/inn/towers/guardhouse) by scanning the area
    const seen = new Map();
    for (let x = center.x - 60; x <= center.x + 60; x += 4)
      for (let z = center.y - 60; z <= center.y + 60; z += 4)
        for (const c of col.near(x, z)) {
          if (c.r >= 1.3 && c.r <= 6 && !c.tag) seen.set(c.x + ',' + c.z + ',' + c.r, c);
        }
    const list = [...seen.values()];
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        assert(d >= a.r + b.r - 0.05, `buildings overlap in seed ${s}: d=${d.toFixed(2)} r=${a.r.toFixed(2)}+${b.r.toFixed(2)}`);
      }
  }
});
ok('makeCreature builds distinct archetypes with the limb rig', () => {
  const seen = new Set();
  for (const kind of ['Frost Wolf', 'Mire Serpent', 'Thorn Wisp', 'Gravel Troll', 'Rot Beetle', 'Ridge Harpy']) {
    const c = makeCreature(kind, paletteFrom(7), 1.1);
    assert(c.group.children.length >= 3, kind + ' has a body');
    assert(c.armL && c.legL && c.head, kind + ' keeps the rig');
    for (let i = 0; i < 10; i++) animateHumanoid(c, 0.016, 1); // must not throw
    seen.add(c.archetype);
  }
  assert(seen.size >= 5, 'at least 5 distinct creature archetypes, got ' + seen.size);
});
ok('scatterResources places biome-appropriate harvest nodes', () => {
  const w = new World('res-seed', 240);
  const nodes = scatterResources(w, scene, 40);
  assert(nodes.length > 0, 'placed some nodes');
  assert(nodes.every((n) => ['herb', 'glowcap', 'ore'].includes(n.kind)), 'valid kinds');
  assert(nodes.every((n) => w.height(n.pos.x, n.pos.z) >= w.waterLevel + 0.3), 'on dry land');
  assert(typeof resourceLabel(nodes[0].kind) === 'string');
});
ok('Sky constructs and updates across a day', () => {
  const s2 = new THREE.Scene();
  const sky = new Sky(s2);
  const c = new THREE.Vector3(0, 0, 0);
  for (let t = 0; t < 1; t += 0.1) sky.update(t, c);
  assert(s2.fog, 'fog set');
  assert(Number.isFinite(sky.sun.intensity), 'sun intensity finite');
});

const { ChunkManager, CHUNK } = await load('client/world/chunks.ts');
const { Weather } = await load('client/world/weather.ts');
const { buildChunkDecor } = await load('client/world/decor.ts');

ok('buildChunkDecor assembles decor + tagged colliders for one chunk', () => {
  const w = new World('chunk-seed');
  const col = new Colliders();
  const before = col.count;
  const d = buildChunkDecor(w, 0, 0, CHUNK, col, 'chunk:0:0');
  assert(d.group.children.length > 0, 'built some decor meshes');
  assert(Array.isArray(d.resources) && Array.isArray(d.lore) && Array.isArray(d.caves), 'returns content lists');
  assert(col.count >= before, 'registered solids');
  col.removeArea(0, 0, CHUNK, CHUNK, 'chunk:0:0');
  assert(col.count <= before + 2, 'tagged colliders removed on unload');
});
ok('cave mouths actually spawn across the world (findable, not vanishingly rare)', () => {
  const w = new World('worldline');
  let caves = 0, chunks = 0, nearest = Infinity;
  for (let cx = -20; cx <= 20; cx++) for (let cz = -20; cz <= 20; cz++) {
    const col = new Colliders();
    const d = buildChunkDecor(w, cx * CHUNK, cz * CHUNK, CHUNK, col, `c:${cx}:${cz}`);
    caves += d.caves.length; chunks++;
    for (const c of d.caves) { const dist = Math.hypot(c.pos.x, c.pos.z); if (dist < nearest) nearest = dist; }
  }
  // pre-fix this region yielded ~3 caves with the nearest ~1.4km away (effectively unfindable).
  assert(caves >= 40, `expected many caves across ${chunks} chunks, got ${caves}`);
  assert(nearest < 1000, `nearest cave should be within ~1km of origin, was ${nearest.toFixed(0)}u`);
});
ok('town keep-outs stop chunk decor scattering inside a village', () => {
  const w = new World('keepout-seed');
  const col = new Colliders();
  // register a keep-out covering the whole chunk → no scattered colliders should land inside
  w.addKeepout(CHUNK / 2, CHUNK / 2, CHUNK);
  assert(w.inKeepout(CHUNK / 2, CHUNK / 2), 'point inside the circle reads as keepout');
  assert(!w.inKeepout(CHUNK * 5, CHUNK * 5), 'distant point is clear');
  const before = col.count;
  const d = buildChunkDecor(w, 0, 0, CHUNK, col, 'chunk:keep');
  assert(col.count === before, 'no decor colliders registered inside a full-chunk keepout (got ' + (col.count - before) + ')');
  assert(d.resources.length === 0, 'no resource nodes inside the village footprint');
});
ok('ChunkManager streams tiles in/out as the player moves', () => {
  const w = new World('stream-seed');
  const s3 = new THREE.Scene();
  const col = new Colliders();
  const cm = new ChunkManager(w, s3, col);
  cm.ensureAround(new THREE.Vector3(0, 0, 0));
  const loaded = cm.chunks.size;
  assert(loaded > 8, 'a neighbourhood of chunks loads (got ' + loaded + ')');
  cm.update(new THREE.Vector3(4000, 0, 4000));
  assert(cm.chunks.size <= loaded + 4, 'chunk count stays bounded while roaming');
  assert(Array.isArray(cm.resources) && Array.isArray(cm.lore), 'aggregates streamed content');
});
ok('Weather constructs, cycles conditions, and drives fog without throwing', () => {
  const s4 = new THREE.Scene();
  const sky = new Sky(s4);
  const wx = new Weather(s4, sky);
  const p = new THREE.Vector3(0, 5, 0);
  wx.set('storm');
  const seen = new Set();
  for (let i = 0; i < 4000; i++) { sky.update(0.3, p); wx.update(0.05, p, 'meadow', s4); seen.add(wx.condition); }
  assert(Number.isFinite(s4.fog.density) && s4.fog.density > 0, 'fog density stays finite/positive');
  assert(seen.size >= 2, 'weather actually changed over time (got ' + seen.size + ')');
  assert(typeof wx.label === 'string' && wx.label.length, 'exposes a HUD label');
});

const { buildDungeon } = await load('client/world/dungeon.ts');
ok('buildDungeon assembles an enclosed hall with spawns, a boss, and wall colliders', () => {
  const d = buildDungeon('cave:42', 'mountain');
  assert(d.group.children.length > 5, 'has floor/ceiling/walls/pillars/torches');
  assert(Array.isArray(d.enemySpawns) && d.enemySpawns.length >= 1, 'has enemy spawns');
  assert(d.bossSpawn && Number.isFinite(d.bossSpawn.x) && Number.isFinite(d.bossSpawn.z), 'has a boss spawn');
  assert(typeof d.bossName === 'string' && d.bossName.length, 'names its boss');
  assert(d.col.count > 0, 'registers solid wall/pillar colliders');
  assert(d.exit && Number.isFinite(d.exit.x) && d.lights.length >= 1, 'has an exit pad and torch lights');
});

const { DUNGEON_ORIGIN } = await load('client/world/dungeon.ts');
ok('dungeon camera clamp keeps the camera inside the room (never punches through a wall)', () => {
  // Mirrors the ray-box clamp in Game.updateCameraFollow's dungeon branch. The bug it guards:
  // the camera used to clamp to overworld world.height at the far-away dungeon origin, shoving it
  // above the ceiling so the player saw the box from outside. Here we prove the clamped camera
  // position stays within the room bounds for every yaw/pitch.
  const d = buildDungeon('cave:cam', 'mountain'), o = DUNGEON_ORIGIN, camDist = 7;
  const m = 0.7, hx = d.width / 2;
  const minB = new THREE.Vector3(o.x - hx + m, o.y + 0.5, o.z + m);
  const maxB = new THREE.Vector3(o.x + hx - m, o.y + 5.2, o.z + d.depth - m);
  // player stands on the entrance pad, ground y = 0
  const p = new THREE.Vector3(o.x, 0, o.z + 4);
  const base = p.clone().add(new THREE.Vector3(0, 2.2, 0));
  for (let yi = 0; yi < 16; yi++) for (let pi = 0; pi <= 6; pi++) {
    const yaw = (yi / 16) * Math.PI * 2, pitch = -0.2 + (pi / 6) * 1.3;
    const off = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(camDist);
    const dir = off.clone().normalize();
    let tExit = camDist;
    for (const ax of ['x', 'y', 'z']) {
      const dv = dir[ax]; if (Math.abs(dv) < 1e-6) continue;
      const t1 = (minB[ax] - base[ax]) / dv, t2 = (maxB[ax] - base[ax]) / dv;
      const tHi = Math.max(t1, t2); if (tHi >= 0) tExit = Math.min(tExit, tHi);
    }
    const dist = Math.max(1.2, tExit - 0.4);
    const cam = base.clone().add(dir.multiplyScalar(dist));
    const eps = 0.5; // tolerance: the 1.2 floor can sit a hair outside when a wall is very close
    assert(cam.x >= minB.x - eps && cam.x <= maxB.x + eps, `cam.x in bounds (yaw ${yi} pitch ${pi})`);
    assert(cam.y >= minB.y - eps && cam.y <= maxB.y + eps, `cam.y below ceiling (yaw ${yi} pitch ${pi})`);
    assert(cam.z >= minB.z - eps && cam.z <= maxB.z + eps, `cam.z in bounds (yaw ${yi} pitch ${pi})`);
  }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

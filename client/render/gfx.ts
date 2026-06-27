import * as THREE from 'three';

// --- Toon / ink aesthetic helpers ---

// A small stepped gradient map gives MeshToonMaterial its banded, illustrated look.
export function toonGradient(steps = 4): THREE.Texture {
  const data = new Uint8Array(steps);
  for (let i = 0; i < steps; i++) data[i] = Math.round((i / (steps - 1)) * 255);
  const tex = new THREE.DataTexture(data, steps, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

const GRAD = toonGradient(4);

export function toonMat(color: THREE.ColorRepresentation, opts: Partial<THREE.MeshToonMaterialParameters> = {}) {
  return new THREE.MeshToonMaterial({ color, gradientMap: GRAD, ...opts });
}

// Cheap, reliable outline via inverted-hull: a back-face black shell slightly scaled along normals.
export function withOutline(mesh: THREE.Mesh, thickness = 0.03): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh);
  const outline = new THREE.Mesh(
    mesh.geometry,
    new THREE.MeshBasicMaterial({ color: 0x0a0a12, side: THREE.BackSide })
  );
  outline.scale.multiplyScalar(1 + thickness);
  outline.position.copy(mesh.position);
  mesh.position.set(0, 0, 0);
  g.add(outline);
  return g;
}

// --- Sky + day/night driver ---

export class Sky {
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  ambient: THREE.AmbientLight;
  scene: THREE.Scene;
  sunMesh: THREE.Mesh;
  moonMesh: THREE.Mesh;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.hemi = new THREE.HemisphereLight(0xbcd4ff, 0x4a3b2a, 0.8);
    scene.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0xffffff, 0.25);
    scene.add(this.ambient);
    this.sun = new THREE.DirectionalLight(0xfff2d6, 1.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const d = 80;
    this.sun.shadow.camera.left = -d; this.sun.shadow.camera.right = d;
    this.sun.shadow.camera.top = d; this.sun.shadow.camera.bottom = -d;
    this.sun.shadow.camera.far = 400;
    this.sun.shadow.bias = -0.0004;
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.sunMesh = new THREE.Mesh(new THREE.SphereGeometry(8, 16, 16), new THREE.MeshBasicMaterial({ color: 0xfff0c0, fog: false }));
    this.moonMesh = new THREE.Mesh(new THREE.SphereGeometry(5, 16, 16), new THREE.MeshBasicMaterial({ color: 0xd8e4ff, fog: false }));
    scene.add(this.sunMesh, this.moonMesh);

    scene.fog = new THREE.FogExp2(0x9fb8d8, 0.0042);
    scene.background = new THREE.Color(0x9fb8d8);
  }

  // t in [0,1) = fraction of the day. 0.25 = dawn, 0.5 = noon, 0.75 = dusk.
  update(t: number, center: THREE.Vector3) {
    const ang = (t - 0.25) * Math.PI * 2; // sun rises at 0.25
    const sx = Math.cos(ang), sy = Math.sin(ang);
    const R = 260;
    this.sun.position.set(center.x + sx * R, sy * R, center.z + R * 0.4);
    this.sun.target.position.copy(center);
    this.sunMesh.position.copy(this.sun.position);
    this.moonMesh.position.set(center.x - sx * R, -sy * R, center.z + R * 0.4);

    const day = Math.max(0, sy); // 0 at horizon/below, 1 at zenith
    this.sun.intensity = 0.15 + day * 1.7;
    this.hemi.intensity = 0.25 + day * 0.7;
    this.ambient.intensity = 0.12 + day * 0.18;

    // colour grade sky/fog across the cycle
    const night = new THREE.Color(0x0c1024), dawn = new THREE.Color(0xe8a06a), noon = new THREE.Color(0x9fb8d8);
    let sky: THREE.Color;
    const horizon = Math.abs(sy) < 0.28 && sy > -0.1;
    if (sy <= 0) sky = night.clone().lerp(dawn, Math.max(0, 1 + sy * 4));
    else if (horizon) sky = dawn.clone().lerp(noon, sy / 0.28);
    else sky = noon;
    (this.scene.fog as THREE.FogExp2).color.copy(sky);
    (this.scene.background as THREE.Color).copy(sky);
    this.sun.color.setHSL(0.09, 0.6, 0.5 + day * 0.4);
    this.sunMesh.visible = sy > -0.1;
    this.moonMesh.visible = sy < 0.1;
  }
}

export function makeRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  r.setPixelRatio(Math.min(devicePixelRatio, 2));
  r.setSize(innerWidth, innerHeight);
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.PCFSoftShadowMap;
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.05;
  return r;
}

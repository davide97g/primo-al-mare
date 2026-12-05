// Boschi, cespugli e massi dell'isola.
// Alberi: le 11 specie fatte in codice per Trash-Me (models/trees.ts), dettagliati vicino alla telecamera e
// sostituiti da sagome semplici lontano (LOD ricostruito quando la telecamera si sposta). Vento: il piede sta fermo,
// la cima ondeggia e le foglie frullano. Massi: scansioni Poly Haven (rocks.glb di Ciamioncino), colorati in shader
// con muschio sopra.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { treeVariants } from "./models/trees";
import { fbm, rng, simplex } from "./noise";
import { GLSL_NOISE } from "./terrain";
import { HALF, World, look } from "./world";

const WIND_VS = /* glsl */ `#include <begin_vertex>
#ifdef USE_INSTANCING
{ vec3 ip = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
  float y = max(0.0, position.y);
  float k = y * y * 0.0035 * uWind;
  float ph = uTime * 1.2 + ip.x * 0.3 + ip.z * 0.2;
  transformed.x += (sin(ph) + 0.3 * sin(ph * 2.7 + 1.0)) * k;
  transformed.z += cos(uTime * 0.9 + ip.z * 0.3) * k * 0.6;
#ifdef USE_COLOR
  float leaf = clamp((color.g - color.r) * 6.0, 0.0, 1.0) * min(1.0, y * 0.5);
  vec3 q = position * 2.5 + ip;
  transformed += leaf * 0.035 * uWind * vec3(sin(uTime * 5.0 + q.y + q.x), 0.5 * sin(uTime * 4.3 + q.z), cos(uTime * 4.7 + q.z + q.x));
#endif
}
#endif`;

function windMat(time: { value: number }, key: string) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
  m.customProgramCacheKey = () => key;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.uniforms.uWind = { value: 1 };
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nuniform float uTime; uniform float uWind;").replace("#include <begin_vertex>", WIND_VS);
  };
  return m;
}

function painted(g: THREE.BufferGeometry, hex: number, shade = true) {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.computeVertexNormals();
  const p = ng.getAttribute("position");
  const c = new THREE.Color(hex);
  const a = new Float32Array(p.count * 3);
  ng.computeBoundingBox();
  const b = ng.boundingBox!;
  for (let i = 0; i < p.count; i++) {
    const t = shade ? 0.7 + 0.45 * ((p.getY(i) - b.min.y) / Math.max(0.01, b.max.y - b.min.y)) : 1;
    a[i * 3] = c.r * t;
    a[i * 3 + 1] = c.g * t;
    a[i * 3 + 2] = c.b * t;
  }
  ng.setAttribute("color", new THREE.BufferAttribute(a, 3));
  for (const k of Object.keys(ng.attributes)) if (k !== "position" && k !== "normal" && k !== "color") ng.deleteAttribute(k);
  return ng;
}

// sagome da lontano, coi colori delle specie
function proxyFor(species: string, h: number, w: number) {
  const trunk = painted(new THREE.CylinderGeometry(w * 0.05, w * 0.07, h * 0.3, 5).translate(0, h * 0.15, 0), 0x5e4030, false);
  if (species === "fir" || species === "cypress" || species === "poplar") {
    const col = species === "fir" ? 0x2f7040 : species === "cypress" ? 0x2b5a30 : 0x4f8f38;
    const rad = species === "fir" ? w * 0.48 : w * 0.42;
    const crown = species === "fir" ? new THREE.ConeGeometry(rad, h * 0.88, 7).translate(0, h * 0.54, 0) : new THREE.SphereGeometry(1, 7, 6).scale(rad, h * 0.45, rad).translate(0, h * 0.55, 0);
    return mergeGeometries([trunk, painted(crown, col)])!;
  }
  const col = species === "birch" ? 0x7fb04a : species === "willow" ? 0x8bb556 : 0x4f8f33;
  const crown = new THREE.IcosahedronGeometry(1, 1).scale(w * 0.5, h * 0.36, w * 0.5).translate(0, h * 0.62, 0);
  return mergeGeometries([trunk, painted(crown, col)])!;
}

function bushGeo() {
  const parts: THREE.BufferGeometry[] = [];
  const cs = [0x3f8f2e, 0x4fa236, 0x5bb33c];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + i;
    const r = 0.25 + (i % 2) * 0.12;
    parts.push(painted(new THREE.SphereGeometry(0.32 + (i % 3) * 0.06, 10, 7).translate(Math.cos(a) * r, 0.3 + (i % 2) * 0.12, Math.sin(a) * r), cs[i % 3]));
  }
  parts.push(painted(new THREE.SphereGeometry(0.38, 10, 7).translate(0, 0.55, 0), cs[2]));
  for (let i = 0; i < 5; i++) parts.push(painted(new THREE.SphereGeometry(0.045, 5, 4).translate(Math.cos(i * 2.1) * 0.42, 0.45 + (i % 2) * 0.2, Math.sin(i * 2.1) * 0.42), 0xe2433a, false));
  return mergeGeometries(parts)!.scale(2.2, 2.2, 2.2);
}

export class Vegetation {
  group = new THREE.Group();
  private time = { value: 0 };
  private near: THREE.InstancedMesh[] = [];
  private far: THREE.InstancedMesh[] = [];
  private mats: Float32Array[] = []; // per variante: matrici di tutte le sue istanze
  private pos: Float32Array[] = []; // x, z
  private last = new THREE.Vector2(1e9, 1e9);
  private R: number;

  constructor(private w: World, opts: { lite: boolean; shadows: boolean }) {
    this.R = opts.lite ? 140 : 270;
    const V = treeVariants();
    const r = rng(w.seed * 77 + 1);
    const nF = simplex(w.seed * 5 + 23);
    const nS = simplex(w.seed * 5 + 31);
    const total = Math.round((opts.lite ? 9000 : 17000) * look(w.map).trees);
    const bins: number[][] = V.map(() => []);
    const tmp = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const sc = new THREE.Vector3();
    const pv = new THREE.Vector3();
    // vicinanza ai laghi (per i salici)
    const nearLake = (x: number, z: number) => {
      for (const [dx, dz] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]]) if (w.lakeOf[w.cellIndex(x + dx, z + dz)] >= 0) return true;
      return false;
    };
    const pick = (species: string[]) => {
      const cand = V.map((v, i) => [v, i] as const).filter(([v]) => species.includes(v.species));
      let s = cand.reduce((a, [v]) => a + v.weight, 0) * r();
      for (const [v, i] of cand) if ((s -= v.weight) <= 0) return i;
      return cand[0][1];
    };
    let placed = 0;
    for (let t = 0; t < 260000 && placed < total; t++) {
      const x = (r() * 2 - 1) * HALF * 0.92;
      const z = (r() * 2 - 1) * HALF * 0.92;
      const h = w.height(x, z);
      if (h < 2.5 || w.lakeOf[w.cellIndex(x, z)] >= 0) continue;
      const [gx, gz] = w.gradient(x, z);
      const slope = Math.hypot(gx, gz);
      const hn = h / w.maxH;
      if (slope > 0.62 || hn > 0.66) continue;
      const dens = fbm(nF, x / 140, z / 140, 3);
      if (dens < 0.05 - hn * 0.3 && r() > 0.06) continue;
      // boschetti della stessa specie: il rumore sceglie la famiglia
      const grove = fbm(nS, x / 90, z / 90, 2);
      let i: number;
      if (nearLake(x, z) && r() < 0.6) i = pick(["willow", "poplar", "birch"]);
      else if (hn > 0.36 || (hn > 0.22 && grove > 0)) i = pick(["fir"]);
      else if (h < 14 && grove > 0.15) i = pick(["cypress", "poplar"]);
      else if (grove < -0.2) i = pick(["birch"]);
      else i = pick(["oak", "oak", "fir", "poplar"]);
      const s = 0.75 + r() * 0.55;
      e.set((r() - 0.5) * 0.1, r() * 6.283, (r() - 0.5) * 0.1);
      tmp.compose(pv.set(x, h - 0.25, z), q.setFromEuler(e), sc.set(s, s * (0.9 + r() * 0.25), s));
      bins[i].push(...tmp.elements);
      placed++;
    }
    const nearMat = windMat(this.time, "veg-near");
    const farMat = windMat(this.time, "veg-far");
    V.forEach((v, i) => {
      const m = new Float32Array(bins[i]);
      this.mats.push(m);
      const n = m.length / 16;
      const p = new Float32Array(n * 2);
      for (let k = 0; k < n; k++) {
        p[k * 2] = m[k * 16 + 12];
        p[k * 2 + 1] = m[k * 16 + 14];
      }
      this.pos.push(p);
      v.geo.computeBoundingBox();
      const b = v.geo.boundingBox!;
      const nm = new THREE.InstancedMesh(v.geo, nearMat, Math.max(1, n));
      nm.castShadow = opts.shadows;
      nm.receiveShadow = opts.shadows;
      nm.frustumCulled = false;
      nm.count = 0;
      const fm = new THREE.InstancedMesh(proxyFor(v.species, b.max.y, b.max.x - b.min.x), farMat, Math.max(1, n));
      fm.frustumCulled = false;
      fm.count = 0;
      this.near.push(nm);
      this.far.push(fm);
      this.group.add(nm, fm);
    });

    // cespugli: dettagliati vicino, una palla verde da 20 triangoli lontano (sono migliaia: senza, 4 milioni di triangoli)
    const NB = opts.lite ? 1500 : 4000;
    const bm = new Float32Array(NB * 16);
    const bp = new Float32Array(NB * 2);
    let nb = 0;
    for (let t = 0; t < 60000 && nb < NB; t++) {
      const x = (r() * 2 - 1) * HALF * 0.92;
      const z = (r() * 2 - 1) * HALF * 0.92;
      const h = w.height(x, z);
      if (h < 3 || h / w.maxH > 0.55 || w.lakeOf[w.cellIndex(x, z)] >= 0) continue;
      const [gx, gz] = w.gradient(x, z);
      if (Math.hypot(gx, gz) > 0.5) continue;
      const s = 0.6 + r() * 0.8;
      tmp.compose(pv.set(x, h - 0.1, z), q.setFromEuler(e.set(0, r() * 6.28, 0)), sc.set(s, s * (0.8 + r() * 0.4), s));
      tmp.toArray(bm, nb * 16);
      bp[nb * 2] = x;
      bp[nb * 2 + 1] = z;
      nb++;
    }
    const bushNear = new THREE.InstancedMesh(bushGeo(), nearMat, Math.max(1, nb));
    bushNear.castShadow = opts.shadows;
    bushNear.receiveShadow = opts.shadows;
    bushNear.frustumCulled = false;
    bushNear.count = 0;
    const bushFar = new THREE.InstancedMesh(painted(new THREE.IcosahedronGeometry(0.75, 0).translate(0, 0.5, 0), 0x4a9a33).scale(2.2, 2.2, 2.2), farMat, Math.max(1, nb));
    bushFar.frustumCulled = false;
    bushFar.count = 0;
    this.mats.push(bm.subarray(0, nb * 16));
    this.pos.push(bp.subarray(0, nb * 2));
    this.near.push(bushNear);
    this.far.push(bushFar);
    this.group.add(bushNear, bushFar);
    this.loadRocks(opts, r);
  }

  private loadRocks(opts: { lite: boolean; shadows: boolean }, r: () => number) {
    const w = this.w;
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vRW; varying vec3 vRN;")
        .replace(
          "#include <project_vertex>",
          `#include <project_vertex>
          #ifdef USE_INSTANCING
          vRW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz; vRN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
          #else
          vRW = (modelMatrix * vec4(transformed, 1.0)).xyz; vRN = normalize(mat3(modelMatrix) * objectNormal);
          #endif`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>\nvarying vec3 vRW; varying vec3 vRN;\n${GLSL_NOISE}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          { vec3 n = normalize(vRN);
            float a = fbm3(vRW.xz * 0.5 + vRW.y * 0.3); float b = vnoise(vRW.xy * 2.1 + vRW.z);
            vec3 rock = mix(vec3(0.5, 0.47, 0.44), vec3(0.68, 0.64, 0.58), a) * (0.85 + 0.25 * b);
            float moss = smoothstep(0.55, 0.85, n.y + (a - 0.5) * 0.5) * smoothstep(0.3, 0.6, vnoise(vRW.xz * 0.8));
            rock = mix(rock, vec3(0.34, 0.5, 0.2), moss * 0.8);
            diffuseColor.rgb *= pow(rock, vec3(2.2)); }`,
        );
    };
    new GLTFLoader().load("./models/rocks.glb", (gltf) => {
      const geos: THREE.BufferGeometry[] = [];
      gltf.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) geos.push(m.geometry);
      });
      const per = Math.ceil((opts.lite ? 900 : 2400) / geos.length);
      const tmp = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const sc = new THREE.Vector3();
      const pv = new THREE.Vector3();
      for (const g of geos) {
        const im = new THREE.InstancedMesh(g, mat, per);
        let n = 0;
        for (let t = 0; t < per * 40 && n < per; t++) {
          const x = (r() * 2 - 1) * HALF * 0.93;
          const z = (r() * 2 - 1) * HALF * 0.93;
          const h = w.height(x, z);
          if (h < 1 || w.lakeOf[w.cellIndex(x, z)] >= 0) continue;
          const [gx, gz] = w.gradient(x, z);
          const slope = Math.hypot(gx, gz);
          const hn = h / w.maxH;
          if (!(slope > 0.45 || hn > 0.6 || r() < 0.12)) continue;
          const s = 1.2 + Math.pow(r(), 2.5) * 7;
          e.set((r() - 0.5) * 0.5, r() * 6.28, (r() - 0.5) * 0.5);
          tmp.compose(pv.set(x, h - s * 0.12, z), q.setFromEuler(e), sc.set(s * (0.8 + r() * 0.5), s * (0.7 + r() * 0.5), s * (0.8 + r() * 0.5)));
          im.setMatrixAt(n++, tmp);
        }
        im.count = n;
        im.castShadow = opts.shadows;
        im.receiveShadow = opts.shadows;
        im.computeBoundingSphere();
        this.group.add(im);
      }
    });
  }

  update(t: number, cam: THREE.Vector3, force = false) {
    this.time.value = t;
    if (!force && Math.hypot(cam.x - this.last.x, cam.z - this.last.y) < 18) return;
    this.last.set(cam.x, cam.z);
    const R2 = this.R * this.R;
    for (let i = 0; i < this.mats.length; i++) {
      const M = this.mats[i];
      const P = this.pos[i];
      const nm = this.near[i];
      const fm = this.far[i];
      const na = nm.instanceMatrix.array as Float32Array;
      const fa = fm.instanceMatrix.array as Float32Array;
      let a = 0;
      let b = 0;
      const n = P.length / 2;
      for (let k = 0; k < n; k++) {
        const dx = P[k * 2] - cam.x;
        const dz = P[k * 2 + 1] - cam.z;
        const src = M.subarray(k * 16, k * 16 + 16);
        if (dx * dx + dz * dz < R2) na.set(src, a++ * 16);
        else fa.set(src, b++ * 16);
      }
      nm.count = a;
      fm.count = b;
      nm.instanceMatrix.needsUpdate = true;
      fm.instanceMatrix.needsUpdate = true;
    }
  }
}


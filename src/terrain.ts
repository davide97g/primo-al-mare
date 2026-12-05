// L'isola in 3D: terreno disegnato per pixel (prati, roccia a strati, neve, spiagge, argini bagnati dai torrenti),
// mare con bassi fondali, caustiche e schiuma, laghi che si svuotano, boschi al vento, massi, pozzanghere, cielo
// con nuvole e banchi di nuvole.
// Gli shader lavorano in spazio lineare e chiudono con tonemapping + colorspace: vanno bene sia a schermo sia nel
// composer.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { fbm, rng, simplex } from "./noise";
import { MAXP, Race } from "./race";
import { CELL, HALF, N, SIZE, World } from "./world";

export const FOG = new THREE.Color(0xcfe0ea);
export const SUN_DIR = new THREE.Vector3(0.45, 0.62, 0.28).normalize();

export const GLSL_NOISE = /* glsl */ `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), u.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), u.x), u.y); }
float fbm3(vec2 p){ return vnoise(p)*0.55 + vnoise(p*2.03+7.1)*0.3 + vnoise(p*4.11-3.7)*0.15; }
vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
`;

export const fogUniforms = () => ({ uFogColor: { value: FOG }, uFogNear: { value: 250 }, uFogFar: { value: 1500 } });
export const FOG_GLSL = /* glsl */ `
uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar;
vec3 applyFog(vec3 c, float d){ return mix(c, uFogColor, smoothstep(uFogNear, uFogFar, d)); }
`;
// fine di ogni fragment shader nostro
export const OUT_GLSL = /* glsl */ `
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;

function heightTexture(w: World) {
  const data = new Uint16Array(N * N);
  for (let i = 0; i < N * N; i++) data[i] = THREE.DataUtils.toHalfFloat(w.h[i]);
  const t = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.HalfFloatType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

function lakeMaskTexture(w: World) {
  const data = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) {
    if (w.lakeOf[i] < 0) continue;
    const gx = i % N;
    const gz = (i / N) | 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const x = gx + dx;
      const z = gz + dz;
      if (x >= 0 && z >= 0 && x < N && z < N) data[x + z * N] = 255;
    }
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// dove sono passati i torrenti: terra bagnata ai lati, niente erba nell'acqua
export class WetMask {
  canvas = document.createElement("canvas");
  tex: THREE.CanvasTexture;
  private ctx: CanvasRenderingContext2D;
  private drawn: number[];
  private t = 0;
  private S = 1024;
  constructor(private race: Race) {
    this.canvas.width = this.canvas.height = this.S;
    this.ctx = this.canvas.getContext("2d")!;
    this.ctx.fillStyle = "#000";
    this.ctx.fillRect(0, 0, this.S, this.S);
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.generateMipmaps = false;
    this.tex.minFilter = this.tex.magFilter = THREE.LinearFilter;
    this.drawn = race.streams.map(() => 0);
  }
  update(dt: number, force = false) {
    this.t -= dt;
    if (this.t > 0 && !force) return;
    this.t = 0.25;
    const c = this.ctx;
    const k = this.S / SIZE;
    c.lineCap = c.lineJoin = "round";
    let any = false;
    for (const s of this.race.streams) {
      const from = Math.max(0, this.drawn[s.id] - 1);
      if (s.n - from < 2) continue;
      any = true;
      for (const [mul, a] of [[2.6, 0.22], [1.7, 0.4], [1.0, 1]] as const) {
        c.strokeStyle = `rgba(255,255,255,${a})`;
        c.beginPath();
        for (let i = from; i < s.n; i++) {
          const x = (s.pts[i * 4] + HALF) * k;
          const z = (s.pts[i * 4 + 1] + HALF) * k;
          if (i === from) c.moveTo(x, z);
          else c.lineTo(x, z);
        }
        c.lineWidth = Math.max(1, s.w * k * mul);
        c.stroke();
      }
      this.drawn[s.id] = Math.min(s.n, MAXP);
    }
    if (any) this.tex.needsUpdate = true;
  }
}

export type Scenery = {
  group: THREE.Group;
  sun: THREE.DirectionalLight;
  wet: WetMask;
  fogMats: THREE.ShaderMaterial[];
  clouds: THREE.Group;
  update(t: number, camPos: THREE.Vector3, dt: number): void;
  hidePuddle(k: number): void;
  syncLakes(): void;
};

export function buildScenery(w: World, race: Race, opts: { shadows: boolean; lite: boolean }): Scenery {
  const group = new THREE.Group();
  const hTex = heightTexture(w);
  const lakeMask = lakeMaskTexture(w);
  const wet = new WetMask(race);
  const fogMats: THREE.ShaderMaterial[] = [];
  const time = { value: 0 };
  const common = { uHalf: { value: HALF }, uSize: { value: SIZE }, uMaxH: { value: w.maxH } };

  // ---------- terreno ----------
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * N * 3);
  const col = new Float32Array(N * N * 3); // r = occlusione, g = bosco, b = fondo di lago
  const nF = simplex(w.seed * 5 + 23);
  const H = w.h;
  for (let gz = 0; gz < N; gz++) {
    for (let gx = 0; gx < N; gx++) {
      const i = gx + gz * N;
      const x = -HALF + gx * CELL;
      const z = -HALF + gz * CELL;
      const h = H[i];
      pos[i * 3] = x;
      pos[i * 3 + 1] = h;
      pos[i * 3 + 2] = z;
      // occlusione dalla curvatura su due scale
      let s1 = 0;
      let s2 = 0;
      let c1 = 0;
      let c2 = 0;
      for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
        const xx = Math.min(N - 1, Math.max(0, gx + dx));
        const zz = Math.min(N - 1, Math.max(0, gz + dz));
        const v = H[xx + zz * N];
        if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) {
          s1 += v;
          c1++;
        }
        s2 += v;
        c2++;
      }
      const curv = h - s1 / c1 + 0.5 * (h - s2 / c2);
      const ao = Math.max(0.55, Math.min(1.12, 1 + curv * 0.05));
      const dens = fbm(nF, x / 140, z / 140, 3);
      col[i * 3] = ao;
      col[i * 3 + 1] = Math.max(0, Math.min(1, (dens + 0.1) * 2.2));
      col[i * 3 + 2] = w.lakeOf[i] >= 0 ? 1 : 0;
    }
  }
  const idx = new Uint32Array((N - 1) * (N - 1) * 6);
  let k = 0;
  for (let gz = 0; gz < N - 1; gz++) {
    for (let gx = 0; gx < N - 1; gx++) {
      const a = gx + gz * N;
      const b = a + 1;
      const d = a + N;
      const e = d + 1;
      if (Math.abs(H[a] - H[e]) < Math.abs(H[b] - H[d])) {
        idx[k++] = a; idx[k++] = d; idx[k++] = e;
        idx[k++] = a; idx[k++] = e; idx[k++] = b;
      } else {
        idx[k++] = a; idx[k++] = d; idx[k++] = b;
        idx[k++] = b; idx[k++] = d; idx[k++] = e;
      }
    }
  }
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  const tU = { uWet: { value: wet.tex }, uRed: { value: w.map === "catena" ? 1 : 0 }, uTime: time, ...common };
  terrainMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, tU);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWP; varying vec3 vWN;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);");
    sh.fragmentShader = sh.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWP; varying vec3 vWN;
        uniform sampler2D uWet; uniform float uRed; uniform float uHalf; uniform float uSize; uniform float uMaxH;
        ${GLSL_NOISE}
        float gRock; float gWet; float gSnow; float gSand;
        vec3 biome(vec3 P, vec3 N, vec3 vc){
          float h = P.y; vec2 xz = P.xz;
          float ny = clamp(N.y, 0.0, 1.0);
          float g = sqrt(max(0.0, 1.0 - ny * ny)) / max(ny, 0.05);
          float n1 = fbm3(xz * 0.011); float n2 = fbm3(xz * 0.065); float n3 = fbm3(xz * 0.3); float n4 = vnoise(xz * 1.1);
          float hn = h / uMaxH;
          vec3 grass = mix(vec3(0.33, 0.57, 0.17), vec3(0.62, 0.68, 0.27), smoothstep(0.32, 0.72, n1));
          grass = mix(grass, vec3(0.22, 0.44, 0.13), smoothstep(0.45, 0.78, n2) * 0.55);
          grass *= 0.84 + 0.24 * n3 + 0.12 * (n4 - 0.5);
          grass = mix(grass, vec3(0.17, 0.3, 0.12), vc.g * 0.6);
          grass = mix(grass, vec3(0.4, 0.55, 0.27), smoothstep(0.42, 0.66, hn) * 0.6);
          vec3 rock = mix(vec3(0.58, 0.53, 0.48), vec3(0.4, 0.37, 0.35), n2);
          float strata = sin(h * 0.85 + n1 * 9.0 + n2 * 5.0 + n3 * 1.6) * 0.5 + 0.5;
          float far = smoothstep(120.0, 600.0, length(cameraPosition - P));
          rock *= 0.86 + (0.18 * strata + 0.06 * (n4 - 0.5)) * (1.0 - far * 0.8);
          rock = mix(rock, vec3(0.66, 0.38, 0.27), uRed * smoothstep(0.35, 0.7, n1) * 0.8);
          gRock = max(smoothstep(0.55, 0.9, g + (n2 - 0.5) * 0.4), smoothstep(0.64, 0.76, hn + (n1 - 0.5) * 0.14));
          vec3 col = mix(grass, rock, gRock);
          col = mix(col, vec3(0.56, 0.48, 0.37), smoothstep(0.32, 0.55, g) * (1.0 - gRock) * 0.55 * n3);
          gSnow = smoothstep(0.71, 0.79, hn + (n1 - 0.5) * 0.12) * smoothstep(0.55, 0.8, ny + n3 * 0.15);
          col = mix(col, vec3(0.94, 0.96, 0.99), gSnow);
          gSand = (1.0 - smoothstep(1.4, 3.6, h + (n2 - 0.5) * 3.0));
          col = mix(col, mix(vec3(0.86, 0.79, 0.6), vec3(0.94, 0.89, 0.72), n3), gSand);
          col = mix(col, vec3(0.62, 0.57, 0.44), (1.0 - smoothstep(-0.8, 0.4, h)));
          col = mix(col, vec3(0.48, 0.44, 0.34), vc.b * 0.85);
          vec2 uv = (xz + uHalf) / uSize;
          gWet = texture2D(uWet, uv).r * (1.0 - gSnow * 0.5);
          col *= 1.0 - gWet * 0.42;
          col = mix(col, col * vec3(0.78, 0.9, 0.98), gWet * 0.6);
          return lin(col) * vc.r;
        }
        float bumpH(vec2 p){ return mix(fbm3(p * 0.9) * 0.3, (sin(vWP.y * 2.2 + fbm3(p * 0.25) * 6.0) * 0.5 + 0.5) * 0.7 + fbm3(p * 0.6) * 0.35, gRock); }`,
      )
      .replace("#include <color_fragment>", "diffuseColor.rgb = biome(vWP, normalize(vWN), vColor);")
      .replace(
        "#include <roughnessmap_fragment>",
        "#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(0.93, 0.55, gWet), 0.45, gSnow * 0.6);",
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          vec3 wn = normalize(vWN); vec2 p = vWP.xz; float e = 0.3;
          float b0 = bumpH(p); float bx = bumpH(p + vec2(e, 0.0)); float bz = bumpH(p + vec2(0.0, e));
          float amp = mix(0.35, 0.9, gRock) * (1.0 - gSnow * 0.7) * (1.0 - smoothstep(60.0, 220.0, length(cameraPosition - vWP)));
          vec3 pw = normalize(wn - vec3((bx - b0) / e, 0.0, (bz - b0) / e) * amp);
          normal = normalize((viewMatrix * vec4(pw, 0.0)).xyz);
        }`,
      );
  };
  const terrain = new THREE.Mesh(geo, terrainMat);
  terrain.receiveShadow = opts.shadows;
  terrain.castShadow = opts.shadows;
  group.add(terrain);

  // ---------- mare ----------
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: { uH: { value: hTex }, uTime: time, uSun: { value: SUN_DIR }, ...common, ...fogUniforms() },
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uH; uniform float uTime; uniform float uHalf; uniform float uSize; uniform vec3 uSun;
      varying vec3 vW;
      ${GLSL_NOISE}
      ${FOG_GLSL}
      void main(){
        vec2 uv = (vW.xz + uHalf) / uSize;
        float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
        float h = mix(-40.0, texture2D(uH, clamp(uv, 0.0, 1.0)).r, inside);
        float depth = -h;
        vec3 col = mix(vec3(0.5, 0.9, 0.82), vec3(0.12, 0.68, 0.74), smoothstep(0.4, 6.0, depth));
        col = mix(col, vec3(0.05, 0.34, 0.55), smoothstep(7.0, 30.0, depth));
        col = mix(col, vec3(0.03, 0.2, 0.38), smoothstep(30.0, 60.0, depth));
        vec2 p = vW.xz * 0.05;
        float n1 = fbm3(p + vec2(uTime * 0.05, uTime * 0.03));
        float n2 = fbm3(p * 2.7 - vec2(uTime * 0.045, -uTime * 0.07));
        float n3 = vnoise(vW.xz * 0.6 + vec2(uTime * 0.6, uTime * 0.3));
        // caustiche nei bassi fondali
        float ca = abs(sin(fbm3(vW.xz * 0.18 + uTime * 0.15) * 14.0));
        col += vec3(0.6, 0.9, 0.85) * pow(1.0 - ca, 6.0) * (1.0 - smoothstep(1.0, 9.0, depth)) * 0.35;
        vec3 nrm = normalize(vec3((n1 - 0.5) * 0.6 + (n3 - 0.5) * 0.12, 1.0, (n2 - 0.5) * 0.6));
        vec3 V = normalize(cameraPosition - vW);
        float fres = pow(1.0 - max(dot(nrm, V), 0.0), 5.0);
        col = mix(col, vec3(0.75, 0.87, 0.96), fres * 0.6);
        vec3 R = reflect(-uSun, nrm);
        float sp = max(dot(R, V), 0.0);
        col += vec3(1.0, 0.93, 0.78) * (pow(sp, 160.0) * 2.4 + pow(sp, 20.0) * 0.12);
        float band = (1.0 - smoothstep(0.0, 3.2, depth));
        float wave = sin(depth * 2.4 - uTime * 1.5 + n1 * 6.0) * 0.5 + 0.5;
        float foam = band * smoothstep(0.6, 0.92, wave + n2 * 0.45) + (1.0 - smoothstep(0.0, 0.6, depth));
        foam += smoothstep(0.8, 0.95, n2 + n3 * 0.2) * 0.25 * smoothstep(5.0, 25.0, depth);
        col = mix(col, vec3(0.97, 0.99, 1.0), clamp(foam, 0.0, 1.0) * 0.9);
        gl_FragColor = vec4(applyFog(lin(col), length(cameraPosition - vW)), 1.0);
        ${OUT_GLSL}
      }`,
  });
  fogMats.push(oceanMat);
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(SIZE * 6, SIZE * 6, 1, 1).rotateX(-Math.PI / 2), oceanMat);
  group.add(ocean);

  // ---------- laghi ----------
  const L = 256;
  const levelData = new Float32Array(L * 4);
  const levels = new THREE.DataTexture(levelData, L, 1, THREE.RGBAFormat, THREE.FloatType);
  levels.magFilter = levels.minFilter = THREE.NearestFilter;
  const lp: number[] = [];
  const lid: number[] = [];
  const lidx: number[] = [];
  const mark = new Int16Array(N * N).fill(-1);
  for (const lake of w.lakes) {
    for (const ci of lake.cells) {
      const gx = ci % N;
      const gz = (ci / N) | 0;
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = gx + dx;
          const nz = gz + dz;
          if (nx < 0 || nz < 0 || nx >= N - 1 || nz >= N - 1) continue;
          const j = nx + nz * N;
          if (mark[j] >= 0) continue;
          mark[j] = lake.id;
          const base = lp.length / 3;
          const x0 = -HALF + nx * CELL;
          const z0 = -HALF + nz * CELL;
          lp.push(x0, 0, z0, x0 + CELL, 0, z0, x0, 0, z0 + CELL, x0 + CELL, 0, z0 + CELL);
          lid.push(lake.id, lake.id, lake.id, lake.id);
          lidx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
        }
      }
    }
  }
  const lakeGeo = new THREE.BufferGeometry();
  lakeGeo.setAttribute("position", new THREE.Float32BufferAttribute(lp, 3));
  lakeGeo.setAttribute("aLake", new THREE.Float32BufferAttribute(lid, 1));
  lakeGeo.setIndex(lidx);
  const lakesMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uH: { value: hTex }, uLake: { value: lakeMask }, uLv: { value: levels }, uTime: time, uSun: { value: SUN_DIR }, ...common, ...fogUniforms() },
    vertexShader: /* glsl */ `
      uniform sampler2D uLv; attribute float aLake; varying vec3 vW; varying float vFull;
      void main(){
        vec4 lv = texture2D(uLv, vec2((aLake + 0.5) / 256.0, 0.5));
        vec3 p = position; p.y = lv.r; vFull = lv.g;
        vec4 w = modelMatrix * vec4(p, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uH; uniform sampler2D uLake; uniform float uTime; uniform float uHalf; uniform float uSize; uniform vec3 uSun;
      varying vec3 vW; varying float vFull;
      ${GLSL_NOISE}
      ${FOG_GLSL}
      void main(){
        vec2 uv = (vW.xz + uHalf) / uSize;
        float depth = vW.y - texture2D(uH, uv).r;
        if (depth < 0.02 || texture2D(uLake, uv).r < 0.3) discard;
        vec3 col = mix(vec3(0.42, 0.85, 0.82), vec3(0.08, 0.44, 0.62), smoothstep(0.3, 7.0, depth));
        col = mix(col, vec3(0.04, 0.26, 0.42), smoothstep(7.0, 16.0, depth));
        float ca = abs(sin(fbm3(vW.xz * 0.22 + uTime * 0.18) * 12.0));
        col += vec3(0.6, 0.9, 0.85) * pow(1.0 - ca, 6.0) * (1.0 - smoothstep(0.5, 4.0, depth)) * 0.3;
        float n1 = fbm3(vW.xz * 0.12 + uTime * 0.08);
        vec3 nrm = normalize(vec3((n1 - 0.5) * 0.3, 1.0, (fbm3(vW.zx * 0.13 - uTime * 0.07) - 0.5) * 0.3));
        vec3 V = normalize(cameraPosition - vW);
        col = mix(col, vec3(0.78, 0.88, 0.96), pow(1.0 - max(dot(nrm, V), 0.0), 5.0) * 0.6);
        float sp = max(dot(reflect(-uSun, nrm), V), 0.0);
        col += vec3(1.0, 0.95, 0.82) * (pow(sp, 140.0) * 2.0 + pow(sp, 18.0) * 0.1);
        float foam = (1.0 - smoothstep(0.05, 0.55, depth)) * (0.6 + 0.4 * sin(depth * 9.0 - uTime * 2.0));
        col = mix(col, vec3(0.96, 0.99, 1.0), foam * 0.75);
        float a = smoothstep(0.02, 0.4, depth) * 0.93;
        gl_FragColor = vec4(applyFog(lin(col), length(cameraPosition - vW)), a);
        ${OUT_GLSL}
      }`,
  });
  fogMats.push(lakesMat);
  const lakes = new THREE.Mesh(lakeGeo, lakesMat);
  lakes.renderOrder = 2;
  group.add(lakes);
  const syncLakes = () => {
    for (const lake of w.lakes) {
      levelData[lake.id * 4] = lake.cur;
      levelData[lake.id * 4 + 1] = lake.left / lake.cap;
    }
    levels.needsUpdate = true;
  };
  syncLakes();

  // ---------- boschi e massi ----------
  const r = rng(w.seed * 77 + 1);
  const pine = mergeGeometries([
    colorGeo(new THREE.CylinderGeometry(0.22, 0.34, 1.8, 6).translate(0, 0.9, 0), 0x5e4030),
    colorGeo(jitter(new THREE.ConeGeometry(2.0, 2.8, 9, 2), 0.12, r).translate(0, 2.4, 0), 0x24572f),
    colorGeo(jitter(new THREE.ConeGeometry(1.6, 2.5, 9, 2), 0.1, r).translate(0, 3.7, 0), 0x2b6535),
    colorGeo(jitter(new THREE.ConeGeometry(1.15, 2.2, 8, 2), 0.08, r).translate(0, 4.9, 0), 0x347440),
    colorGeo(new THREE.ConeGeometry(0.6, 1.6, 7).translate(0, 6.0, 0), 0x3d8048),
  ])!;
  const round = mergeGeometries([
    colorGeo(new THREE.CylinderGeometry(0.25, 0.4, 2.4, 6).translate(0, 1.2, 0), 0x6a4a34),
    colorGeo(jitter(new THREE.IcosahedronGeometry(1.9, 1), 0.25, r).translate(0, 3.4, 0), 0x4f8a33),
    colorGeo(jitter(new THREE.IcosahedronGeometry(1.4, 1), 0.2, r).translate(0.9, 4.3, 0.4), 0x5e9a3a),
    colorGeo(jitter(new THREE.IcosahedronGeometry(1.3, 1), 0.2, r).translate(-0.8, 4.0, -0.6), 0x467d2e),
  ])!;
  const bush = colorGeo(jitter(new THREE.IcosahedronGeometry(1.0, 1), 0.25, r).scale(1.3, 0.75, 1.3).translate(0, 0.45, 0), 0x4d8030);
  const rock = jitter(new THREE.IcosahedronGeometry(1.6, 1), 0.35, r);
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, flatShading: true });
  treeMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
        { vec3 ip = instanceMatrix[3].xyz; float sway = sin(uTime * 1.4 + ip.x * 0.13 + ip.z * 0.11) + 0.4 * sin(uTime * 3.1 + ip.x * 0.7);
          float k = max(0.0, position.y - 1.2); transformed.x += sway * 0.045 * k; transformed.z += sway * 0.03 * k; }
        #endif`,
      );
  };
  const rockMat = new THREE.MeshStandardMaterial({ color: 0xa09488, roughness: 0.95, flatShading: true });
  const maxP = opts.lite ? 5000 : 11000;
  const maxR = opts.lite ? 2000 : 4500;
  const maxB = opts.lite ? 1500 : 4000;
  const maxS = opts.lite ? 900 : 2200;
  const pines = new THREE.InstancedMesh(pine, treeMat, maxP);
  const rounds = new THREE.InstancedMesh(round, treeMat, maxR);
  const bushes = new THREE.InstancedMesh(bush, treeMat, maxB);
  const rocks = new THREE.InstancedMesh(rock, rockMat, maxS);
  let np = 0;
  let nr = 0;
  let nb = 0;
  let ns = 0;
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const sc = new THREE.Vector3();
  const pv = new THREE.Vector3();
  const tint = new THREE.Color();
  for (let t = 0; t < 200000 && (np < maxP || nr < maxR || ns < maxS || nb < maxB); t++) {
    const x = (r() * 2 - 1) * HALF * 0.92;
    const z = (r() * 2 - 1) * HALF * 0.92;
    const h = w.height(x, z);
    if (h < 2.5) continue;
    if (w.lakeOf[w.cellIndex(x, z)] >= 0) continue;
    const [gx, gz] = w.gradient(x, z);
    const slope = Math.hypot(gx, gz);
    const hn = h / w.maxH;
    const dens = fbm(nF, x / 140, z / 140, 3);
    if ((slope > 0.5 || hn > 0.62) && ns < maxS && r() < 0.45) {
      const s = 0.5 + Math.pow(r(), 2) * 2.6;
      e.set(r() * 3, r() * 3, r() * 3);
      m4.compose(pv.set(x, h + 0.1, z), q.setFromEuler(e), sc.set(s * (1 + r() * 0.8), s * (0.5 + r() * 0.4), s));
      rocks.setMatrixAt(ns, m4);
      rocks.setColorAt(ns++, tint.setHSL(0.07, 0.06 + r() * 0.06, 0.55 + r() * 0.25));
      continue;
    }
    if (slope > 0.62 || hn > 0.66) continue;
    if (dens < 0.05 - hn * 0.3 && r() > 0.1) {
      if (nb < maxB && r() < 0.12 && h > 4) {
        const s = 0.6 + r() * 0.9;
        e.set(0, r() * 6.28, 0);
        m4.compose(pv.set(x, h - 0.1, z), q.setFromEuler(e), sc.set(s, s, s));
        bushes.setMatrixAt(nb, m4);
        bushes.setColorAt(nb++, tint.setHSL(0.22 + r() * 0.1, 0.45, 0.55 + r() * 0.25));
      }
      continue;
    }
    const s = 0.65 + r() * 0.8;
    e.set((r() - 0.5) * 0.12, r() * 6.28, (r() - 0.5) * 0.12);
    m4.compose(pv.set(x, h - 0.2, z), q.setFromEuler(e), sc.set(s, s * (0.85 + r() * 0.45), s));
    if (hn > 0.18 || r() < 0.35) {
      if (np >= maxP) continue;
      pines.setMatrixAt(np, m4);
      pines.setColorAt(np++, tint.setHSL(0.28 + r() * 0.08, 0.35 + r() * 0.2, 0.62 + r() * 0.3));
    } else {
      if (nr >= maxR) continue;
      rounds.setMatrixAt(nr, m4);
      rounds.setColorAt(nr++, tint.setHSL(0.17 + r() * 0.14, 0.5, 0.6 + r() * 0.3));
    }
  }
  for (const [im, n] of [[pines, np], [rounds, nr], [bushes, nb], [rocks, ns]] as const) {
    im.count = n;
    im.castShadow = opts.shadows;
    im.receiveShadow = opts.shadows;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  // ---------- erba (sul GPU, intorno alla telecamera) ----------
  const grass = buildGrass(hTex, lakeMask, wet.tex, w, time, opts.lite);
  fogMats.push(grass.material as THREE.ShaderMaterial);
  group.add(grass);

  // ---------- pozzanghere ----------
  const pudMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: time, ...fogUniforms() },
    vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `uniform float uTime; varying vec2 vUv; varying vec3 vW; ${GLSL_NOISE} ${FOG_GLSL}
      void main(){ vec2 d = vUv - 0.5; float r = length(d) * 2.0 + (vnoise(vW.xz * 0.9) - 0.5) * 0.35; if (r > 1.0) discard;
        vec3 col = mix(vec3(0.42, 0.7, 0.78), vec3(0.2, 0.45, 0.58), smoothstep(0.2, 0.9, r));
        col += pow(vnoise(vW.xz * 3.0 + uTime * 1.5), 10.0) * 1.5;
        gl_FragColor = vec4(applyFog(lin(col), length(cameraPosition - vW)), (1.0 - smoothstep(0.75, 1.0, r)) * 0.85); ${OUT_GLSL} }`,
  });
  fogMats.push(pudMat);
  const puddles = new THREE.InstancedMesh(new THREE.PlaneGeometry(3.6, 3.6).rotateX(-Math.PI / 2), pudMat, w.puddles.length);
  for (let i = 0; i < w.puddles.length; i++) {
    const p = w.puddles[i];
    const s = 0.35 + p.v * 10;
    m4.compose(pv.set(p.x, w.height(p.x, p.z) + 0.22, p.z), q.setFromEuler(e.set(0, r() * 6, 0)), sc.set(s, 1, s * (0.7 + r() * 0.5)));
    puddles.setMatrixAt(i, m4);
  }
  puddles.computeBoundingSphere();
  group.add(puddles);
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const hidePuddle = (i: number) => {
    puddles.setMatrixAt(i, zero);
    puddles.instanceMatrix.needsUpdate = true;
  };

  // ---------- cielo ----------
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uSun: { value: SUN_DIR }, uFogColor: { value: FOG }, uTime: time },
    vertexShader: /* glsl */ `varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun; uniform vec3 uFogColor; uniform float uTime; varying vec3 vD;
      ${GLSL_NOISE}
      void main(){
        vec3 d = normalize(vD);
        float y = d.y;
        vec3 col = mix(uFogColor, lin(vec3(0.33, 0.58, 0.86)), smoothstep(0.0, 0.5, y));
        col = mix(col, lin(vec3(0.72, 0.78, 0.8)), (1.0 - smoothstep(-0.2, 0.0, y)));
        if (y > 0.01) {
          vec2 cp = d.xz / (y + 0.08) * 1.4 + vec2(uTime * 0.004, uTime * 0.002);
          float c = fbm3(cp) * 0.7 + fbm3(cp * 3.1) * 0.3;
          float cl = smoothstep(0.5, 0.78, c) * smoothstep(0.0, 0.25, y);
          vec3 cc = mix(lin(vec3(0.95, 0.96, 0.98)), lin(vec3(0.7, 0.76, 0.84)), smoothstep(0.6, 0.9, c));
          col = mix(col, cc, cl * 0.85);
        }
        float s = max(dot(d, uSun), 0.0);
        col += lin(vec3(1.0, 0.9, 0.72)) * (pow(s, 900.0) * 30.0 + pow(s, 14.0) * 0.25);
        gl_FragColor = vec4(col, 1.0);
        ${OUT_GLSL}
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  sky.scale.setScalar(6000);
  group.add(sky);

  // ---------- banchi di nuvole (si vedono dall'alto, nell'intro) ----------
  const clouds = new THREE.Group();
  const cloudTex = cloudTexture();
  for (let i = 0; i < 46; i++) {
    const a = r() * Math.PI * 2;
    const rr = 150 + r() * HALF * 1.1;
    const m = new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, opacity: 0.85, color: 0xffffff, fog: false });
    const sp = new THREE.Sprite(m);
    const s = 180 + r() * 260;
    sp.scale.set(s, s * 0.45, 1);
    sp.position.set(Math.cos(a) * rr, w.maxH + 90 + r() * 160, Math.sin(a) * rr);
    sp.userData.base = 0.55 + r() * 0.35;
    clouds.add(sp);
  }
  group.add(clouds);

  // ---------- luci ----------
  const hemi = new THREE.HemisphereLight(0xdcecff, 0x5a5a3c, 1.15);
  group.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.7);
  sun.position.copy(SUN_DIR).multiplyScalar(400);
  sun.castShadow = opts.shadows;
  if (opts.shadows) {
    sun.shadow.mapSize.set(4096, 4096);
    const sc2 = sun.shadow.camera;
    sc2.left = -170;
    sc2.right = 170;
    sc2.top = 170;
    sc2.bottom = -170;
    sc2.near = 10;
    sc2.far = 1400;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.5;
  }
  group.add(sun, sun.target);

  return {
    group,
    sun,
    wet,
    fogMats,
    clouds,
    hidePuddle,
    syncLakes,
    update(t, cam, dt) {
      time.value = t;
      sky.position.copy(cam);
      (grass.material as THREE.ShaderMaterial).uniforms.uCam.value.set(cam.x, cam.z);
      // le nuvole spariscono quando sei in basso
      const fade = Math.min(1, Math.max(0, (cam.y - w.maxH - 20) / 160));
      clouds.visible = fade > 0.01;
      for (const c of clouds.children as THREE.Sprite[]) {
        c.position.x += dt * 4;
        if (c.position.x > HALF * 1.6) c.position.x = -HALF * 1.6;
        c.material.opacity = c.userData.base * fade;
      }
      wet.update(dt);
    },
  };
}

function buildGrass(hTex: THREE.Texture, lakeMask: THREE.Texture, wetTex: THREE.Texture, w: World, time: { value: number }, lite: boolean) {
  const R = lite ? 55 : 80;
  const COUNT = lite ? 22000 : 90000;
  const base = new THREE.BufferGeometry();
  // filo d'erba: 5 vertici, 3 triangoli; x in [-1,1], y in [0,1]
  base.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -0.65, 0.5, 0, 0.65, 0.5, 0, 0, 1, 0], 3));
  base.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  g.setAttribute("position", base.getAttribute("position"));
  const off = new Float32Array(COUNT * 2);
  const rnd = new Float32Array(COUNT * 3);
  const r = rng(w.seed * 3 + 99);
  for (let i = 0; i < COUNT; i++) {
    off[i * 2] = (r() * 2 - 1) * R;
    off[i * 2 + 1] = (r() * 2 - 1) * R;
    rnd[i * 3] = r();
    rnd[i * 3 + 1] = r();
    rnd[i * 3 + 2] = r();
  }
  g.setAttribute("aOff", new THREE.InstancedBufferAttribute(off, 2));
  g.setAttribute("aRnd", new THREE.InstancedBufferAttribute(rnd, 3));
  g.instanceCount = COUNT;
  const mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uH: { value: hTex },
      uLake: { value: lakeMask },
      uWet: { value: wetTex },
      uCam: { value: new THREE.Vector2() },
      uR: { value: R },
      uTime: time,
      uHalf: { value: HALF },
      uSize: { value: SIZE },
      uMaxH: { value: w.maxH },
      uSun: { value: SUN_DIR },
      ...fogUniforms(),
    },
    vertexShader: /* glsl */ `
      uniform sampler2D uH; uniform sampler2D uLake; uniform sampler2D uWet; uniform vec2 uCam; uniform float uR; uniform float uTime;
      uniform float uHalf; uniform float uSize; uniform float uMaxH;
      attribute vec2 aOff; attribute vec3 aRnd;
      varying float vY; varying vec3 vW; varying vec3 vTint;
      ${GLSL_NOISE}
      float H(vec2 p){ return texture2D(uH, (p + uHalf) / uSize).r; }
      void main(){
        vec2 wxz = aOff + 2.0 * uR * floor((uCam - aOff) / (2.0 * uR) + 0.5);
        vec2 tuv = (wxz + uHalf) / uSize;
        float h = H(wxz);
        float gx = H(wxz + vec2(2.0, 0.0)) - H(wxz - vec2(2.0, 0.0));
        float gz = H(wxz + vec2(0.0, 2.0)) - H(wxz - vec2(0.0, 2.0));
        float slope = length(vec2(gx, gz)) / 4.0;
        float hn = h / uMaxH;
        float pch = fbm3(wxz * 0.04);
        float dens = smoothstep(2.8, 4.5, h) * (1.0 - smoothstep(0.6, 0.7, hn)) * (1.0 - smoothstep(0.38, 0.58, slope));
        dens *= (1.0 - texture2D(uLake, tuv).r) * (1.0 - smoothstep(0.12, 0.35, texture2D(uWet, tuv).r));
        dens *= smoothstep(0.2, 0.55, pch + 0.15);
        float d = length(wxz - uCam);
        float fade = 1.0 - smoothstep(uR * 0.65, uR, d);
        float hgt = (0.55 + aRnd.x * 0.9) * (0.5 + pch) * fade;
        if (dens < aRnd.z || hgt < 0.05) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float a = aRnd.y * 6.2832;
        vec2 side = vec2(cos(a), sin(a)) * position.x * 0.09 * (1.0 - position.y * 0.7);
        float wind = (sin(uTime * 1.8 + wxz.x * 0.12 + wxz.y * 0.09) * 0.6 + sin(uTime * 4.1 + wxz.x * 0.8) * 0.2 + 0.3) * position.y * position.y * hgt * 0.5;
        vec3 p = vec3(wxz.x + side.x + wind, h + position.y * hgt, wxz.y + side.y + wind * 0.4);
        vY = position.y;
        vW = p;
        float n1 = fbm3(wxz * 0.011);
        vTint = mix(vec3(0.33, 0.57, 0.17), vec3(0.62, 0.68, 0.27), smoothstep(0.32, 0.72, n1)) * (0.85 + aRnd.x * 0.3);
        vTint = mix(vTint, vec3(0.4, 0.55, 0.27), smoothstep(0.42, 0.66, hn) * 0.6);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun; varying float vY; varying vec3 vW; varying vec3 vTint;
      ${GLSL_NOISE}
      ${FOG_GLSL}
      void main(){
        vec3 col = vTint * mix(0.55, 1.2, vY);
        col += vec3(0.25, 0.22, 0.05) * pow(vY, 3.0) * 0.6;
        gl_FragColor = vec4(applyFog(lin(col) * 1.05, length(cameraPosition - vW)), 1.0);
        ${OUT_GLSL}
      }`,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  return mesh;
}

function cloudTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const x = c.getContext("2d")!;
  const r = rng(42);
  for (let i = 0; i < 40; i++) {
    const cx = 40 + r() * 176;
    const cy = 50 + r() * 40 - Math.abs(cx - 128) * 0.15;
    const rad = 18 + r() * 34;
    const gr = x.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, "rgba(255,255,255,0.55)");
    gr.addColorStop(0.6, "rgba(245,248,252,0.25)");
    gr.addColorStop(1, "rgba(240,245,250,0)");
    x.fillStyle = gr;
    x.beginPath();
    x.arc(cx, cy, rad, 0, Math.PI * 2);
    x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function jitter(g: THREE.BufferGeometry, amt: number, r: () => number) {
  const p = g.getAttribute("position");
  const seen = new Map<string, [number, number, number]>();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let d = seen.get(key);
    if (!d) seen.set(key, (d = [(r() - 0.5) * amt * 2, (r() - 0.5) * amt * 2, (r() - 0.5) * amt * 2]));
    p.setXYZ(i, p.getX(i) + d[0], p.getY(i) + d[1], p.getZ(i) + d[2]);
  }
  g.computeVertexNormals();
  return g;
}

function colorGeo(g: THREE.BufferGeometry, hex: number) {
  const ng = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex);
  const n = ng.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = c.r;
    a[i * 3 + 1] = c.g;
    a[i * 3 + 2] = c.b;
  }
  ng.setAttribute("color", new THREE.BufferAttribute(a, 3));
  if (ng.getAttribute("uv")) ng.deleteAttribute("uv");
  return ng;
}

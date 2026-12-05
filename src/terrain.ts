// L'isola in 3D: terreno a colori per quota e pendenza, mare con bassi fondali e schiuma, laghi che si svuotano,
// boschi, massi, pozzanghere e cielo.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { fbm, rng, simplex, smooth } from "./noise";
import { CELL, HALF, N, SIZE, World } from "./world";

export const FOG = new THREE.Color(0xcfe0ea);

export const GLSL_NOISE = /* glsl */ `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), u.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), u.x), u.y); }
float fbm3(vec2 p){ return vnoise(p)*0.55 + vnoise(p*2.03+7.1)*0.3 + vnoise(p*4.11-3.7)*0.15; }
`;

export const fogUniforms = () => ({ uFogColor: { value: FOG }, uFogNear: { value: 250 }, uFogFar: { value: 1500 } });
const FOG_GLSL = /* glsl */ `
uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar;
vec3 applyFog(vec3 c, float d){ return mix(c, uFogColor, smoothstep(uFogNear, uFogFar, d)); }
`;
export { FOG_GLSL };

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

export type Scenery = {
  group: THREE.Group;
  sun: THREE.DirectionalLight;
  ocean: THREE.Mesh;
  lakesMat: THREE.ShaderMaterial;
  levels: THREE.DataTexture;
  puddles: THREE.InstancedMesh;
  fogMats: THREE.ShaderMaterial[];
  update(t: number, camPos: THREE.Vector3): void;
  hidePuddle(k: number): void;
  syncLakes(): void;
};

export function buildScenery(w: World, opts: { shadows: boolean; lite: boolean }): Scenery {
  const group = new THREE.Group();
  const hTex = heightTexture(w);
  const fogMats: THREE.ShaderMaterial[] = [];

  // ---------- terreno ----------
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * N * 3);
  const col = new Float32Array(N * N * 3);
  const nC = simplex(w.seed * 5 + 11);
  const cSand = new THREE.Color(0xe6d6a2);
  const cWet = new THREE.Color(0xb9a77a);
  const cGrass = new THREE.Color(0x77b33a);
  const cGrass2 = new THREE.Color(0xb5c25a);
  const cForest = new THREE.Color(0x3f7f34);
  const cRock = new THREE.Color(0x9a8d80);
  const cRock2 = new THREE.Color(0x6b6560);
  const cRed = new THREE.Color(0xb46a4e);
  const cSnow = new THREE.Color(0xf4f6fa);
  const c = new THREE.Color();
  const tmp = new THREE.Color();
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
      const hl = H[Math.max(0, gx - 1) + gz * N];
      const hr = H[Math.min(N - 1, gx + 1) + gz * N];
      const hd = H[gx + Math.max(0, gz - 1) * N];
      const hu = H[gx + Math.min(N - 1, gz + 1) * N];
      const slope = Math.hypot(hr - hl, hu - hd) / (2 * CELL);
      const curv = h - (hl + hr + hd + hu) / 4;
      const u = x / HALF;
      const v = z / HALF;
      const nn = fbm(nC, u * 9, v * 9, 3);
      const hn = h / w.maxH;
      // erba
      c.copy(cGrass).lerp(cGrass2, smooth(-0.2, 0.5, nn));
      c.lerp(cForest, smooth(0.2, 0.5, hn + nn * 0.2) * 0.7);
      // roccia sui pendii e in alto
      const rock = Math.max(smooth(0.6, 0.95, slope + nn * 0.12), smooth(0.6, 0.76, hn + nn * 0.08));
      tmp.copy(cRock).lerp(cRock2, smooth(-0.3, 0.4, fbm(nC, u * 23, v * 23, 2)));
      if (w.map === "catena") tmp.lerp(cRed, 0.25 * smooth(0.0, 0.5, nn));
      c.lerp(tmp, rock);
      // neve
      c.lerp(cSnow, smooth(0.74, 0.86, hn + nn * 0.06) * (1 - smooth(0.9, 1.3, slope)));
      // spiaggia e fondale
      c.lerp(cSand, smooth(4.5, 1.5, h + nn * 2));
      if (h < 0) c.copy(cWet).lerp(cSand, 0.4);
      // fondo dei laghi
      if (w.lakeOf[i] >= 0) c.lerp(cWet, 0.6);
      const ao = 1 + Math.max(-0.28, Math.min(0.12, curv * 0.06));
      col[i * 3] = c.r * ao;
      col[i * 3 + 1] = c.g * ao;
      col[i * 3 + 2] = c.b * ao;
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
      // diagonale lungo la pendenza minore: meno spigoli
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
  const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const terrain = new THREE.Mesh(geo, terrainMat);
  terrain.receiveShadow = opts.shadows;
  terrain.castShadow = opts.shadows;
  group.add(terrain);

  // ---------- mare ----------
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: { uH: { value: hTex }, uTime: { value: 0 }, uHalf: { value: HALF }, uSize: { value: SIZE }, uSun: { value: new THREE.Vector3(0.5, 0.6, 0.3).normalize() }, ...fogUniforms() },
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
        vec3 shallow = vec3(0.45, 0.88, 0.82);
        vec3 mid = vec3(0.13, 0.66, 0.74);
        vec3 deep = vec3(0.07, 0.36, 0.56);
        vec3 col = mix(shallow, mid, smoothstep(0.5, 7.0, depth));
        col = mix(col, deep, smoothstep(8.0, 32.0, depth));
        // increspature
        vec2 p = vW.xz * 0.06;
        float n1 = fbm3(p + vec2(uTime * 0.05, uTime * 0.03));
        float n2 = fbm3(p * 2.3 - vec2(uTime * 0.04, -uTime * 0.06));
        vec3 nrm = normalize(vec3((n1 - 0.5) * 0.5, 1.0, (n2 - 0.5) * 0.5));
        vec3 V = normalize(cameraPosition - vW);
        float fres = pow(1.0 - max(dot(nrm, V), 0.0), 4.0);
        col = mix(col, vec3(0.78, 0.88, 0.95), fres * 0.45);
        vec3 R = reflect(-uSun, nrm);
        col += vec3(1.0, 0.95, 0.8) * pow(max(dot(R, V), 0.0), 90.0) * 0.8;
        // schiuma sulla riva, a onde
        float band = smoothstep(3.0, 0.0, depth);
        float wave = sin(depth * 2.2 - uTime * 1.6 + n1 * 5.0) * 0.5 + 0.5;
        float foam = band * smoothstep(0.55, 0.9, wave + n2 * 0.4) + smoothstep(0.7, 0.0, depth);
        col = mix(col, vec3(0.97, 0.99, 1.0), clamp(foam, 0.0, 1.0) * 0.85);
        gl_FragColor = vec4(applyFog(col, length(cameraPosition - vW)), 1.0);
      }`,
  });
  fogMats.push(oceanMat);
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(SIZE * 6, SIZE * 6, 1, 1).rotateX(-Math.PI / 2), oceanMat);
  ocean.position.y = 0;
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
    uniforms: { uH: { value: hTex }, uLv: { value: levels }, uTime: { value: 0 }, uHalf: { value: HALF }, uSize: { value: SIZE }, uSun: oceanMat.uniforms.uSun, ...fogUniforms() },
    vertexShader: /* glsl */ `
      uniform sampler2D uLv; attribute float aLake; varying vec3 vW; varying float vFull;
      void main(){
        vec4 lv = texture2D(uLv, vec2((aLake + 0.5) / 256.0, 0.5));
        vec3 p = position; p.y = lv.r; vFull = lv.g;
        vec4 w = modelMatrix * vec4(p, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uH; uniform float uTime; uniform float uHalf; uniform float uSize; uniform vec3 uSun;
      varying vec3 vW; varying float vFull;
      ${GLSL_NOISE}
      ${FOG_GLSL}
      void main(){
        vec2 uv = (vW.xz + uHalf) / uSize;
        float depth = vW.y - texture2D(uH, uv).r;
        if (depth < 0.02) discard;
        vec3 col = mix(vec3(0.42, 0.86, 0.88), vec3(0.09, 0.45, 0.66), smoothstep(0.3, 7.0, depth));
        float n1 = fbm3(vW.xz * 0.12 + uTime * 0.08);
        vec3 nrm = normalize(vec3((n1 - 0.5) * 0.35, 1.0, (fbm3(vW.zx * 0.13 - uTime * 0.07) - 0.5) * 0.35));
        vec3 V = normalize(cameraPosition - vW);
        col = mix(col, vec3(0.82, 0.9, 0.96), pow(1.0 - max(dot(nrm, V), 0.0), 4.0) * 0.5);
        col += vec3(1.0, 0.96, 0.85) * pow(max(dot(reflect(-uSun, nrm), V), 0.0), 70.0) * 0.7;
        float foam = smoothstep(0.5, 0.05, depth) * (0.6 + 0.4 * sin(depth * 9.0 - uTime * 2.0));
        col = mix(col, vec3(0.96, 0.99, 1.0), foam * 0.7);
        float a = smoothstep(0.02, 0.35, depth) * 0.92;
        gl_FragColor = vec4(applyFog(col, length(cameraPosition - vW)), a);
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
  const nF = simplex(w.seed * 5 + 23);
  const pine = mergeGeometries([
    colorGeo(new THREE.CylinderGeometry(0.25, 0.35, 1.6, 5).translate(0, 0.8, 0), 0x6b4a32),
    colorGeo(new THREE.ConeGeometry(1.7, 3.6, 7).translate(0, 3.0, 0), 0x2f6b3a),
    colorGeo(new THREE.ConeGeometry(1.25, 2.8, 7).translate(0, 4.6, 0), 0x3a7d42),
  ])!;
  const round = mergeGeometries([
    colorGeo(new THREE.CylinderGeometry(0.28, 0.38, 2.0, 5).translate(0, 1.0, 0), 0x75523a),
    colorGeo(new THREE.IcosahedronGeometry(2.0, 1).translate(0, 3.4, 0), 0x5f9a3a),
  ])!;
  const rock = colorGeo(new THREE.IcosahedronGeometry(1.6, 0), 0x8f877e);
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
  const maxP = opts.lite ? 4500 : 9000;
  const maxR = opts.lite ? 1800 : 3500;
  const maxS = opts.lite ? 900 : 1600;
  const pines = new THREE.InstancedMesh(pine, treeMat, maxP);
  const rounds = new THREE.InstancedMesh(round, treeMat, maxR);
  const rocks = new THREE.InstancedMesh(rock, treeMat, maxS);
  let np = 0;
  let nr = 0;
  let ns = 0;
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const sc = new THREE.Vector3();
  const pv = new THREE.Vector3();
  const tint = new THREE.Color();
  for (let t = 0; t < 120000 && (np < maxP || nr < maxR || ns < maxS); t++) {
    const x = (r() * 2 - 1) * HALF * 0.92;
    const z = (r() * 2 - 1) * HALF * 0.92;
    const h = w.height(x, z);
    if (h < 2.5) continue;
    if (w.lakeOf[w.cellIndex(x, z)] >= 0) continue;
    const [gx, gz] = w.gradient(x, z);
    const slope = Math.hypot(gx, gz);
    const hn = h / w.maxH;
    const dens = fbm(nF, x / 140, z / 140, 3);
    if (slope > 0.55 && ns < maxS && r() < 0.5) {
      const s = 0.6 + r() * 1.6;
      e.set(r() * 3, r() * 3, r() * 3);
      m4.compose(pv.set(x, h + 0.2, z), q.setFromEuler(e), sc.set(s * (1 + r()), s * 0.7, s));
      rocks.setMatrixAt(ns, m4);
      rocks.setColorAt(ns++, tint.setHSL(0.07, 0.08, 0.45 + r() * 0.2));
      continue;
    }
    if (slope > 0.62 || hn > 0.68) continue;
    if (dens < 0.05 - hn * 0.3 && r() > 0.08) continue;
    const s = 0.7 + r() * 0.75;
    e.set(0, r() * 6.28, 0);
    m4.compose(pv.set(x, h - 0.2, z), q.setFromEuler(e), sc.set(s, s * (0.85 + r() * 0.4), s));
    if (hn > 0.18 || r() < 0.35) {
      if (np >= maxP) continue;
      pines.setMatrixAt(np, m4);
      pines.setColorAt(np++, tint.setHSL(0.3 + r() * 0.06, 0.4, 0.5 + r() * 0.2));
    } else {
      if (nr >= maxR) continue;
      rounds.setMatrixAt(nr, m4);
      rounds.setColorAt(nr++, tint.setHSL(0.2 + r() * 0.12, 0.45, 0.5 + r() * 0.25));
    }
  }
  for (const [im, n] of [[pines, np], [rounds, nr], [rocks, ns]] as const) {
    im.count = n;
    im.castShadow = opts.shadows;
    im.receiveShadow = opts.shadows;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  // ---------- pozzanghere ----------
  const pudMat = new THREE.MeshBasicMaterial({ color: 0x5fd3e6, transparent: true, opacity: 0.75, depthWrite: false });
  const puddles = new THREE.InstancedMesh(new THREE.CircleGeometry(1.8, 14).rotateX(-Math.PI / 2), pudMat, w.puddles.length);
  for (let i = 0; i < w.puddles.length; i++) {
    const p = w.puddles[i];
    const s = 0.6 + p.v * 18;
    m4.compose(pv.set(p.x, w.height(p.x, p.z) + 0.25, p.z), q.identity(), sc.set(s, 1, s * (0.7 + r() * 0.5)));
    puddles.setMatrixAt(i, m4);
  }
  puddles.computeBoundingSphere();
  group.add(puddles);
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const hidePuddle = (i: number) => {
    puddles.setMatrixAt(i, zero);
    puddles.instanceMatrix.needsUpdate = true;
  };

  // ---------- cielo e luci ----------
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uSun: oceanMat.uniforms.uSun, uFogColor: { value: FOG } },
    vertexShader: /* glsl */ `varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun; uniform vec3 uFogColor; varying vec3 vD;
      void main(){
        float y = vD.y;
        vec3 col = mix(uFogColor, vec3(0.36, 0.6, 0.86), smoothstep(0.0, 0.45, y));
        col = mix(col, vec3(0.75, 0.8, 0.82), smoothstep(0.0, -0.2, y));
        float s = max(dot(normalize(vD), uSun), 0.0);
        col += vec3(1.0, 0.9, 0.7) * (pow(s, 600.0) * 2.0 + pow(s, 12.0) * 0.18);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  sky.scale.setScalar(5000);
  group.add(sky);

  const hemi = new THREE.HemisphereLight(0xdfeeff, 0x6b6a4a, 1.25);
  group.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
  const sd = oceanMat.uniforms.uSun.value as THREE.Vector3;
  sun.position.copy(sd).multiplyScalar(400);
  sun.castShadow = opts.shadows;
  if (opts.shadows) {
    sun.shadow.mapSize.set(2048, 2048);
    const sc2 = sun.shadow.camera;
    sc2.left = -140;
    sc2.right = 140;
    sc2.top = 140;
    sc2.bottom = -140;
    sc2.near = 10;
    sc2.far = 1200;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.6;
  }
  group.add(sun, sun.target);

  return {
    group,
    sun,
    ocean,
    lakesMat,
    levels,
    puddles,
    fogMats,
    hidePuddle,
    syncLakes,
    update(t, cam) {
      oceanMat.uniforms.uTime.value = t;
      lakesMat.uniforms.uTime.value = t;
      sky.position.copy(cam);
    },
  };
}

function colorGeo(g: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = g.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = c.r;
    a[i * 3 + 1] = c.g;
    a[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return g.index ? g.toNonIndexed() : g;
}

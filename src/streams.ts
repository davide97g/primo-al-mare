// I torrenti in 3D: un nastro d'acqua per ogni corso (si allarga mentre cresce, schiuma bianca dove scende ripido,
// riflessi del cielo e del sole, bordo del colore del giocatore), la testa che ribolle e gli spruzzi.
import * as THREE from "three";
import { ACTIVE_TRAIL, MAXP, Race, Stream } from "./race";
import { FOG_GLSL, GLSL_NOISE, OUT_GLSL, SUN_DIR, fogUniforms } from "./terrain";
import { World } from "./world";

const VP = MAXP + 1; // + la testa, che si muove fra un punto e l'altro
const TAPER = 8;

let sharedIndex: THREE.BufferAttribute | null = null;
function index() {
  if (sharedIndex) return sharedIndex;
  const a = new Uint32Array((VP - 1) * 6);
  for (let i = 0; i < VP - 1; i++) {
    const b = i * 2;
    a.set([b, b + 2, b + 1, b + 1, b + 2, b + 3], i * 6);
  }
  return (sharedIndex = new THREE.BufferAttribute(a, 1));
}

const ribbonVS = /* glsl */ `
attribute vec3 aUv;
varying vec3 vUv; varying vec3 vW;
void main(){ vUv = aUv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const ribbonFS = /* glsl */ `
uniform float uTime; uniform vec3 uColor; uniform float uTint; uniform float uHead; uniform float uFade; uniform float uHit; uniform float uSpeed; uniform vec3 uSun;
varying vec3 vUv; varying vec3 vW;
${GLSL_NOISE}
${FOG_GLSL}
void main(){
  float along = vUv.x; float side = vUv.y; float steep = vUv.z; float e = abs(side);
  float t = uTime * uSpeed;
  float n = fbm3(vec2(along * 0.22 - t, side * 1.6));
  float rag = e + (vnoise(vec2(along * 0.7 - uTime * 2.2, side * 3.0)) - 0.5) * 0.16;
  if (rag > 0.985) discard;
  float dis = vnoise(vW.xz * 0.35);
  if (dis < uFade) discard;
  // acqua: più scura e profonda al centro, chiara sui bordi bassi
  vec3 deep = vec3(0.04, 0.42, 0.52);
  vec3 shallow = vec3(0.3, 0.8, 0.8);
  vec3 col = mix(deep, shallow, smoothstep(0.1, 0.95, e) * 0.8 + n * 0.2);
  vec3 tint = pow(uColor, vec3(1.0 / 2.2));
  col = mix(col, tint, uTint);
  // superficie che scorre: normale dal rumore
  float a1 = fbm3(vec2(along * 0.35 - t * 1.4, side * 2.2));
  float a2 = fbm3(vec2(along * 0.9 - t * 2.3, side * 4.5 + 3.0));
  vec3 nrm = normalize(vec3(side * 0.35 + (a2 - 0.5) * 0.7, 1.0, (a1 - 0.5) * 0.8));
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(1.0 - max(dot(nrm, V), 0.0), 4.0);
  col = mix(col, vec3(0.7, 0.85, 0.95), fres * 0.35);
  float sp = max(dot(reflect(-uSun, nrm), V), 0.0);
  col += vec3(1.0, 0.95, 0.82) * (pow(sp, 90.0) * 1.6 + pow(sp, 14.0) * 0.08);
  // schiuma: strisce che corrono, rapide dove scende ripido, bordi
  float streak = smoothstep(0.58, 0.86, fbm3(vec2(along * 0.12 - t * 1.25, side * 2.6 + 4.0)));
  float rapids = smoothstep(0.08, 0.55, steep);
  float churn = smoothstep(0.45 - rapids * 0.35, 0.8, fbm3(vec2(along * 0.6 - t * 2.6, side * 5.0)) + rapids * 0.25);
  float edge = smoothstep(0.66, 0.95, rag + n * 0.12);
  float headFoam = step(0.0, uHead) * (1.0 - smoothstep(${ACTIVE_TRAIL - 2}.0, ${ACTIVE_TRAIL}.0, uHead - along)) * smoothstep(0.3, 0.75, n + 0.3);
  float foam = clamp(streak * 0.3 + churn * (0.12 + rapids * 0.8) + edge * 0.7 + headFoam * 0.9, 0.0, 1.0);
  col = mix(col, vec3(0.95, 0.99, 1.0), foam);
  // bordo del colore del giocatore, per riconoscerlo da lontano
  col = mix(col, tint * 1.15, smoothstep(0.8, 0.93, e) * (1.0 - smoothstep(0.93, 0.985, rag)) * 0.65);
  col += pow(vnoise(vW.xz * 2.4 + vec2(uTime * 3.0, 0.0)), 16.0) * 1.6;
  col = mix(col, vec3(1.0, 0.3, 0.3), uHit * 0.55 * (0.5 + 0.5 * sin(uTime * 40.0)));
  if (dis < uFade + 0.08) col = mix(col, vec3(1.0), 0.8);
  float alpha = mix(0.97, 0.82, smoothstep(0.55, 0.98, e)) ;
  alpha = max(alpha, foam);
  gl_FragColor = vec4(applyFog(lin(col), length(cameraPosition - vW)), alpha);
  ${OUT_GLSL}
}`;

const headVS = /* glsl */ `varying vec3 vN; varying vec3 vW; varying vec3 vL;
void main(){ vL = position; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const headFS = /* glsl */ `uniform float uTime; uniform vec3 uColor; uniform vec3 uSun; varying vec3 vN; varying vec3 vW; varying vec3 vL;
${GLSL_NOISE} ${FOG_GLSL}
void main(){
  float n = fbm3(vL.xz * 3.0 + vec2(uTime * 2.2, uTime * 1.3)) + vL.y * 0.4;
  float n2 = vnoise(vL.xz * 9.0 - uTime * 4.0);
  if (n + n2 * 0.25 < 0.38) discard;
  vec3 col = mix(vec3(0.75, 0.95, 0.97), vec3(1.0), smoothstep(0.45, 0.8, n));
  col = mix(col, pow(uColor, vec3(1.0 / 2.2)), 0.12);
  col *= 0.8 + 0.3 * max(dot(normalize(vN), uSun), 0.0);
  gl_FragColor = vec4(applyFog(lin(col), length(cameraPosition - vW)), 0.95);
  ${OUT_GLSL}
}`;

type Ribbon = {
  s: Stream;
  mesh: THREE.Mesh;
  head: THREE.Mesh;
  pos: Float32Array;
  uv: Float32Array;
  built: number;
  mat: THREE.ShaderMaterial;
  fade: number;
};

export class StreamView {
  group = new THREE.Group();
  ribbons: Ribbon[] = [];
  private spray: THREE.Points;
  private sp: Float32Array;
  private sv: Float32Array;
  private sl: Float32Array;
  private sc: Float32Array;
  private sk = 0;
  private headGeo = new THREE.SphereGeometry(1, 28, 16);

  constructor(private race: Race, private world: World, fogMats: THREE.ShaderMaterial[]) {
    for (const s of race.streams) {
      const g = new THREE.BufferGeometry();
      const pos = new Float32Array(VP * 2 * 3);
      const uv = new Float32Array(VP * 2 * 3);
      const pa = new THREE.BufferAttribute(pos, 3);
      pa.setUsage(THREE.DynamicDrawUsage);
      const ua = new THREE.BufferAttribute(uv, 3);
      ua.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute("position", pa);
      g.setAttribute("aUv", ua);
      g.setIndex(index());
      g.setDrawRange(0, 0);
      const color = new THREE.Color(s.color);
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        uniforms: { uTime: { value: 0 }, uColor: { value: color }, uTint: { value: 0.3 }, uHead: { value: 0 }, uFade: { value: 0 }, uHit: { value: 0 }, uSpeed: { value: 2.5 }, uSun: { value: SUN_DIR }, ...fogUniforms() },
        vertexShader: ribbonVS,
        fragmentShader: ribbonFS,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      });
      fogMats.push(mat);
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
      const headMat = new THREE.ShaderMaterial({
        transparent: true,
        uniforms: { uTime: mat.uniforms.uTime, uColor: { value: color }, uSun: { value: SUN_DIR }, ...fogUniforms() },
        vertexShader: headVS,
        fragmentShader: headFS,
      });
      fogMats.push(headMat);
      const head = new THREE.Mesh(this.headGeo, headMat);
      head.renderOrder = 2;
      this.group.add(mesh, head);
      this.ribbons.push({ s, mesh, head, pos, uv, built: 0, mat, fade: 0 });
    }
    const NS = 4000;
    this.sp = new Float32Array(NS * 3);
    this.sv = new Float32Array(NS * 3);
    this.sl = new Float32Array(NS);
    this.sc = new Float32Array(NS * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.sp, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aLife", new THREE.BufferAttribute(this.sl, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aCol", new THREE.BufferAttribute(this.sc, 3).setUsage(THREE.DynamicDrawUsage));
    const pm = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 400 } },
      vertexShader: /* glsl */ `attribute float aLife; attribute vec3 aCol; uniform float uScale; varying float vL; varying vec3 vC;
        void main(){ vL = aLife; vC = aCol; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = aLife > 0.0 ? uScale * (0.25 + aLife * 0.45) / -mv.z : 0.0; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `varying float vL; varying vec3 vC; void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d); if (r > 0.5) discard;
        vec3 c = mix(vC, vec3(1.0), 0.75); gl_FragColor = vec4(c, (1.0 - smoothstep(0.15, 0.5, r)) * min(vL * 1.8, 0.85)); ${OUT_GLSL} }`,
    });
    this.spray = new THREE.Points(g, pm);
    this.spray.frustumCulled = false;
    this.spray.renderOrder = 3;
    this.group.add(this.spray);
  }

  setPixelScale(h: number) {
    (this.spray.material as THREE.ShaderMaterial).uniforms.uScale.value = h * 0.9;
  }

  private vert(r: Ribbon, vi: number, x: number, z: number, dx: number, dz: number, w: number, along: number, steep: number) {
    const W = this.world;
    const nx = -dz;
    const nz = dx;
    const hw = w * 0.5;
    const lx = x + nx * hw;
    const lz = z + nz * hw;
    const rx = x - nx * hw;
    const rz = z - nz * hw;
    const yc = W.surface(x, z);
    const o = vi * 6;
    r.pos[o] = lx;
    r.pos[o + 1] = Math.max(W.surface(lx, lz), yc - hw * 0.6) + 0.35;
    r.pos[o + 2] = lz;
    r.pos[o + 3] = rx;
    r.pos[o + 4] = Math.max(W.surface(rx, rz), yc - hw * 0.6) + 0.35;
    r.pos[o + 5] = rz;
    r.uv[o] = along;
    r.uv[o + 1] = -1;
    r.uv[o + 2] = steep;
    r.uv[o + 3] = along;
    r.uv[o + 4] = 1;
    r.uv[o + 5] = steep;
  }

  private build(r: Ribbon) {
    const s = r.s;
    const P = s.pts;
    const n = s.n;
    if (n < 1) return;
    const fixed = Math.max(0, n - TAPER);
    const from = Math.max(0, Math.min(r.built, fixed) - 1);
    const live = s.alive;
    const total = live ? n + 1 : n;
    const px = (i: number) => (i < n ? P[i * 4] : s.x);
    const pz = (i: number) => (i < n ? P[i * 4 + 1] : s.z);
    const W = this.world;
    for (let i = from; i < total; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(total - 1, i + 1);
      let dx = px(b) - px(a);
      let dz = pz(b) - pz(a);
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
      const steep = Math.max(0, (W.surface(px(a), pz(a)) - W.surface(px(b), pz(b))) / l);
      const w = i < n ? P[i * 4 + 2] : s.w;
      const fromHead = total - 1 - i;
      const taper = live ? Math.min(1, 0.4 + fromHead / TAPER) : 1;
      const along = i < n ? P[i * 4 + 3] : s.dist + Math.hypot(s.x - P[(n - 1) * 4], s.z - P[(n - 1) * 4 + 1]);
      this.vert(r, i, px(i), pz(i), dx, dz, w * taper, along, steep);
    }
    r.built = fixed;
    const g = r.mesh.geometry;
    const pa = g.getAttribute("position") as THREE.BufferAttribute;
    const ua = g.getAttribute("aUv") as THREE.BufferAttribute;
    pa.clearUpdateRanges();
    ua.clearUpdateRanges();
    pa.addUpdateRange(from * 6, (total - from) * 6);
    ua.addUpdateRange(from * 6, (total - from) * 6);
    pa.needsUpdate = true;
    ua.needsUpdate = true;
    g.setDrawRange(0, Math.max(0, total - 1) * 6);
    r.mat.uniforms.uHead.value = live ? s.dist : -100;
  }

  // torrenti ancora in cielo (fase di caduta): niente nastro né testa finché non toccano terra
  hold = new Set<number>();
  release(id: number) {
    if (!this.hold.delete(id)) return;
    const r = this.ribbons[id];
    r.mesh.visible = true;
    r.head.visible = r.s.alive;
  }

  update(dt: number, t: number, cam: THREE.Vector3) {
    for (const r of this.ribbons) {
      const s = r.s;
      if (this.hold.has(s.id)) {
        r.mesh.visible = false;
        r.head.visible = false;
        continue;
      }
      const u = r.mat.uniforms;
      u.uTime.value = t;
      u.uHit.value = Math.min(1, s.hit * 2);
      u.uSpeed.value = s.alive ? 1.2 + s.v * 0.16 : 0.7;
      if (s.state === "dead") {
        r.fade = Math.min(1.05, r.fade + dt * 0.45);
        u.uFade.value = r.fade;
        r.head.visible = false;
        if (r.fade >= 1.05) r.mesh.visible = false;
      }
      if (r.mesh.visible) this.build(r);
      if (s.alive) {
        r.head.position.set(s.x + Math.cos(s.a) * s.w * 0.15, s.y + 0.3, s.z + Math.sin(s.a) * s.w * 0.15);
        r.head.rotation.y = -s.a;
        const pulse = 1 + Math.sin(t * 9 + s.id) * 0.06;
        r.head.scale.set(s.w * 0.62 * pulse, s.w * (0.28 + (s.boost ? 0.12 : 0)), s.w * 0.52 * pulse);
        const d = Math.hypot(s.x - cam.x, s.z - cam.z);
        if (d < 180) {
          const rate = (s.v * 0.9 + s.w * 1.6) * (s.boost ? 2.4 : 1) * (s.drinking > 0 ? 1.8 : 1);
          let emit = rate * dt + Math.random();
          while (emit-- >= 1) this.emit(s);
        }
      } else if (s.state === "sea") r.head.visible = false;
    }
    const sp = this.sp;
    const sv = this.sv;
    const sl = this.sl;
    for (let i = 0; i < sl.length; i++) {
      if (sl[i] <= 0) continue;
      sl[i] -= dt * 1.5;
      sv[i * 3 + 1] -= 22 * dt;
      sp[i * 3] += sv[i * 3] * dt;
      sp[i * 3 + 1] += sv[i * 3 + 1] * dt;
      sp[i * 3 + 2] += sv[i * 3 + 2] * dt;
    }
    const g = this.spray.geometry;
    g.getAttribute("position").needsUpdate = true;
    g.getAttribute("aLife").needsUpdate = true;
    g.getAttribute("aCol").needsUpdate = true;
  }

  private emit(s: Stream) {
    const i = this.sk;
    this.sk = (this.sk + 1) % this.sl.length;
    const a = s.a + (Math.random() - 0.5) * 2.6;
    const side = (Math.random() - 0.5) * s.w;
    this.sp[i * 3] = s.x + Math.cos(s.a) * s.w * 0.4 - Math.sin(s.a) * side;
    this.sp[i * 3 + 1] = s.y + 0.5;
    this.sp[i * 3 + 2] = s.z + Math.sin(s.a) * s.w * 0.4 + Math.cos(s.a) * side;
    const sp = s.v * (0.3 + Math.random() * 0.6);
    this.sv[i * 3] = Math.cos(a) * sp;
    this.sv[i * 3 + 1] = 3 + Math.random() * 6 + s.w;
    this.sv[i * 3 + 2] = Math.sin(a) * sp;
    this.sl[i] = 0.5 + Math.random() * 0.5;
    const c = new THREE.Color(s.color);
    this.sc[i * 3] = c.r;
    this.sc[i * 3 + 1] = c.g;
    this.sc[i * 3 + 2] = c.b;
  }

  burst(x: number, y: number, z: number, color: number, n: number, power = 10) {
    const c = new THREE.Color(color);
    for (let k = 0; k < n; k++) {
      const i = this.sk;
      this.sk = (this.sk + 1) % this.sl.length;
      const a = Math.random() * Math.PI * 2;
      const sp = power * (0.3 + Math.random());
      this.sp.set([x, y + 0.5, z], i * 3);
      this.sv.set([Math.cos(a) * sp, power * (0.6 + Math.random()), Math.sin(a) * sp], i * 3);
      this.sl[i] = 0.8 + Math.random() * 0.6;
      this.sc.set([c.r, c.g, c.b], i * 3);
    }
  }
}

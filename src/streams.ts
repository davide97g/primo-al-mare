// I torrenti in 3D: un nastro d'acqua che scorre per ogni corso (si allarga mentre cresce), la testa schiumosa
// e gli spruzzi.
import * as THREE from "three";
import { MAXP, Race, Stream } from "./race";
import { FOG_GLSL, GLSL_NOISE, fogUniforms } from "./terrain";
import { World } from "./world";

const VP = MAXP + 1; // + la testa, che si muove fra un punto e l'altro
const TAPER = 7;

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
attribute vec2 aUv;
varying vec2 vUv; varying vec3 vW;
void main(){ vUv = aUv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const ribbonFS = /* glsl */ `
uniform float uTime; uniform vec3 uColor; uniform float uHead; uniform float uFade; uniform float uHit; uniform float uSpeed;
varying vec2 vUv; varying vec3 vW;
${GLSL_NOISE}
${FOG_GLSL}
void main(){
  float along = vUv.x; float side = vUv.y; float e = abs(side);
  float flow = along * 0.22 - uTime * uSpeed;
  float n = fbm3(vec2(flow, side * 1.6));
  float rag = e + (vnoise(vec2(along * 0.6 - uTime * 2.0, side * 3.0)) - 0.5) * 0.18;
  if (rag > 0.98) discard;
  float dis = vnoise(vW.xz * 0.35);
  if (dis < uFade) discard;
  vec3 water = vec3(0.16, 0.72, 0.78);
  vec3 col = mix(water, uColor, 0.52);
  col *= 0.78 + 0.3 * e;
  float streak = smoothstep(0.55, 0.85, fbm3(vec2(along * 0.12 - uTime * uSpeed * 1.3, side * 2.6 + 4.0)));
  col = mix(col, vec3(0.95, 0.99, 1.0), streak * 0.55);
  float edge = smoothstep(0.62, 0.93, rag + n * 0.12);
  col = mix(col, vec3(0.97, 1.0, 1.0), edge * 0.8);
  float headFoam = smoothstep(9.0, 0.0, uHead - along);
  col = mix(col, vec3(1.0), headFoam * smoothstep(0.35, 0.8, n + 0.25) * 0.8);
  float spark = pow(vnoise(vW.xz * 2.2 + vec2(uTime * 3.0, 0.0)), 14.0) * 2.0;
  col += spark;
  col = mix(col, vec3(1.0, 0.35, 0.35), uHit * 0.6 * (0.5 + 0.5 * sin(uTime * 40.0)));
  if (dis < uFade + 0.08) col = mix(col, vec3(1.0), 0.8);
  gl_FragColor = vec4(applyFog(col, length(cameraPosition - vW)), 1.0);
}`;

type Ribbon = {
  s: Stream;
  mesh: THREE.Mesh;
  head: THREE.Mesh;
  pos: Float32Array;
  uv: Float32Array;
  built: number; // punti costruiti per sempre (esclusa la coda che si assottiglia)
  mat: THREE.ShaderMaterial;
  fade: number;
};

export class StreamView {
  group = new THREE.Group();
  ribbons: Ribbon[] = [];
  private spray: THREE.Points;
  private sp: Float32Array; // posizioni
  private sv: Float32Array; // velocità
  private sl: Float32Array; // vita
  private sc: Float32Array; // colore
  private sk = 0;
  private headGeo = new THREE.SphereGeometry(1, 20, 12);

  constructor(private race: Race, private world: World, fogMats: THREE.ShaderMaterial[]) {
    for (const s of race.streams) {
      const g = new THREE.BufferGeometry();
      const pos = new Float32Array(VP * 2 * 3);
      const uv = new Float32Array(VP * 2 * 2);
      const pa = new THREE.BufferAttribute(pos, 3);
      pa.setUsage(THREE.DynamicDrawUsage);
      const ua = new THREE.BufferAttribute(uv, 2);
      ua.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute("position", pa);
      g.setAttribute("aUv", ua);
      g.setIndex(index());
      g.setDrawRange(0, 0);
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(s.color) }, uHead: { value: 0 }, uFade: { value: 0 }, uHit: { value: 0 }, uSpeed: { value: 2.5 }, ...fogUniforms() },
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
      const headMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(s.color).lerp(new THREE.Color(0xffffff), 0.55), roughness: 0.25, metalness: 0, emissive: new THREE.Color(s.color), emissiveIntensity: 0.25 });
      const head = new THREE.Mesh(this.headGeo, headMat);
      head.castShadow = false;
      this.group.add(mesh, head);
      this.ribbons.push({ s, mesh, head, pos, uv, built: 0, mat, fade: 0 });
    }
    // spruzzi
    const NS = 2400;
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
        void main(){ vL = aLife; vC = aCol; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = aLife > 0.0 ? uScale * (0.35 + aLife * 0.5) / -mv.z : 0.0; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `varying float vL; varying vec3 vC; void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d); if (r > 0.5) discard; gl_FragColor = vec4(mix(vC, vec3(1.0), 0.6), smoothstep(0.5, 0.2, r) * min(vL * 2.0, 0.9)); }`,
    });
    this.spray = new THREE.Points(g, pm);
    this.spray.frustumCulled = false;
    this.spray.renderOrder = 3;
    this.group.add(this.spray);
  }

  setPixelScale(h: number) {
    (this.spray.material as THREE.ShaderMaterial).uniforms.uScale.value = h * 0.9;
  }

  private vert(r: Ribbon, vi: number, x: number, z: number, dx: number, dz: number, w: number, along: number) {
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
    const u = vi * 4;
    r.uv[u] = along;
    r.uv[u + 1] = -1;
    r.uv[u + 2] = along;
    r.uv[u + 3] = 1;
  }

  private build(r: Ribbon) {
    const s = r.s;
    const P = s.pts;
    const n = s.n;
    if (n < 1) return;
    const fixed = Math.max(0, n - TAPER);
    const from = Math.max(0, Math.min(r.built, fixed) - 1);
    const live = s.alive;
    const total = live ? n + 1 : n; // la testa
    const px = (i: number) => (i < n ? P[i * 4] : s.x);
    const pz = (i: number) => (i < n ? P[i * 4 + 1] : s.z);
    for (let i = from; i < total; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(total - 1, i + 1);
      let dx = px(b) - px(a);
      let dz = pz(b) - pz(a);
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
      const w = i < n ? P[i * 4 + 2] : s.w;
      const fromHead = total - 1 - i;
      const taper = live ? Math.min(1, 0.45 + fromHead / TAPER) : 1;
      const along = i < n ? P[i * 4 + 3] : s.dist + Math.hypot(s.x - P[(n - 1) * 4], s.z - P[(n - 1) * 4 + 1]);
      this.vert(r, i, px(i), pz(i), dx, dz, w * taper, along);
    }
    r.built = fixed;
    const g = r.mesh.geometry;
    const pa = g.getAttribute("position") as THREE.BufferAttribute;
    const ua = g.getAttribute("aUv") as THREE.BufferAttribute;
    pa.clearUpdateRanges();
    ua.clearUpdateRanges();
    pa.addUpdateRange(from * 6, (total - from) * 6);
    ua.addUpdateRange(from * 4, (total - from) * 4);
    pa.needsUpdate = true;
    ua.needsUpdate = true;
    g.setDrawRange(0, Math.max(0, total - 1) * 6);
    r.mat.uniforms.uHead.value = live ? s.dist + 2 : -100;
  }

  update(dt: number, t: number, cam: THREE.Vector3) {
    for (const r of this.ribbons) {
      const s = r.s;
      const u = r.mat.uniforms;
      u.uTime.value = t;
      u.uHit.value = Math.min(1, s.hit * 2);
      u.uSpeed.value = s.alive ? 1.2 + s.v * 0.16 : 0.6;
      if (s.state === "dead") {
        r.fade = Math.min(1.05, r.fade + dt * 0.45);
        u.uFade.value = r.fade;
        r.head.visible = false;
        if (r.fade >= 1.05) r.mesh.visible = false;
      }
      if (r.mesh.visible) this.build(r);
      if (s.alive) {
        const y = s.y + 0.35;
        r.head.position.set(s.x, y, s.z);
        r.head.rotation.y = -s.a;
        const pulse = 1 + Math.sin(t * 9 + s.id) * 0.05;
        r.head.scale.set(s.w * 0.62 * pulse, s.w * 0.32, s.w * 0.5 * pulse);
        // spruzzi solo vicino alla camera
        const d = Math.hypot(s.x - cam.x, s.z - cam.z);
        if (d < 160) {
          const rate = (s.v * 0.6 + s.w * 1.2) * (s.boost ? 2.2 : 1) * (s.drinking > 0 ? 1.8 : 1);
          let emit = rate * dt + Math.random();
          while (emit-- >= 1) this.emit(s);
        }
      } else if (s.state === "sea") r.head.visible = false;
    }
    // spruzzi
    const sp = this.sp;
    const sv = this.sv;
    const sl = this.sl;
    for (let i = 0; i < sl.length; i++) {
      if (sl[i] <= 0) continue;
      sl[i] -= dt * 1.6;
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
    const a = s.a + (Math.random() - 0.5) * 2.4;
    const side = (Math.random() - 0.5) * s.w;
    this.sp[i * 3] = s.x + Math.cos(s.a) * s.w * 0.4 - Math.sin(s.a) * side;
    this.sp[i * 3 + 1] = s.y + 0.5;
    this.sp[i * 3 + 2] = s.z + Math.sin(s.a) * s.w * 0.4 + Math.cos(s.a) * side;
    const sp = s.v * (0.3 + Math.random() * 0.6);
    this.sv[i * 3] = Math.cos(a) * sp;
    this.sv[i * 3 + 1] = 4 + Math.random() * 6 + s.w;
    this.sv[i * 3 + 2] = Math.sin(a) * sp;
    this.sl[i] = 0.6 + Math.random() * 0.5;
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

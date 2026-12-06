// La caduta: tutti gli 80 torrenti piovono dal cielo insieme, ognuno sul punto scelto, e si schiantano sull'isola.
// Una goccia allungata con una scia d'acqua che scorre; all'impatto il torrente comincia a scendere a valle.
import * as THREE from "three";
import { FALL, type Race } from "./race";
import { GLSL_NOISE, OUT_GLSL } from "./terrain";

export { FALL };
const H0 = 430; // quota di partenza sopra il punto d'atterraggio
const BACK = 90; // arrivano un po' in diagonale, da monte

export class Drop {
  group = new THREE.Group();
  private heads: THREE.InstancedMesh;
  private trails: THREE.InstancedMesh;
  private time = { value: 0 };
  private land: Float32Array; // istante d'atterraggio di ciascuno
  landed: boolean[];
  t = -1; // tempo dall'inizio della caduta (-1: ferma)

  constructor(private race: Race) {
    const n = race.streams.length;
    this.land = new Float32Array(n);
    this.landed = new Array(n).fill(false);
    // goccia: sfera stirata, appuntita in alto
    const hg = new THREE.SphereGeometry(1, 22, 16);
    const p = hg.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      const k = y > 0 ? 1 - y * 0.55 : 1;
      p.setXYZ(i, p.getX(i) * k, y > 0 ? y * 2.6 : y, p.getZ(i) * k);
    }
    hg.computeVertexNormals();
    const hm = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0.05, emissive: 0x2a6f8a, emissiveIntensity: 0.6, transparent: true, opacity: 0.92 });
    this.heads = new THREE.InstancedMesh(hg, hm, n);
    this.heads.frustumCulled = false;
    // scia: un tronco di cono aperto, dal basso (y=0, la goccia) in alto (y=1), sfumato e con l'acqua che scorre
    const tg = new THREE.CylinderGeometry(0.15, 1, 1, 14, 6, true).translate(0, 0.5, 0);
    const tm = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: { uTime: this.time },
      vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vC; varying vec3 vN; varying vec3 vV;
        void main(){ vUv = uv;
          #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
          #else
          vC = vec3(1.0);
          #endif
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vN = normalize(mat3(modelMatrix * instanceMatrix) * normal); vV = normalize(cameraPosition - w.xyz);
          gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */ `varying vec2 vUv; varying vec3 vC; varying vec3 vN; varying vec3 vV; uniform float uTime; ${GLSL_NOISE}
        void main(){
          float along = vUv.y; // 0 alla goccia, 1 in cima
          float flow = vnoise(vec2(vUv.x * 9.0, along * 7.0 + uTime * 9.0));
          float streak = smoothstep(0.55, 0.9, vnoise(vec2(vUv.x * 22.0, along * 3.0 + uTime * 6.0)));
          float rim = pow(1.0 - abs(dot(vN, vV)), 1.2);
          float a = pow(1.0 - along, 1.6) * (0.35 + 0.45 * rim + 0.25 * flow) + streak * (1.0 - along) * 0.5;
          vec3 c = mix(mix(vec3(0.55, 0.85, 0.95), vC, 0.35), vec3(1.0), 0.35 * flow + streak * 0.6);
          if (a < 0.01) discard;
          gl_FragColor = vec4(c, a); ${OUT_GLSL} }`,
    });
    this.trails = new THREE.InstancedMesh(tg, tm, n);
    this.trails.frustumCulled = false;
    const col = new THREE.Color();
    for (const s of race.streams) {
      // gli altri atterrano tutti entro mezzo secondo dal mio: "tutti insieme"
      const h = Math.sin(s.id * 91.7 + 3.1) * 43758.5453;
      this.land[s.id] = s.id === race.meId ? FALL : FALL + (h - Math.floor(h) - 0.5) * 0.7;
      col.set(s.color).lerp(new THREE.Color(0xffffff), 0.45);
      this.heads.setColorAt(s.id, col);
      this.trails.setColorAt(s.id, col.set(s.color));
    }
    this.group.add(this.trails, this.heads);
    this.group.visible = false;
  }

  start() {
    this.t = 0;
    this.landed.fill(false);
    this.group.visible = true;
  }
  stop() {
    this.t = -1;
    this.group.visible = false;
  }

  // posizione della goccia di s al tempo t (y = quota); u: avanzamento 0..1
  pos(id: number, t: number, out: THREE.Vector3) {
    const s = this.race.streams[id];
    const u = Math.min(1, Math.max(0, t / this.land[id]));
    const fall = 0.22 * u + 0.78 * u * u; // parte già in velocità e accelera
    const back = BACK * (1 - u);
    out.set(s.x - Math.cos(s.a) * back, s.y + H0 * (1 - fall), s.z - Math.sin(s.a) * back);
    return u;
  }

  // avanza; restituisce chi ha appena toccato terra
  update(dt: number, t: number): number[] {
    this.time.value += dt;
    if (this.t < 0) return [];
    this.t = t;
    const hit: number[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const p2 = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const sc = new THREE.Vector3();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const s of this.race.streams) {
      const i = s.id;
      if (this.landed[i]) {
        this.heads.setMatrixAt(i, zero);
        this.trails.setMatrixAt(i, zero);
        continue;
      }
      const u = this.pos(i, t, p);
      if (u >= 1) {
        this.landed[i] = true;
        hit.push(i);
        this.heads.setMatrixAt(i, zero);
        this.trails.setMatrixAt(i, zero);
        continue;
      }
      // direzione di moto: da qui a un attimo prima
      this.pos(i, t - 0.05, p2);
      dir.subVectors(p2, p); // verso l'alto/dietro: dove sta la scia
      const sp = dir.length() / 0.05;
      dir.normalize();
      q.setFromUnitVectors(up, dir);
      const r = (s.id === this.race.meId ? 3.4 : 2.6) * (0.9 + Math.min(0.5, s.m));
      // la punta della goccia sta dalla parte della scia, il tondo davanti
      const wob = 1 + Math.sin(this.time.value * 30 + i) * 0.06;
      m.compose(p, q, sc.set(r * wob, r * (1 + Math.min(0.8, sp / 400)), r * wob));
      this.heads.setMatrixAt(i, m);
      const L = Math.min(150, 12 + sp * 0.32);
      m.compose(p, q, sc.set(r * 0.9, L, r * 0.9));
      this.trails.setMatrixAt(i, m);
    }
    this.heads.instanceMatrix.needsUpdate = true;
    this.trails.instanceMatrix.needsUpdate = true;
    return hit;
  }
}

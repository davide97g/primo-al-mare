// Effetti che danno vita alla scena: cerchi d'onda sull'acqua, stormi di uccelli, pesci che saltano nei laghi.
import * as THREE from "three";
import { FOG_GLSL, GLSL_NOISE, OUT_GLSL, fogUniforms } from "./terrain";
import { HALF, World } from "./world";

const RINGS = 96;

export class Fx {
  group = new THREE.Group();
  private ringMesh: THREE.InstancedMesh;
  private rT0: THREE.InstancedBufferAttribute;
  private rCol: THREE.InstancedBufferAttribute;
  private rk = 0;
  private time = { value: 0 };
  private birds: THREE.InstancedMesh;
  private flocks: { cx: number; cz: number; y: number; r: number; sp: number; ph: number; n: number; vx: number; vz: number }[] = [];
  private fish: THREE.Mesh;
  private fishT = -1;
  private fishFrom = new THREE.Vector3();
  private fishTo = new THREE.Vector3();
  private fishWait = 3;
  onFish: ((x: number, z: number, big: boolean) => void) | null = null;
  fogMats: THREE.ShaderMaterial[] = [];

  constructor(private w: World) {
    // cerchi d'onda: un quadrato piatto per istanza, l'anello lo disegna lo shader
    const g = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const ig = new THREE.InstancedBufferGeometry();
    ig.index = g.index;
    ig.setAttribute("position", g.getAttribute("position"));
    ig.setAttribute("uv", g.getAttribute("uv"));
    this.rT0 = new THREE.InstancedBufferAttribute(new Float32Array(RINGS * 2).fill(-100), 2); // inizio, durata
    this.rCol = new THREE.InstancedBufferAttribute(new Float32Array(RINGS * 3).fill(1), 3);
    ig.setAttribute("aT", this.rT0);
    ig.setAttribute("aCol", this.rCol);
    const rm = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: this.time, ...fogUniforms() },
      vertexShader: /* glsl */ `attribute vec2 aT; attribute vec3 aCol; varying vec2 vUv; varying float vA; varying vec3 vC; varying vec3 vW;
        uniform float uTime;
        void main(){ vUv = uv; vC = aCol; vA = clamp((uTime - aT.x) / aT.y, 0.0, 1.0);
          if (uTime < aT.x || vA >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */ `varying vec2 vUv; varying float vA; varying vec3 vC; varying vec3 vW; ${GLSL_NOISE} ${FOG_GLSL}
        void main(){ float r = length(vUv - 0.5) * 2.0; float e = 1.0 - pow(1.0 - vA, 2.5);
          float ring = smoothstep(0.09, 0.0, abs(r - e * 0.95)) + 0.5 * smoothstep(0.06, 0.0, abs(r - e * 0.62));
          float a = ring * (1.0 - vA) * (0.75 + 0.25 * vnoise(vW.xz * 2.0));
          if (a < 0.01) discard;
          vec3 c = mix(vec3(1.0), vC, 0.35);
          gl_FragColor = vec4(applyFog(c, length(cameraPosition - vW)), a); ${OUT_GLSL} }`,
    });
    this.fogMats.push(rm);
    this.ringMesh = new THREE.InstancedMesh(ig as unknown as THREE.BufferGeometry, rm, RINGS);
    this.ringMesh.frustumCulled = false;
    this.ringMesh.renderOrder = 4;
    this.group.add(this.ringMesh);

    // stormi: due ali triangolari che battono nel vertex shader
    const bg = new THREE.BufferGeometry();
    bg.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0.5, 0, 0, -0.6, -1.6, 0, -0.1, 0, 0, 0.5, 0, 0, -0.6, 1.6, 0, -0.1, 0, 0.1, 0.7, 0, 0, -0.6, 0, -0.05, 0.3], 3));
    bg.computeVertexNormals();
    const bm = new THREE.MeshStandardMaterial({ color: 0x2a2a30, roughness: 0.8, side: THREE.DoubleSide });
    bm.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = this.time;
      sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nuniform float uTime;").replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        { float ph = float(gl_InstanceID) * 1.7; transformed.y += sin(uTime * 9.0 + ph) * abs(position.x) * 0.7; }`,
      );
    };
    const NB = 70;
    this.birds = new THREE.InstancedMesh(bg, bm, NB);
    this.birds.frustumCulled = false;
    this.group.add(this.birds);
    let left = NB;
    while (left > 0) {
      const n = Math.min(left, 6 + Math.floor(Math.random() * 8));
      left -= n;
      this.flocks.push({
        cx: (Math.random() * 2 - 1) * HALF * 0.6,
        cz: (Math.random() * 2 - 1) * HALF * 0.6,
        y: w.maxH * 0.6 + Math.random() * 60,
        r: 25 + Math.random() * 40,
        sp: (0.25 + Math.random() * 0.25) * (Math.random() < 0.5 ? -1 : 1),
        ph: Math.random() * 6,
        n,
        vx: (Math.random() - 0.5) * 6,
        vz: (Math.random() - 0.5) * 6,
      });
    }

    // pesce
    const fg = new THREE.SphereGeometry(1, 12, 8).scale(0.35, 0.3, 1.1);
    const tail = new THREE.ConeGeometry(0.35, 0.6, 4).rotateX(Math.PI / 2).translate(0, 0, -1.2);
    const fishGeo = new THREE.BufferGeometry().copy(fg);
    this.fish = new THREE.Mesh(fishGeo, new THREE.MeshStandardMaterial({ color: 0xc9d6dc, metalness: 0.6, roughness: 0.3 }));
    this.fish.add(new THREE.Mesh(tail, this.fish.material));
    this.fish.visible = false;
    this.group.add(this.fish);
  }

  ring(x: number, y: number, z: number, size: number, color = 0xffffff, dur = 1.2, delay = 0) {
    const i = this.rk;
    this.rk = (this.rk + 1) % RINGS;
    // l'anello si adagia sul pendio, non lo taglia
    const [gx, gz] = this.w.gradient(x, z);
    const n = new THREE.Vector3(-gx, 1, -gz).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y + 0.45, z).addScaledVector(n, 0.3), q, new THREE.Vector3(size, 1, size));
    this.ringMesh.setMatrixAt(i, m);
    this.ringMesh.instanceMatrix.needsUpdate = true;
    this.rT0.setXY(i, this.time.value + delay, dur);
    this.rT0.needsUpdate = true;
    const c = new THREE.Color(color);
    this.rCol.setXYZ(i, c.r, c.g, c.b);
    this.rCol.needsUpdate = true;
  }

  update(t: number, dt: number, cam: THREE.Vector3) {
    this.time.value = t;
    // uccelli
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1.1, 1.1, 1.1);
    let k = 0;
    for (const f of this.flocks) {
      f.cx += f.vx * dt;
      f.cz += f.vz * dt;
      if (Math.abs(f.cx) > HALF * 0.7) f.vx *= -1;
      if (Math.abs(f.cz) > HALF * 0.7) f.vz *= -1;
      for (let i = 0; i < f.n; i++) {
        const a = t * f.sp + f.ph + i * 0.35;
        const rr = f.r + Math.sin(i * 2.3) * 8;
        p.set(f.cx + Math.cos(a) * rr, f.y + Math.sin(t * 0.7 + i) * 3 + Math.sin(i * 1.3) * 4, f.cz + Math.sin(a) * rr);
        const head = a + (f.sp > 0 ? Math.PI / 2 : -Math.PI / 2);
        e.set(0, -head + Math.PI / 2, Math.sin(t + i) * 0.2);
        m.compose(p, q.setFromEuler(e), s);
        this.birds.setMatrixAt(k++, m);
      }
    }
    this.birds.instanceMatrix.needsUpdate = true;
    // un pesce salta in un lago vicino
    if (this.fishT < 0) {
      this.fishWait -= dt;
      if (this.fishWait <= 0) {
        this.fishWait = 2 + Math.random() * 4;
        let best = -1;
        let bd = 160;
        for (const L of this.w.lakes) {
          const d = Math.hypot(L.cx - cam.x, L.cz - cam.z);
          if (d < bd && L.left / L.cap > 0.3 && L.r > 12) {
            bd = d;
            best = L.id;
          }
        }
        if (best >= 0) {
          const L = this.w.lakes[best];
          for (let tries = 0; tries < 10; tries++) {
            const x = L.cx + (Math.random() - 0.5) * L.r;
            const z = L.cz + (Math.random() - 0.5) * L.r;
            if (this.w.lakeAt(x, z) !== best) continue;
            const a = Math.random() * 6.28;
            this.fishFrom.set(x, L.cur, z);
            this.fishTo.set(x + Math.cos(a) * 5, L.cur, z + Math.sin(a) * 5);
            this.fishT = 0;
            this.fish.visible = true;
            this.ring(x, L.cur - 0.4, z, 3, 0xffffff, 1.4);
            this.onFish?.(x, z, false);
            break;
          }
        }
      }
    } else {
      this.fishT += dt / 0.9;
      const u = Math.min(1, this.fishT);
      p.lerpVectors(this.fishFrom, this.fishTo, u);
      p.y += Math.sin(u * Math.PI) * 3.2;
      this.fish.position.copy(p);
      this.fish.lookAt(this.fishTo.x, this.fishTo.y + Math.cos(u * Math.PI) * 6, this.fishTo.z);
      if (u >= 1) {
        this.fishT = -1;
        this.fish.visible = false;
        this.ring(this.fishTo.x, this.fishTo.y - 0.4, this.fishTo.z, 3.5, 0xffffff, 1.5);
        this.onFish?.(this.fishTo.x, this.fishTo.z, true);
      }
    }
  }
}

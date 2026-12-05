// L'isola: altezze, laghi (riempimento delle conche), campo "distanza dal mare", pozzanghere e partenze.
// Logica pura, niente grafica: la usano il gioco e `bun run sim`.
import { clamp, fbm, ridged, rng, simplex, smooth } from "./noise";

export type MapId = "isola" | "catena" | "laghi";
export const MAPS: { id: MapId; name: string; desc: string }[] = [
  { id: "isola", name: "Isola dei Picchi", desc: "Un massiccio al centro, valli che scendono da tutte le parti." },
  { id: "catena", name: "Catena del Drago", desc: "Una cresta lunga e due coste: scegli il versante giusto." },
  { id: "laghi", name: "Altopiano dei Laghi", desc: "Un altopiano pieno di laghi da bere, poi giù dalle scogliere." },
];

export const SIZE = 2400;
export const N = 449;
export const CELL = SIZE / (N - 1);
export const HALF = SIZE / 2;
export const KM_PER_UNIT = 0.02;

export type Lake = {
  id: number;
  level: number; // livello pieno
  floor: number; // fondo (min altezza)
  cur: number; // livello attuale
  cap: number; // acqua totale (in "m", la massa dei torrenti)
  left: number;
  cx: number;
  cz: number;
  r: number;
  cells: number[];
};

export type Puddle = { x: number; z: number; v: number; alive: boolean };

export class World {
  h = new Float32Array(N * N);
  lakeOf = new Int16Array(N * N).fill(-1);
  shore = new Int16Array(N * N).fill(-1); // laghi + bordo basso, solo per il disegno
  lakes: Lake[] = [];
  cost = new Float32Array(N * N);
  puddles: Puddle[] = [];
  spawns: { x: number; z: number }[] = [];
  maxH = 0;
  landCost = 0;

  constructor(public map: MapId, public seed: number) {
    this.genHeights();
    this.genLakes();
    this.genCost();
    this.genPuddles();
    this.genSpawns(80);
  }

  // ---------- generazione ----------
  private genHeights() {
    const s = this.seed;
    const n1 = simplex(s * 7 + 1);
    const n2 = simplex(s * 7 + 2);
    const n3 = simplex(s * 7 + 3);
    const nw = simplex(s * 7 + 4);
    const r = rng(s * 13 + 5);
    const ang = r() * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // conche per i laghi
    const craters: { x: number; z: number; r: number; d: number }[] = [];
    const nCr = this.map === "laghi" ? 60 : this.map === "isola" ? 26 : 28;
    for (let k = 0; k < nCr; k++) {
      const a = r() * Math.PI * 2;
      const rr = (0.12 + r() * 0.5) * HALF * (this.map === "laghi" ? 0.85 : 0.75);
      craters.push({ x: Math.cos(a) * rr, z: Math.sin(a) * rr, r: 18 + r() * (this.map === "laghi" ? 34 : 26), d: 6 + r() * 9 });
    }
    for (let gz = 0; gz < N; gz++) {
      for (let gx = 0; gx < N; gx++) {
        const x = -HALF + gx * CELL;
        const z = -HALF + gz * CELL;
        const u = x / HALF;
        const v = z / HALF;
        // contorno dell'isola deformato
        const wx = u + 0.22 * fbm(nw, u * 1.3, v * 1.3, 3);
        const wz = v + 0.22 * fbm(nw, u * 1.3 + 9.1, v * 1.3 - 3.7, 3);
        let d: number;
        let core: number;
        if (this.map === "catena") {
          const along = wx * ca + wz * sa;
          const across = -wx * sa + wz * ca;
          d = Math.hypot(along / 1.0, across / 0.62);
          const ridgeLine = Math.abs(across - 0.12 * Math.sin(along * 3.1));
          core = smooth(0.42, 0.0, ridgeLine) * smooth(1.0, 0.55, Math.abs(along));
        } else {
          d = Math.hypot(wx, wz);
          core = smooth(0.95, 0.05, d);
        }
        d *= 1 + 0.08 * fbm(n3, u * 4, v * 4, 3);
        const land = smooth(0.98, 0.55, d);
        const mount = ridged(n1, u * 2.6 + 3.3, v * 2.6 - 1.7, 5);
        const hills = fbm(n2, u * 3.2, v * 3.2, 5) * 0.5 + 0.5;
        let h: number;
        if (this.map === "laghi") {
          const plateau = smooth(0.95, 0.72, d);
          h = -30 + 44 * land + plateau * (46 + hills * 22) + core * mount * 60 * smooth(0.6, 0.1, d);
        } else {
          h = -30 + 42 * land + land * (Math.pow(core, 1.2) * mount * 150 + hills * 26 * (0.4 + core));
        }
        // valli incise dalle creste: rende i percorsi leggibili
        h -= land * 10 * smooth(0.35, 0.0, Math.abs(fbm(n3, u * 5 + 2, v * 5 - 2, 2)));
        for (const c of craters) {
          const q = Math.hypot(x - c.x, z - c.z) / c.r;
          if (q < 2.2) h += c.d * (0.35 * Math.exp(-((q - 1.15) ** 2) * 6) - Math.exp(-q * q * 1.6)) * land;
        }
        this.h[gx + gz * N] = h;
        if (h > this.maxH) this.maxH = h;
      }
    }
  }

  private genLakes() {
    const { h } = this;
    // priority flood: livello a cui l'acqua resta in ogni cella
    const filled = new Float32Array(N * N).fill(Infinity);
    const heap = new MinHeap();
    for (let i = 0; i < N * N; i++) {
      const gx = i % N;
      const gz = (i / N) | 0;
      if (gx === 0 || gz === 0 || gx === N - 1 || gz === N - 1 || h[i] < 0) {
        filled[i] = Math.max(h[i], Math.min(h[i], 0));
        heap.push(i, filled[i]);
      }
    }
    const done = new Uint8Array(N * N);
    while (heap.size) {
      const i = heap.pop();
      if (done[i]) continue;
      done[i] = 1;
      const gx = i % N;
      const gz = (i / N) | 0;
      for (let k = 0; k < 4; k++) {
        const nx = gx + (k === 0 ? 1 : k === 1 ? -1 : 0);
        const nz = gz + (k === 2 ? 1 : k === 3 ? -1 : 0);
        if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
        const j = nx + nz * N;
        if (done[j]) continue;
        const f = Math.max(h[j], filled[i]);
        if (f < filled[j]) {
          filled[j] = f;
          heap.push(j, f);
        }
      }
    }
    // componenti allagate
    const seen = new Uint8Array(N * N);
    const wet = (i: number) => filled[i] - h[i] > 0.5 && filled[i] > 2;
    for (let i = 0; i < N * N; i++) {
      if (seen[i] || !wet(i)) continue;
      const cells: number[] = [];
      const stack = [i];
      seen[i] = 1;
      while (stack.length) {
        const c = stack.pop()!;
        cells.push(c);
        const gx = c % N;
        const gz = (c / N) | 0;
        for (let k = 0; k < 4; k++) {
          const nx = gx + (k === 0 ? 1 : k === 1 ? -1 : 0);
          const nz = gz + (k === 2 ? 1 : k === 3 ? -1 : 0);
          if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
          const j = nx + nz * N;
          // stesso pelo d'acqua: conche a quote diverse sono laghi diversi
          if (!seen[j] && wet(j) && Math.abs(filled[j] - filled[c]) < 0.05) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
      if (cells.length < 8 || this.lakes.length >= 220) continue;
      let level = 0;
      let floor = Infinity;
      let vol = 0;
      let sx = 0;
      let sz = 0;
      for (const c of cells) {
        level = Math.max(level, filled[c]);
        floor = Math.min(floor, h[c]);
        vol += filled[c] - h[c];
        sx += c % N;
        sz += (c / N) | 0;
      }
      if (level - floor < 1.2) continue;
      const id = this.lakes.length;
      for (const c of cells) this.lakeOf[c] = id;
      const cx = -HALF + (sx / cells.length) * CELL;
      const cz = -HALF + (sz / cells.length) * CELL;
      const cap = clamp(0.08 + vol * 0.0022, 0.1, 2.2);
      this.lakes.push({ id, level, floor: floor + 0.4, cur: level, cap, left: cap, cx, cz, r: Math.sqrt(cells.length / Math.PI) * CELL, cells });
    }
    // bordo basso (acqua sotto mezzo metro): solo per disegnare la riva dove l'acqua tocca terra, il gioco non lo vede
    const queue: number[] = [];
    for (let i = 0; i < N * N; i++) if (this.lakeOf[i] >= 0) {
      this.shore[i] = this.lakeOf[i];
      queue.push(i);
    }
    while (queue.length) {
      const c = queue.pop()!;
      const gx = c % N;
      const gz = (c / N) | 0;
      for (let k = 0; k < 4; k++) {
        const nx = gx + (k === 0 ? 1 : k === 1 ? -1 : 0);
        const nz = gz + (k === 2 ? 1 : k === 3 ? -1 : 0);
        if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
        const j = nx + nz * N;
        if (this.shore[j] >= 0 || filled[j] - h[j] <= 0.001 || Math.abs(filled[j] - filled[c]) > 0.05) continue;
        this.shore[j] = this.shore[c];
        queue.push(j);
      }
    }
  }

  // superficie dell'acqua ferma (laghi) o del terreno, in una cella
  surfCell(i: number) {
    const l = this.lakeOf[i];
    return l >= 0 ? Math.max(this.h[i], this.lakes[l].cur) : this.h[i];
  }

  private genCost() {
    const { cost } = this;
    cost.fill(Infinity);
    const heap = new MinHeap();
    for (let i = 0; i < N * N; i++) {
      if (this.h[i] < 0) {
        cost[i] = 0;
        heap.push(i, 0);
      }
    }
    const done = new Uint8Array(N * N);
    const D = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1],
      [1, 1, Math.SQRT2],
      [1, -1, Math.SQRT2],
      [-1, 1, Math.SQRT2],
      [-1, -1, Math.SQRT2],
    ];
    while (heap.size) {
      const b = heap.pop();
      if (done[b]) continue;
      done[b] = 1;
      const gx = b % N;
      const gz = (b / N) | 0;
      const sb = this.surfCell(b);
      for (const [dx, dz, l] of D) {
        const nx = gx + dx;
        const nz = gz + dz;
        if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
        const a = nx + nz * N;
        if (done[a]) continue;
        const dist = l * CELL;
        const up = Math.max(0, sb - this.surfCell(a)) / dist; // salita andando da a verso b
        const c = cost[b] + dist * (1 + 9 * up);
        if (c < cost[a]) {
          cost[a] = c;
          heap.push(a, c);
        }
      }
    }
  }

  private genPuddles() {
    const r = rng(this.seed * 31 + 7);
    let tries = 0;
    while (this.puddles.length < 1500 && tries++ < 40000) {
      const x = (r() * 2 - 1) * HALF * 0.95;
      const z = (r() * 2 - 1) * HALF * 0.95;
      const hh = this.height(x, z);
      if (hh < 3 || hh > this.maxH * 0.85) continue;
      if (this.lakeAt(x, z) >= 0) continue;
      const [gx, gz] = this.gradient(x, z);
      if (Math.hypot(gx, gz) > 0.55) continue;
      this.puddles.push({ x, z, v: 0.014 + r() * 0.02, alive: true });
    }
  }

  private genSpawns(count: number) {
    const r = rng(this.seed * 17 + 3);
    const land: number[] = [];
    for (let i = 0; i < N * N; i++) if (this.h[i] > 8 && this.lakeOf[i] < 0 && isFinite(this.cost[i])) land.push(this.cost[i]);
    land.sort((a, b) => a - b);
    this.landCost = land[Math.floor(land.length * 0.97)];
    const c0 = land[Math.floor(land.length * 0.96)];
    for (let band = 0.06; band < 0.6 && this.spawns.length < count; band += 0.04) {
      this.spawns = [];
      const cand: number[] = [];
      for (let i = 0; i < N * N; i++) {
        if (this.lakeOf[i] >= 0 || this.h[i] < 10) continue;
        if (Math.abs(this.cost[i] - c0) < c0 * band) cand.push(i);
      }
      for (let k = cand.length - 1; k > 0; k--) {
        const j = Math.floor(r() * (k + 1));
        [cand[k], cand[j]] = [cand[j], cand[k]];
      }
      for (const i of cand) {
        const x = -HALF + (i % N) * CELL;
        const z = -HALF + ((i / N) | 0) * CELL;
        if (this.spawns.every((s) => Math.hypot(s.x - x, s.z - z) > 22)) this.spawns.push({ x, z });
        if (this.spawns.length >= count) break;
      }
    }
  }

  // ---------- interrogazioni ----------
  private bil(arr: Float32Array | null, x: number, z: number, surf: boolean) {
    const fx = clamp((x + HALF) / CELL, 0, N - 1.001);
    const fz = clamp((z + HALF) / CELL, 0, N - 1.001);
    const gx = Math.floor(fx);
    const gz = Math.floor(fz);
    const tx = fx - gx;
    const tz = fz - gz;
    const i = gx + gz * N;
    const g = (k: number) => (arr ? arr[k] : surf ? this.surfCell(k) : this.h[k]);
    const a = g(i);
    const b = g(i + 1);
    const c = g(i + N);
    const d = g(i + N + 1);
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }
  height(x: number, z: number) {
    return this.bil(null, x, z, false);
  }
  surface(x: number, z: number) {
    return this.bil(null, x, z, true);
  }
  costAt(x: number, z: number) {
    const c = this.bil(this.cost, x, z, false);
    return isFinite(c) ? c : 1e5;
  }
  gradient(x: number, z: number): [number, number] {
    const e = CELL * 0.7;
    return [(this.surface(x + e, z) - this.surface(x - e, z)) / (2 * e), (this.surface(x, z + e) - this.surface(x, z - e)) / (2 * e)];
  }
  cellIndex(x: number, z: number) {
    const gx = clamp(Math.round((x + HALF) / CELL), 0, N - 1);
    const gz = clamp(Math.round((z + HALF) / CELL), 0, N - 1);
    return gx + gz * N;
  }
  lakeAt(x: number, z: number) {
    const id = this.lakeOf[this.cellIndex(x, z)];
    if (id < 0) return -1;
    const l = this.lakes[id];
    return this.height(x, z) < l.cur - 0.15 ? id : -1;
  }
}

class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, val: number) {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (v[p] <= val) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const k = this.k;
    const v = this.v;
    const top = k[0];
    const lk = k.pop()!;
    const lv = v.pop()!;
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && v[c + 1] < v[c]) c++;
        if (v[c] >= lv) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

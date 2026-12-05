// Alberi della campagna vicentina, fatti in codice per la rinascita (nature.ts).
// Ogni variante è UNA geometria indicizzata (posizione, normale, colore per vertice) per un InstancedMesh:
// tronchi piegati lungo una curva e rastremati, chiome a grumi di icosfere deformate dal rumore,
// palchi d'abete a gonna con le punte che cadono, cipresso a fiamma. Niente texture: la profondità
// la fanno i colori per vertice (scuro dentro e sotto, chiaro in cima e fuori).
// Budget: ≤ ~1200 triangoli per variante. Origine: piede del tronco a y=0, il tronco scende un po' sotto terra.
import { THREE, PI } from './kit';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

type V3 = [number, number, number];
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// ---------- caso e rumore deterministici ----------
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const lat = (x: number, y: number, z: number, s: number) => {
  let h = (Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ Math.imul(s, 0x165667b1)) | 0;
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
};
/** Rumore a valori 3D in [0,1], liscio. */
function noise(x: number, y: number, z: number, s = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const L = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (i: number, j: number, k: number) => lat(xi + i, yi + j, zi + k, s);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v), L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w);
}

// ---------- colori ----------
const col = (hex: number) => new THREE.Color(hex);
const _c = new THREE.Color();
function paint(g: THREE.BufferGeometry, f: (p: THREE.Vector3, n: THREE.Vector3, out: THREE.Color, i: number) => void) {
  const pos = g.attributes.position, nor = g.attributes.normal;
  const arr = new Float32Array(pos.count * 3);
  const p = V(0, 0, 0), n = V(0, 0, 0);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nor, i);
    f(p, n, _c, i);
    arr[i * 3] = _c.r;
    arr[i * 3 + 1] = _c.g;
    arr[i * 3 + 2] = _c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
const clean = (g: THREE.BufferGeometry) => {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') g.deleteAttribute(k);
  return g;
};

// ---------- pezzi ----------
type Bark = { base: number; dark: number; marks?: number; seed: number };
/**
 * Ramo/tronco: tubo lungo una curva che passa per pts, raggio da r0 a r1 (svasato alla base se flare > 0).
 * Corteccia con venature verticali e ombra al piede; per la betulla segni scuri orizzontali (marks).
 */
function limb(pts: V3[], r0: number, r1: number, radial: number, segs: number, bark: Bark, flare = 0) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => V(...p)));
  const g = new THREE.TubeGeometry(curve, segs, 1, radial, false);
  const pos = g.attributes.position;
  const c = V(0, 0, 0), p = V(0, 0, 0);
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    curve.getPointAt(t, c);
    let r = r0 + (r1 - r0) * Math.pow(t, 0.8);
    if (flare > 0 && t < 0.18) r *= 1 + flare * Math.pow(1 - t / 0.18, 2);
    for (let j = 0; j <= radial; j++) {
      const k = i * (radial + 1) + j;
      p.fromBufferAttribute(pos, k).sub(c);
      // corteccia un po' bitorzoluta
      const a = (j / radial) * PI * 2;
      const bump = 1 + (noise(Math.cos(a) * 1.5, t * 6, Math.sin(a) * 1.5, bark.seed) - 0.5) * 0.35;
      p.multiplyScalar(r * bump).add(c);
      pos.setXYZ(k, p.x, p.y, p.z);
    }
  }
  g.computeVertexNormals();
  const base = col(bark.base), dark = col(bark.dark), marks = bark.marks !== undefined ? col(bark.marks) : null;
  const radialN = radial + 1;
  paint(g, (q, _n, out, i) => {
    const j = i % radialN, a = (j / radial) * PI * 2;
    const streak = noise(Math.cos(a) * 2.2, q.y * 0.6, Math.sin(a) * 2.2, bark.seed + 7);
    out.copy(base).lerp(dark, Math.min(1, streak * 0.55 + Math.max(0, 0.6 - q.y) * 0.6));
    if (marks && noise(Math.cos(a) * 1.2, q.y * 3.2, Math.sin(a) * 1.2, bark.seed + 3) > 0.62) out.copy(marks);
  });
  return clean(g);
}

type Leaf = { dark: number; mid: number; light: number };
/**
 * Grumo di chioma: icosfera deformata dal rumore e schiacciata/allungata (sy).
 * Le normali sono mescolate con la direzione dal centro della chioma: la chioma si legge come un volume unico
 * e i grumi restano visibili. Colore: scuro sotto e dentro, chiaro in cima e fuori.
 */
function clump(c: V3, r: number, leaf: Leaf, seed: number, crown: { c: V3; r: number; h: number }, sy = 1, amp = 0.32, detail = 1) {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const pos = g.attributes.position;
  const p = V(0, 0, 0);
  const disp = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const d = 1 + (noise(p.x * 1.6 + seed, p.y * 1.6, p.z * 1.6, seed) - 0.5) * 2 * amp;
    disp[i] = (d - 1) / amp; // -1 incavo .. 1 bozzo
    p.multiplyScalar(r * d);
    p.y *= sy;
    if (p.y < 0) p.y *= 0.75; // fondo un po' piatto: i grumi pendono meno sotto
    p.add(V(...c));
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  g.computeVertexNormals();
  const nor = g.attributes.normal, cc = V(...crown.c), o = V(0, 0, 0), n = V(0, 0, 0);
  for (let i = 0; i < pos.count; i++) {
    o.fromBufferAttribute(pos, i).sub(cc).normalize();
    n.fromBufferAttribute(nor, i).lerp(o, 0.55).normalize();
    nor.setXYZ(i, n.x, n.y, n.z);
  }
  const D = col(leaf.dark), M = col(leaf.mid), L = col(leaf.light);
  return paint(g, (q, nn, out, i) => {
    const h = THREE.MathUtils.clamp((q.y - (crown.c[1] - crown.h * 0.5)) / crown.h, 0, 1);
    const out_ = THREE.MathUtils.clamp(Math.hypot(q.x - crown.c[0], q.z - crown.c[2]) / crown.r, 0, 1);
    let t = h * 0.55 + out_ * 0.25 + Math.max(0, nn.y) * 0.2 + disp[i] * 0.18 + (noise(q.x * 2.5, q.y * 2.5, q.z * 2.5, seed + 11) - 0.5) * 0.3;
    t = THREE.MathUtils.clamp(t, 0, 1);
    if (t < 0.5) out.copy(D).lerp(M, t * 2);
    else out.copy(M).lerp(L, (t - 0.5) * 2);
  });
}

/**
 * Palco di conifera: gonna a stella con n punte che cadono verso il basso, chiusa sotto.
 * r raggio delle punte, h altezza del palco, droop quanto scendono le punte rispetto all'attacco.
 */
function tier(y: number, r: number, h: number, n: number, leaf: Leaf, seed: number, tilt: V3, droop = 0.35) {
  const R = rng(seed);
  const rot = R() * PI * 2;
  const verts: number[] = [];
  const idx: number[] = [];
  const m = n * 2;
  verts.push(0, h, 0); // 0: cima del palco
  // anello interno (sulla gonna) e anello esterno (punte e incavi)
  for (let k = 0; k < m; k++) {
    const a = rot + (k / m) * PI * 2 + (R() - 0.5) * 0.15;
    const tip = k % 2 === 0;
    const ri = r * (tip ? 0.5 : 0.42), yi = h * 0.5;
    verts.push(Math.cos(a) * ri, yi, Math.sin(a) * ri);
  }
  for (let k = 0; k < m; k++) {
    const a = rot + (k / m) * PI * 2 + (R() - 0.5) * 0.12;
    const tip = k % 2 === 0;
    const ro = r * (tip ? 0.92 + R() * 0.16 : 0.62), yo = tip ? -h * droop - R() * h * 0.15 : h * 0.05;
    verts.push(Math.cos(a) * ro, yo, Math.sin(a) * ro);
  }
  verts.push(0, h * 0.12, 0); // sotto, attorno al tronco
  const bot = 1 + m * 2;
  for (let k = 0; k < m; k++) {
    const k1 = (k + 1) % m;
    idx.push(0, 1 + k1, 1 + k);
    idx.push(1 + k, 1 + k1, 1 + m + k1, 1 + k, 1 + m + k1, 1 + m + k);
    idx.push(bot, 1 + m + k, 1 + m + k1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(idx);
  // vertici separati sotto/sopra sarebbero più nitidi, ma le normali morbide fanno la gonna "folta"
  g.rotateX(tilt[0]);
  g.rotateZ(tilt[2]);
  g.translate(0, y, 0);
  g.computeVertexNormals();
  const nor = g.attributes.normal, pos = g.attributes.position, n0 = V(0, 0, 0), o = V(0, 0, 0);
  for (let i = 0; i < pos.count; i++) {
    o.fromBufferAttribute(pos, i);
    o.y = (o.y - y) * 0.6 + 0.35 * r;
    n0.fromBufferAttribute(nor, i).lerp(o.normalize(), 0.4).normalize();
    nor.setXYZ(i, n0.x, n0.y, n0.z);
  }
  const D = col(leaf.dark), M = col(leaf.mid), L = col(leaf.light);
  return paint(g, (q, nn, out, i) => {
    const under = i === bot ? 1 : 0;
    const outward = Math.hypot(q.x, q.z) / r;
    let t = outward * 0.55 + Math.max(0, nn.y) * 0.45 - under * 0.6 + (noise(q.x * 2, q.y * 2, q.z * 2, seed) - 0.5) * 0.3;
    if (q.y - y < -h * 0.2) t -= 0.25; // punte basse in ombra del palco sopra... ma la punta resta chiara
    t = THREE.MathUtils.clamp(t, 0, 1);
    if (t < 0.5) out.copy(D).lerp(M, t * 2);
    else out.copy(M).lerp(L, (t - 0.5) * 2);
  });
}

/** Solido di rotazione deformato: il cipresso a fiamma. prof(t) dà il raggio a quota t∈[0,1]. */
function flame(y0: number, H: number, prof: (t: number) => number, rings: number, segs: number, leaf: Leaf, seed: number, bend: number) {
  const verts: number[] = [];
  const disp: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const r = prof(t);
    const cx = bend * t * t, y = y0 + t * H;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * PI * 2 + (i % 2) * (PI / segs); // anelli sfalsati: niente righe verticali
      // rumore attorcigliato: i ciuffi del cipresso salgono a spirale
      const tw = a + t * 2.6;
      const n = noise(Math.cos(tw) * 2.0, t * 13, Math.sin(tw) * 2.0, seed) - 0.5;
      const d = 1 + n * 0.75;
      disp.push(n * 2);
      verts.push(cx + Math.cos(a) * r * d, y + (noise(j, i, 0, seed + 1) - 0.5) * 0.18 * (i > 0 && i < rings ? 1 : 0), Math.sin(a) * r * d);
    }
  }
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j, b = i * segs + ((j + 1) % segs), c = a + segs, d = b + segs;
      if (i % 2) idx.push(a, c, d, a, d, b);
      else idx.push(a, c, b, b, c, d);
    }
  const bc = verts.length / 3;
  verts.push(0, y0 - 0.05, 0);
  disp.push(-1);
  for (let j = 0; j < segs; j++) idx.push(bc, j, (j + 1) % segs);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const D = col(leaf.dark), M = col(leaf.mid), L = col(leaf.light);
  return paint(g, (q, nn, out, i) => {
    const t = (q.y - y0) / H;
    // ciuffi in fuori chiari, solchi scuri: è quello che fa leggere il fogliame fitto
    let k = 0.2 + t * 0.35 + Math.max(0, nn.y) * 0.2 + disp[i] * 0.4 + (noise(q.x * 3, q.y * 1.6, q.z * 3, seed + 5) - 0.5) * 0.25;
    k = THREE.MathUtils.clamp(k, 0, 1);
    if (k < 0.5) out.copy(D).lerp(M, k * 2);
    else out.copy(M).lerp(L, (k - 0.5) * 2);
  });
}

function merge(parts: THREE.BufferGeometry[]) {
  const g = mergeGeometries(parts, false)!;
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

// ---------- specie ----------
const BARK_OAK: Omit<Bark, 'seed'> = { base: 0x7a5636, dark: 0x4a3322 };
const LEAF_OAK: Leaf = { dark: 0x2a6424, mid: 0x4f9a33, light: 0x8fcf4c };
const LEAF_OAK2: Leaf = { dark: 0x2d6a2a, mid: 0x58a338, light: 0xa2d457 };

/**
 * Latifoglia (quercia / platano / gelso): tronco piegato e svasato, 3-4 rami principali che si aprono
 * e una chioma irregolare a grumi attorno alle punte dei rami.
 */
function broadleaf(seed: number, o: { h: number; spread: number; branches: number; clumps: number; leaf: Leaf; lean: number; crownH: number }) {
  const R = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  const la = R() * PI * 2;
  const top: V3 = [Math.cos(la) * o.lean, o.h, Math.sin(la) * o.lean];
  const bark = { ...BARK_OAK, seed };
  parts.push(limb([[0, -0.4, 0], [0, 0.6, 0], [top[0] * 0.5 + (R() - 0.5) * 0.2, o.h * 0.6, top[2] * 0.5], top], 0.34, 0.16, 8, 6, bark, 0.7));
  const crown = { c: [top[0], o.h + o.crownH * 0.38, top[2]] as V3, r: o.spread, h: o.crownH };
  const tips: V3[] = [];
  for (let b = 0; b < o.branches; b++) {
    const a = la + (b / o.branches) * PI * 2 + (R() - 0.5) * 0.8;
    const y0 = o.h * (0.62 + R() * 0.38);
    const f = (y0 / o.h) * 0.9;
    const s: V3 = [top[0] * f, y0, top[2] * f];
    const d = o.spread * (0.55 + R() * 0.3);
    const e: V3 = [top[0] + Math.cos(a) * d, o.h + o.crownH * (0.25 + R() * 0.35), top[2] + Math.sin(a) * d];
    const m: V3 = [(s[0] + e[0]) / 2 + Math.cos(a) * 0.15, (s[1] + e[1]) / 2 + 0.1, (s[2] + e[2]) / 2 + Math.sin(a) * 0.15];
    parts.push(limb([s, m, e], 0.15, 0.05, 5, 4, bark));
    tips.push(e);
  }
  // grumi: uno per punta di ramo, il resto distribuito (spirale di Fibonacci) sulla parte alta di un ellissoide
  // un po' storto: la sagoma è tonda ma bitorzoluta, e dentro non serve riempire
  const cl: [V3, number][] = tips.map((e) => [e, o.spread * (0.42 + R() * 0.1)]);
  const extra = o.clumps - cl.length;
  for (let i = 0; i < extra; i++) {
    const yy = 0.9 - (i / Math.max(1, extra - 1)) * 1.45; // da quasi in cima a sotto l'equatore
    const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
    const a = i * 2.39996 + R() * 0.5;
    const sh = 0.7 + R() * 0.16;
    cl.push([[crown.c[0] + Math.cos(a) * rr * o.spread * sh, crown.c[1] + yy * o.crownH * 0.5 * sh, crown.c[2] + Math.sin(a) * rr * o.spread * sh], o.spread * (0.44 + R() * 0.12) * (yy < -0.2 ? 0.85 : 1)]);
  }
  cl.forEach(([c, r], i) => parts.push(clump(c, r, o.leaf, seed * 31 + i, crown, 0.9 + R() * 0.2)));
  return merge(parts);
}

/** Betulla: fusto bianco sottile con i segni scuri, un po' storto; chioma leggera a grumi piccoli e ovali. */
function birch(seed: number, stems: number) {
  const R = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  const leaf: Leaf = { dark: 0x3f8028, mid: 0x78b83a, light: 0xbfe266 };
  const crowns: { c: V3; r: number; h: number }[] = [];
  for (let s = 0; s < stems; s++) {
    const a = R() * PI * 2 + s * 2.5, lean = stems > 1 ? 0.4 + R() * 0.2 : 0.15 + R() * 0.15, h = 5.6 - s * 0.9 + R() * 0.5;
    const top: V3 = [Math.cos(a) * lean * 1.4, h, Math.sin(a) * lean * 1.4];
    const bark = { base: 0xf1ede4, dark: 0xcfc7b8, marks: 0x2e2a27, seed: seed + s };
    const base: V3 = stems > 1 ? [Math.cos(a) * 0.12, -0.3, Math.sin(a) * 0.12] : [0, -0.3, 0];
    parts.push(limb([base, [top[0] * 0.15 + (R() - 0.5) * 0.15, h * 0.35, top[2] * 0.15], [top[0] * 0.6, h * 0.7, top[2] * 0.6], top], stems > 1 ? 0.13 : 0.16, 0.04, 7, 9, bark, 0.4));
    crowns.push({ c: [top[0] * 0.7, h * 0.66, top[2] * 0.7], r: 1.3, h: h * 0.7 });
  }
  const twigBark = { base: 0xd9d1c4, dark: 0x5a4c40, seed };
  crowns.forEach((cr, ci) => {
    const n = stems > 1 ? 5 : 8;
    for (let i = 0; i < n; i++) {
      const a = i * 2.39996 + ci * 1.3 + R() * 0.4; // angolo aureo: grumi tutt'attorno, non da un lato
      const t = i / (n - 1);
      const y = cr.c[1] - cr.h * 0.36 + t * cr.h * 0.86;
      const rr = i === n - 1 ? 0.1 : 0.45 + Math.sin(PI * (0.25 + t * 0.75)) * 0.55;
      // il centro segue il fusto storto (non la verticale del centro chioma)
      const k = y / (cr.c[1] / 0.66);
      const c: V3 = [cr.c[0] / 0.7 * k + Math.cos(a) * rr * (1 - t * 0.35), y, cr.c[2] / 0.7 * k + Math.sin(a) * rr * (1 - t * 0.35)];
      if (i % 2 === 0 && i < n - 1) parts.push(limb([[(cr.c[0] / 0.7) * (k - 0.6 / (cr.c[1] / 0.66)), y - 0.6, (cr.c[2] / 0.7) * (k - 0.6 / (cr.c[1] / 0.66))], [c[0], c[1] - 0.1, c[2]]], 0.035, 0.015, 4, 2, twigBark));
      parts.push(clump(c, 0.62 + R() * 0.2 - t * 0.14, leaf, seed * 17 + ci * 9 + i, cr, 1.3, 0.4));
    }
  });
  return merge(parts);
}

/** Abete / peccio: tronco dritto e palchi a gonna con le punte che cadono, più fitti e stretti verso la cima. */
function conifer(seed: number, o: { h: number; r: number; tiers: number; leaf: Leaf; spikes: number; droop: number }) {
  const R = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  parts.push(limb([[0, -0.3, 0], [0, o.h * 0.5, 0], [0, o.h * 0.95, 0]], 0.22, 0.05, 6, 3, { base: 0x6a4630, dark: 0x3e2a1c, seed }, 0.5));
  const y0 = o.h * 0.14;
  for (let i = 0; i < o.tiers; i++) {
    const t = i / (o.tiers - 1);
    const y = y0 + (o.h - y0 - o.h * 0.12) * Math.pow(t, 0.92);
    const r = o.r * (1 - t * 0.86) * (0.92 + R() * 0.16);
    const th = (o.h / o.tiers) * (1.7 - t * 0.5);
    parts.push(tier(y, r, th, o.spikes - (t > 0.6 ? 2 : 0), o.leaf, seed * 13 + i, [(R() - 0.5) * 0.12, 0, (R() - 0.5) * 0.12], o.droop));
  }
  // cimetta
  parts.push(tier(o.h * 0.9, o.r * 0.1, o.h * 0.14, 5, o.leaf, seed + 99, [0, 0, 0], 0.15));
  return merge(parts);
}

/** Cipresso italiano: fiamma alta e stretta, appena piegata, su un tronchetto. */
function cypress(seed: number, H: number, Rr: number, bend: number) {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(limb([[0, -0.3, 0], [0, 0.4, 0], [0, 0.9, 0]], 0.17, 0.12, 6, 2, { base: 0x6e4b32, dark: 0x45301f, seed }, 0.4));
  const prof = (t: number) => {
    if (t >= 1) return 0.02;
    const body = t < 0.18 ? 0.62 + (t / 0.18) * 0.38 : Math.pow(Math.cos(((t - 0.18) / 0.82) * PI * 0.5), 0.75);
    return Rr * Math.max(0.03, body);
  };
  parts.push(flame(0.45, H, prof, 20, 12, { dark: 0x1d4824, mid: 0x3a7834, light: 0x7cb854 }, seed, bend));
  return merge(parts);
}

/** Pioppo cipressino (filari della pianura): colonna di grumi allungati, verde chiaro, tronco grigio. */
function poplar(seed: number) {
  const R = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  const H = 8.6;
  parts.push(limb([[0, -0.3, 0], [0.05, 3, 0], [0, H * 0.85, 0.05]], 0.26, 0.07, 7, 4, { base: 0x8a8274, dark: 0x4d473f, seed }, 0.5));
  const leaf: Leaf = { dark: 0x2f7029, mid: 0x5fa83a, light: 0xa8d75a };
  const crown = { c: [0, H * 0.58, 0] as V3, r: 1.2, h: H * 0.8 };
  const n = 9;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const a = i * 2.4 + R();
    const w = Math.sin(PI * (0.1 + t * 0.82)) * 0.62 + 0.22;
    const off = 0.3 * w;
    parts.push(clump([Math.cos(a) * off, H * 0.25 + t * H * 0.7, Math.sin(a) * off], 0.95 * w + 0.12, leaf, seed * 7 + i, crown, 1.6, 0.3));
  }
  return merge(parts);
}

/**
 * Gonna del salice: un anello di "fili" che ricadono dalla cupola, con colonne alternate dentro/fuori
 * (solchi scuri, fili chiari) e l'orlo in basso frastagliato, fili lunghi e corti.
 */
function skirt(c: V3, r: number, top: number, len: number, segs: number, rows: number, leaf: Leaf, seed: number) {
  const R = rng(seed);
  const verts: number[] = [];
  const shade: number[] = [];
  const idx: number[] = [];
  const cut: number[] = [];
  for (let j = 0; j < segs; j++) cut.push(0.55 + R() * 0.45); // quanto scende ogni filo
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * PI * 2;
      const fold = j % 2 ? 0.84 : 1.08; // pieghe: un filo fuori, un solco dentro
      const rr = r * (0.72 + Math.sin(Math.min(1, t * 1.6) * PI * 0.5) * 0.28) * (t === 0 ? 0.85 : fold);
      const y = top - t * len * cut[j] - (t > 0 ? (noise(j, i, 3, seed) - 0.5) * 0.25 : 0);
      verts.push(c[0] + Math.cos(a) * rr, y, c[2] + Math.sin(a) * rr);
      shade.push(t === 0 ? 0.5 : (j % 2 ? -0.6 : 0.25) - t * 0.35);
    }
  }
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j, b = i * segs + ((j + 1) % segs), cc = a + segs, d = b + segs;
      idx.push(a, b, cc, b, d, cc);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const D = col(leaf.dark), M = col(leaf.mid), L = col(leaf.light);
  return paint(g, (q, _n, out, i) => {
    const k = THREE.MathUtils.clamp(0.5 + shade[i] * 0.6 + (noise(q.x * 2, q.y * 2, q.z * 2, seed) - 0.5) * 0.3, 0, 1);
    if (k < 0.5) out.copy(D).lerp(M, k * 2);
    else out.copy(M).lerp(L, (k - 0.5) * 2);
  });
}

/** Salice piangente (lungo le rogge): tronco tozzo, cupola a grumi e i fili che ricadono quasi fino a terra. */
function willow(seed: number) {
  const R = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  const bark = { base: 0x6d5a45, dark: 0x3f3226, seed };
  parts.push(limb([[0, -0.4, 0], [0.1, 1.2, 0], [0.25, 2.4, 0.1]], 0.36, 0.2, 8, 4, bark, 0.6));
  const leaf: Leaf = { dark: 0x3c7026, mid: 0x76ad40, light: 0xb8d870 };
  const C: V3 = [0.25, 3.9, 0.1];
  const crown = { c: C, r: 2.2, h: 2.4 };
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * PI * 2 + R() * 0.5;
    const e: V3 = [C[0] + Math.cos(a) * 1.4, 3.9 + R() * 0.3, C[2] + Math.sin(a) * 1.4];
    parts.push(limb([[0.25, 2.3, 0.1], [C[0] + Math.cos(a) * 0.7, 3.3, C[2] + Math.sin(a) * 0.7], e], 0.12, 0.05, 5, 3, bark));
  }
  // cupola: grumi bassi e larghi
  parts.push(clump([C[0], C[1] + 0.35, C[2]], 1.5, leaf, seed * 5 + 50, crown, 0.6, 0.25));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * PI * 2 + 0.7;
    parts.push(clump([C[0] + Math.cos(a) * 1.25, C[1] - 0.05, C[2] + Math.sin(a) * 1.25], 1.0, leaf, seed * 5 + i, crown, 0.65, 0.28));
  }
  parts.push(skirt([C[0], 0, C[2]], 2.35, C[1] + 0.05, 3.1, 30, 4, leaf, seed + 3));
  return merge(parts);
}

export type TreeVariant = { name: string; geo: THREE.BufferGeometry; weight: number; species: string };

/** Tutte le varianti. weight: quanto spesso esce; species: per fare boschetti della stessa specie. */
export function treeVariants(): TreeVariant[] {
  return [
    { name: 'quercia', species: 'oak', weight: 3, geo: broadleaf(11, { h: 2.2, spread: 1.8, branches: 4, clumps: 11, leaf: LEAF_OAK, lean: 0.25, crownH: 3.2 }) },
    { name: 'quercia larga', species: 'oak', weight: 2.5, geo: broadleaf(29, { h: 1.9, spread: 2.2, branches: 4, clumps: 11, leaf: LEAF_OAK2, lean: 0.45, crownH: 2.9 }) },
    { name: 'platano', species: 'oak', weight: 2, geo: broadleaf(47, { h: 2.8, spread: 1.55, branches: 3, clumps: 10, leaf: { dark: 0x346b26, mid: 0x5ea43a, light: 0x9ccf55 }, lean: 0.15, crownH: 3.6 }) },
    { name: 'abete', species: 'fir', weight: 2, geo: conifer(5, { h: 7.2, r: 2.1, tiers: 8, leaf: { dark: 0x235a30, mid: 0x388a42, light: 0x6cb85c }, spikes: 8, droop: 0.4 }) },
    { name: 'peccio', species: 'fir', weight: 1.5, geo: conifer(23, { h: 8.4, r: 1.7, tiers: 10, leaf: { dark: 0x1f5038, mid: 0x347c50, light: 0x68ad72 }, spikes: 7, droop: 0.55 }) },
    { name: 'betulla', species: 'birch', weight: 1.5, geo: birch(3, 1) },
    { name: 'betulla doppia', species: 'birch', weight: 1.2, geo: birch(41, 2) },
    { name: 'cipresso', species: 'cypress', weight: 1, geo: cypress(9, 8.2, 0.85, 0.15) },
    { name: 'cipresso tozzo', species: 'cypress', weight: 0.8, geo: cypress(17, 6.0, 1.05, -0.25) },
    { name: 'pioppo', species: 'poplar', weight: 1.5, geo: poplar(13) },
    { name: 'salice', species: 'willow', weight: 0.8, geo: willow(19) },
  ];
}

/** Triangoli di una geometria (per i conti del budget). */
export const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.attributes.position.count) / 3;

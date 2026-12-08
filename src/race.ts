// La gara: 10 torrenti che scendono verso il mare. Fisica, bot, scontri, classifica.
// Logica pura (niente three): la usano il gioco e `bun run sim`.
import { clamp, rng } from "./noise";
import { HALF, KM_PER_UNIT, SIZE, World } from "./world";

export const MAXP = 2000; // punti del corso di un torrente (uno ogni STEP)
const STEP = 1.5;
const HC = 6; // cella della griglia degli scontri
const G = Math.ceil(SIZE / HC);
export const ACTIVE_TRAIL = 12; // tratto vicino alla testa in cui ci si scontra
export const RATIO = 1.4; // quanto più grosso per tagliare l'altro
export const BOOST_RATIO = 1.15; // soglia ridotta quando si attacca con l'ondata
export const EAT = 0.34; // sotto questa proporzione vieni assorbito

export const NICKS = [
  "riverboi", "mizu_chan", "Wasserfall", "torrent99", "LaCascade", "xX_Delta_Xx", "drip.exe", "ruisseau_", "rio_loco",
  "il_Piave", "Bacchiglione", "BrentaTurbo", "Adige4ever", "gocciolina", "pozza_ninja", "Rubicone", "frizzante",
  "fontanella", "idrante", "nilo_blu", "Tevere_OG", "rigagnolo", "scroscio", "acquazzone", "grondaia", "la_piena",
  "sorgente_", "Astico", "Leogra", "Retrone", "TimonchioPro", "goccia.js", "H2Oh_no", "splashy", "brook_lyn",
  "creek_geek", "agua_viva", "wadi_wadi", "Fiumicello", "ScoloMatto", "canaletta", "rapida", "mulinello",
  "gorgo", "risorgiva", "cascatella", "BoraBora", "sciacquone", "Isonzo", "Livenza", "Tagliamento", "Sile_zioso",
  "Mincio", "OglioOlio", "Lambro_", "Ticino99", "dora.baltea", "Po_wer", "ArnoArno", "Ombrone", "Volturno",
  "Simeto", "Tirso", "lavandino", "annaffiatoio", "nebbiolina", "rugiada", "condensa", "ghiacciolo", "neve_sciolta",
  "Vajont_no", "Chiampo", "Agno", "gutter_kid", "puddle.io", "Wasserrohr", "ruscello", "torrentello", "slowflow",
];

export type Cause = "secco" | "assorbito";
export type Ev =
  | { t: "absorb"; a: number; b: number } // a ha assorbito b
  | { t: "cut"; a: number; b: number; v: number } // a ha tagliato b, rubando v
  | { t: "shove"; a: number; b: number } // ondata offensiva: spinta laterale
  | { t: "cascade"; a: number } // salto in cascata su discesa ripida
  | { t: "dry"; a: number }
  | { t: "arrive"; a: number; place: number }
  | { t: "lake"; a: number; lake: number; v: number }
  | { t: "puddle"; a: number; v: number; k: number }
  | { t: "bump"; a: number };

export class Stream {
  x = 0;
  z = 0;
  y = 0;
  a = 0; // direzione
  v = 6;
  m = 0.32; // acqua (1 = un milione di litri)
  w = 2;
  state: "run" | "sea" | "dead" = "run";
  cause: Cause | null = null;
  by = -1; // chi l'ha assorbito
  endT = 0;
  place = 0; // ordine di arrivo al mare
  rank = 0; // posizione live
  pts = new Float32Array(MAXP * 4); // x, z, larghezza, distanza percorsa
  n = 0;
  dist = 0;
  steer = 0;
  boost = false;
  draft = false; // in scia sul letto scavato di un altro torrente (+20% velocità)
  cascade = false; // in tuffo su una cascata ripida
  cascadeCd = 0;
  stun = 0;
  hit = 0; // lampeggio dopo un taglio
  lakeT = -1; // lago che sta bevendo
  drinking = 0;
  stats = { lakes: 0, absorbed: 0, cuts: 0, cascades: 0, liters: 0, up: 0, cutLoss: 0, boost: 0, base: 0 };
  // bot
  brain: { skill: number; greed: number; speed: number; think: number; lake: number; lakeT: number; noise: number; wob: number };
  cool = new Map<number, number>();
  lakesSeen = new Set<number>(); // laghi diversi bevuti (rientrare nello stesso non conta)
  constructor(public id: number, public name: string, public color: number, public player: boolean, seed: number) {
    const r = rng(seed);
    const skill = 0.35 + r() * 0.65;
    this.brain = player
      ? { skill: 1, greed: 0.7, speed: 1, think: 0, lake: -1, lakeT: 0, noise: 0, wob: 0 }
      : { skill, greed: 0.3 + r() * 0.7, speed: 0.9 + skill * 0.1, think: r() * 0.1, lake: -1, lakeT: 0, noise: r() * 100, wob: (1 - skill) * 0.5 };
  }
  get liters() {
    return Math.round(this.m * 1e6);
  }
  get alive() {
    return this.state === "run";
  }
}

const wrap = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

const HUES = [330, 52, 280, 18, 200, 95, 0, 160, 300, 40, 240, 120];
function hsl(h: number, s: number, l: number) {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255);
  };
  return (f(0) << 16) | (f(8) << 8) | f(4);
}
export const PLAYER_COLOR = 0x22e6d2;
export const FALL = 3; // secondi di caduta dal cielo prima del via (il mio torrente; gli altri un filo prima o dopo)

export class Race {
  streams: Stream[] = [];
  t = 0;
  events: Ev[] = [];
  arrived = 0;
  dead = 0;
  private hash: (number[] | undefined)[] = new Array(G * G);
  private pHash = new Map<number, number[]>();
  private rankT = 0;
  autopilot = false;
  meId = -1; // il torrente di chi guarda (-1 sul server)
  humanIds: number[] = []; // torrenti guidati da persone, nell'ordine di `humans`

  // humans: i nomi dei giocatori veri (offline uno solo); me: quale di loro sono io (-1: nessuno, il server)
  constructor(public world: World, humans: string[] | string = "TU", seed = 1, me = 0) {
    if (typeof humans === "string") humans = [humans];
    const r = rng(seed * 101 + 9);
    const nicks = [...NICKS];
    for (let i = nicks.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [nicks[i], nicks[j]] = [nicks[j], nicks[i]];
    }
    const sp = world.spawns;
    // il giocatore parte da una partenza nella media
    // le persone partono attorno alla mediana: nessuno ha la partenza più corta, nessuno la più lunga
    const order = sp.map((s, i) => [world.costAt(s.x, s.z), i] as const).sort((a, b) => a[0] - b[0]);
    const who = new Map<number, number>();
    for (let k = 0; k < humans.length && k < sp.length; k++) {
      let j = Math.floor(order.length * 0.5) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 2;
      j = Math.max(0, Math.min(order.length - 1, j));
      while (who.has(order[j][1])) j = (j + 1) % order.length;
      who.set(order[j][1], k);
    }
    this.humanIds = new Array(Math.min(humans.length, sp.length));
    for (let i = 0; i < sp.length; i++) {
      const k = who.get(i);
      const isP = k !== undefined;
      const hue = hsl(HUES[i % HUES.length] + (r() - 0.5) * 24, 0.85, 0.62 + r() * 0.08);
      const col = isP && k === me ? PLAYER_COLOR : hue;
      const s = new Stream(i, isP ? humans[k] : nicks[i % nicks.length], col, isP, seed * 1000 + i);
      if (isP) {
        this.humanIds[k] = i;
        if (k === me) this.meId = i;
      }
      s.x = sp[i].x;
      s.z = sp[i].z;
      const [gx, gz] = world.gradient(s.x, s.z);
      s.a = Math.atan2(-gz, -gx);
      s.y = world.surface(s.x, s.z);
      s.w = this.width(s.m);
      this.record(s, true);
      this.streams.push(s);
    }
    for (let k = 0; k < world.puddles.length; k++) {
      const p = world.puddles[k];
      const key = this.pKey(p.x, p.z);
      let a = this.pHash.get(key);
      if (!a) this.pHash.set(key, (a = []));
      a.push(k);
    }
    this.ranks();
  }

  get player() {
    return this.streams[this.meId] ?? this.streams[0];
  }
  width(m: number) {
    return 1.3 + 3.1 * Math.sqrt(m);
  }
  km(s: Stream) {
    return s.state === "sea" ? 0 : this.world.costAt(s.x, s.z) * KM_PER_UNIT;
  }
  private pKey(x: number, z: number) {
    return Math.floor((x + HALF) / 12) * 4096 + Math.floor((z + HALF) / 12);
  }

  // scelta del punto d'atterraggio (prima del via): a e b si scambiano il posto
  swap(a: Stream, b: Stream) {
    if (a === b || this.t > 0) return;
    [a.x, b.x] = [b.x, a.x];
    [a.z, b.z] = [b.z, a.z];
    for (const s of [a, b]) {
      const [gx, gz] = this.world.gradient(s.x, s.z);
      s.a = Math.atan2(-gz, -gx);
      s.y = this.world.surface(s.x, s.z);
      this.resetTrail(s);
    }
  }
  // il corpo ricomincia da dove sta adesso (dopo uno spostamento prima del via)
  resetTrail(s: Stream) {
    for (let k = 0; k < s.n; k++) {
      const cx = Math.floor((s.pts[k * 4] + HALF) / HC);
      const cz = Math.floor((s.pts[k * 4 + 1] + HALF) / HC);
      const arr = cx >= 0 && cz >= 0 && cx < G && cz < G ? this.hash[cx + cz * G] : undefined;
      if (arr) this.hash[cx + cz * G] = arr.filter((e) => Math.floor(e / 4096) !== s.id);
    }
    s.n = 0;
    s.dist = 0;
    this.record(s, true);
  }

  record(s: Stream, force = false) {
    if (s.n >= MAXP) return;
    if (!force && s.n > 0) {
      const o = (s.n - 1) * 4;
      if (Math.hypot(s.x - s.pts[o], s.z - s.pts[o + 1]) < STEP) return;
    }
    const o = s.n * 4;
    if (s.n > 0) s.dist += Math.hypot(s.x - s.pts[o - 4], s.z - s.pts[o - 3]);
    s.pts[o] = s.x;
    s.pts[o + 1] = s.z;
    s.pts[o + 2] = s.w;
    s.pts[o + 3] = s.dist;
    const cx = Math.floor((s.x + HALF) / HC);
    const cz = Math.floor((s.z + HALF) / HC);
    if (cx >= 0 && cz >= 0 && cx < G && cz < G) {
      const k = cx + cz * G;
      (this.hash[k] ??= []).push(s.id * 4096 + s.n);
    }
    s.n++;
  }

  // punti dei corpi degli altri vicino a (x, z)
  near(x: number, z: number, rad: number, fn: (o: Stream, idx: number, px: number, pz: number, w: number) => boolean | void) {
    const c0x = Math.floor((x - rad + HALF) / HC);
    const c1x = Math.floor((x + rad + HALF) / HC);
    const c0z = Math.floor((z - rad + HALF) / HC);
    const c1z = Math.floor((z + rad + HALF) / HC);
    for (let cz = Math.max(0, c0z); cz <= Math.min(G - 1, c1z); cz++) {
      for (let cx = Math.max(0, c0x); cx <= Math.min(G - 1, c1x); cx++) {
        const a = this.hash[cx + cz * G];
        if (!a) continue;
        for (const e of a) {
          const o = this.streams[e >> 12];
          if (!o.alive) continue;
          const idx = e & 4095;
          const p = idx * 4;
          if (o.dist - o.pts[p + 3] > ACTIVE_TRAIL) continue;
          if (fn(o, idx, o.pts[p], o.pts[p + 1], o.pts[p + 2])) return;
        }
      }
    }
  }

  // verifica se il torrente sta scivolando nella scia scavata di un rivale nella stessa direzione (+20% velocità)
  private inDraft(s: Stream): boolean {
    const rad = s.w * 0.5 + 3.5;
    const c0x = Math.floor((s.x - rad + HALF) / HC);
    const c1x = Math.floor((s.x + rad + HALF) / HC);
    const c0z = Math.floor((s.z - rad + HALF) / HC);
    const c1z = Math.floor((s.z + rad + HALF) / HC);
    const fx = Math.cos(s.a);
    const fz = Math.sin(s.a);
    for (let cz = Math.max(0, c0z); cz <= Math.min(G - 1, c1z); cz++) {
      for (let cx = Math.max(0, c0x); cx <= Math.min(G - 1, c1x); cx++) {
        const a = this.hash[cx + cz * G];
        if (!a) continue;
        for (const e of a) {
          const o = this.streams[e >> 12];
          if (o === s) continue;
          const idx = e & 4095;
          if (idx < 1) continue;
          const p = idx * 4;
          if (o.dist - o.pts[p + 3] <= ACTIVE_TRAIL) continue;
          const px = o.pts[p];
          const pz = o.pts[p + 1];
          const w = o.pts[p + 2];
          const lim = s.w * 0.5 + w * 0.65 + 1.5;
          if ((s.x - px) ** 2 + (s.z - pz) ** 2 > lim * lim) continue;
          const tx = px - o.pts[p - 4];
          const tz = pz - o.pts[p - 3];
          const tl = Math.hypot(tx, tz);
          if (tl > 0.01 && (fx * tx + fz * tz) / tl > 0.65) return true;
        }
      }
    }
    return false;
  }

  step(dt: number) {
    this.t += dt;
    const W = this.world;
    for (const s of this.streams) {
      if (!s.alive) continue;
      const auto = !s.player || (this.autopilot && s.id === this.meId);
      if (auto) this.think(s, dt);
      // fisica
      const [gx, gz] = W.gradient(s.x, s.z);
      const gm = Math.hypot(gx, gz);
      const dx = Math.cos(s.a);
      const dz = Math.sin(s.a);
      const along = gx * dx + gz * dz; // >0 salita, <0 discesa
      const big = Math.log2(1 + s.m * 4);
      s.draft = this.t > 2 && this.inDraft(s);
      s.cascade = along < -0.52 && gm > 0.58;
      s.cascadeCd = Math.max(0, s.cascadeCd - dt);
      if (s.cascade && s.cascadeCd <= 0) {
        s.cascadeCd = 3.2;
        s.stats.cascades++;
        this.events.push({ t: "cascade", a: s.id });
      }
      const vmax = (7.6 + 2.2 * big) * (s.boost ? 1.5 : 1) * (s.draft ? 1.2 : 1) * (s.cascade ? 1.25 : 1) * s.brain.speed;
      s.v += ((vmax - s.v) * 0.9 - along * (s.cascade ? 18 : 12)) * dt;
      s.v = clamp(s.v, 3, 25);
      if (s.stun > 0) {
        s.stun -= dt;
        s.v *= 1 - 2.5 * dt;
      }
      s.hit = Math.max(0, s.hit - dt);
      // l'acqua scivola a valle da sola
      if (gm > 0.02) {
        const down = Math.atan2(-gz, -gx);
        // chi gioca deve guidare: da fermo la corrente lo porta meno di un bot (prima andava quasi da solo)
        const pull = (!auto ? (Math.abs(s.steer) > 0.1 ? 0.3 : 0.55) : 0.8) * Math.min(gm, 1.2);
        s.a = wrap(s.a + wrap(down - s.a) * pull * dt);
      }
      const turn = 2.5 - 0.22 * big;
      s.a = wrap(s.a + s.steer * turn * dt);
      s.x += Math.cos(s.a) * s.v * dt;
      s.z += Math.sin(s.a) * s.v * dt;
      const rr = Math.hypot(s.x, s.z);
      if (rr > HALF * 0.98) {
        s.x *= (HALF * 0.98) / rr;
        s.z *= (HALF * 0.98) / rr;
      }
      // evaporazione: in salita e con l'ondata costa di più (in scia scivoli sul letto già bagnato)
      const uphill = dt * Math.max(0, along) * 0.003 * (s.draft ? 0.6 : 1);
      const surge = s.boost ? dt * 0.028 : 0;
      const base = dt * (0.0012 + 0.0007 * s.m);
      s.stats.up += uphill;
      s.stats.boost += surge;
      s.stats.base += base;
      s.m -= uphill + surge + base;
      if (s.boost && s.m < 0.12) s.boost = false;
      // laghi
      const lk = W.lakeAt(s.x, s.z);
      s.drinking = Math.max(0, s.drinking - dt);
      if (lk >= 0) {
        const L = W.lakes[lk];
        if (L.left > 0.001) {
          const take = Math.min(L.left, dt * (0.3 + 0.12 * s.w));
          L.left -= take;
          L.cur = L.floor + (L.level - L.floor) * Math.pow(L.left / L.cap, 0.6);
          s.m += take;
          s.stats.liters += take;
          s.drinking = 0.3;
          if (s.lakeT !== lk) {
            s.lakeT = lk;
            if (!s.lakesSeen.has(lk)) {
              s.lakesSeen.add(lk);
              s.stats.lakes++;
            }
          }
          this.events.push({ t: "lake", a: s.id, lake: lk, v: take });
        }
      } else s.lakeT = -1;
      // pozzanghere
      const pk = this.pHash.get(this.pKey(s.x, s.z));
      if (pk) {
        for (const k of pk) {
          const p = W.puddles[k];
          if (p.alive && Math.hypot(p.x - s.x, p.z - s.z) < s.w * 0.5 + 2.2) {
            p.alive = false;
            s.m += p.v;
            s.stats.liters += p.v;
            this.events.push({ t: "puddle", a: s.id, v: p.v, k });
          }
        }
      }
      s.w += (this.width(s.m) - s.w) * Math.min(1, dt * 3);
      s.y = W.surface(s.x, s.z);
      this.record(s);
      if (s.m < 0.035) this.kill(s, "secco", -1);
      else if (W.height(s.x, s.z) < -0.6) {
        s.state = "sea";
        s.endT = this.t;
        s.place = ++this.arrived;
        this.record(s, true);
        this.events.push({ t: "arrive", a: s.id, place: s.place });
      }
    }
    if (this.t >= 10) this.collide();
    this.rankT -= dt;
    if (this.rankT <= 0) {
      this.rankT = 0.25;
      this.ranks();
    }
  }

  private kill(s: Stream, cause: Cause, by: number) {
    s.state = "dead";
    s.cause = cause;
    s.by = by;
    s.endT = this.t;
    s.boost = false;
    this.dead++;
    this.events.push(cause === "secco" ? { t: "dry", a: s.id } : { t: "absorb", a: by, b: s.id });
  }

  private collide() {
    for (const s of this.streams) {
      if (!s.alive) continue;
      const rs = s.w * 0.5;
      let done = false;
      this.near(s.x, s.z, rs + 6, (o, idx, px, pz, w) => {
        if (o === s || done) return;
        if (idx > o.n - 2 && o.m > s.m) return; // la testa altrui la gestisce l'altro
        const R = (rs + w * 0.5) * 0.78;
        const dx = s.x - px;
        const dz = s.z - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 > R * R) return;
        const ratio = s.m / o.m;
        if (ratio < EAT && this.t > 20) {
          o.m += s.m * 0.6;
          o.stats.absorbed++;
          o.hit = 0.4;
          this.kill(s, "assorbito", o.id);
          done = true;
          return true;
        }
        // Ondata offensiva: chi attiva SPAZIO abbassa la soglia per tagliare da 1.4 a 1.15 e spinge via i pari.
        const sCutRatio = s.boost && !o.boost ? BOOST_RATIO : RATIO;
        const oCutRatio = o.boost && !s.boost ? BOOST_RATIO : RATIO;
        const sWinsCut = ratio > sCutRatio && (s.m - o.m > 0.12 || (s.boost && !o.boost && s.m - o.m > 0.04));
        const oWinsCut = 1 / ratio > oCutRatio && (o.m - s.m > 0.12 || (o.boost && !s.boost && o.m - s.m > 0.04));
        if (sWinsCut || oWinsCut) {
          // il più grosso (o chi attacca con l'ondata) taglia il più piccolo e gli ruba acqua
          const [big, small] = sWinsCut ? [s, o] : [o, s];
          const cd = big.cool.get(small.id) ?? 0;
          if (this.t > cd) {
            big.cool.set(small.id, this.t + 2);
            const steal = Math.min(small.m * 0.16, 0.2);
            small.m -= steal;
            small.stats.cutLoss += steal;
            big.m += steal * 0.75;
            small.stun = 0.6;
            small.hit = 0.6;
            big.stats.cuts++;
            this.events.push({ t: "cut", a: big.id, b: small.id, v: steal });
            if (small.m < 0.035) {
              big.stats.absorbed++;
              this.kill(small, "assorbito", big.id);
              done = true;
              return true;
            }
          }
          if (sWinsCut) return; // il grosso passa sopra
        }
        // pari: se uno ha l'ondata attiva spinge di lato il rivale mantenendo slancio
        const d = Math.sqrt(d2) || 0.01;
        const nx = dx / d;
        const nz = dz / d;
        if (s.boost && !o.boost && idx >= o.n - 4) {
          const cd = s.cool.get(o.id) ?? 0;
          if (this.t > cd) {
            s.cool.set(o.id, this.t + 1.2);
            o.x -= nx * (R * 0.9 + 2.2);
            o.z -= nz * (R * 0.9 + 2.2);
            o.a = Math.atan2(-nz, -nx);
            o.v *= 0.65;
            o.stun = 0.45;
            o.hit = 0.45;
            s.v *= 0.92;
            this.events.push({ t: "shove", a: s.id, b: o.id });
            done = true;
            return true;
          }
        }
        let vx = Math.cos(s.a);
        let vz = Math.sin(s.a);
        const dot = vx * nx + vz * nz;
        if (dot < 0) {
          vx -= 1.6 * dot * nx;
          vz -= 1.6 * dot * nz;
          s.a = Math.atan2(vz, vx);
          s.v *= 0.7;
          if (s.player) this.events.push({ t: "bump", a: s.id });
        }
        s.x = px + nx * R;
        s.z = pz + nz * R;
        done = true;
        return true;
      });
    }
  }

  // classifica ricalcolata ogni tanto (online la simulazione non gira qui)
  ranksSoon(dt: number) {
    this.rankT -= dt;
    if (this.rankT <= 0) {
      this.rankT = 0.25;
      this.ranks();
    }
  }

  ranks() {
    const run = this.streams.filter((s) => s.alive).map((s) => [s, this.world.costAt(s.x, s.z)] as const);
    run.sort((a, b) => a[1] - b[1]);
    const sea = this.streams.filter((s) => s.state === "sea").sort((a, b) => a.place - b.place);
    const dead = this.streams.filter((s) => s.state === "dead").sort((a, b) => b.endT - a.endT);
    let r = 1;
    for (const s of sea) s.rank = r++;
    for (const [s] of run) s.rank = r++;
    for (const s of dead) s.rank = r++;
  }

  // ---------- bot ----------
  private think(s: Stream, dt: number) {
    const b = s.brain;
    b.think -= dt;
    if (b.think > 0) return;
    b.think = 0.1;
    const W = this.world;
    const here = W.costAt(s.x, s.z);
    // un lago sulla strada?
    if (b.lake >= 0) {
      const L = W.lakes[b.lake];
      b.lakeT -= 0.1;
      if (L.left < 0.03 || b.lakeT < 0 || (s.lakeT === b.lake && L.left < 0.05)) b.lake = -1;
    }
    if (b.lake < 0 && Math.random() < 0.08) {
      let best = -1;
      let bs = 0;
      for (const L of W.lakes) {
        if (L.left < 0.08) continue;
        const d = Math.hypot(L.cx - s.x, L.cz - s.z);
        if (d > 150 || d < L.r * 0.5) continue;
        const detour = W.costAt(L.cx, L.cz) - here;
        if (detour > 25 * b.greed) continue;
        const sc = (Math.min(L.left, 1.2) * b.greed) / (1 + d / 60 + Math.max(0, detour) / 20);
        if (sc > bs) {
          bs = sc;
          best = L.id;
        }
      }
      if (best >= 0 && bs > 0.08) {
        b.lake = best;
        b.lakeT = 9;
      }
    }
    // pericoli: corpi più grossi (o pari) qui intorno
    const haz: number[] = [];
    const prey: number[] = [];
    this.near(s.x, s.z, 26, (o, _i, px, pz, w) => {
      if (o === s) return;
      if (o.m * RATIO > s.m) haz.push(px, pz, w * 0.5 + s.w * 0.5 + 1.5);
      else if (o.m * RATIO < s.m && b.skill > 0.6) prey.push(px, pz);
    });
    const L = 9 + s.v * 0.7;
    let bestA = s.a;
    let bestS = Infinity;
    const jitter = Math.sin(this.t * 0.7 + b.noise) * b.wob;
    for (let k = -10; k <= 10; k++) {
      const da = (k / 10) * 1.9;
      const a = s.a + da;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      let sc: number;
      if (b.lake >= 0) {
        const Lk = W.lakes[b.lake];
        sc = Math.hypot(s.x + ca * L - Lk.cx, s.z + sa * L - Lk.cz) * 3;
      } else sc = W.costAt(s.x + ca * L, s.z + sa * L) - here;
      sc += Math.abs(da) * 4 + Math.abs(da - jitter) * 2;
      for (let q = 0; q < haz.length; q += 3) {
        for (let t = 0.25; t <= 1; t += 0.25) {
          const d = Math.hypot(s.x + ca * L * t - haz[q], s.z + sa * L * t - haz[q + 1]);
          if (d < haz[q + 2]) {
            sc += 120 * (1.3 - t) * b.skill + 25;
            break;
          }
        }
      }
      for (let q = 0; q < prey.length && q < 20; q += 2) {
        const d = Math.hypot(s.x + ca * L - prey[q], s.z + sa * L - prey[q + 1]);
        if (d < 6) sc -= 3;
      }
      if (sc < bestS) {
        bestS = sc;
        bestA = a;
      }
    }
    const delta = wrap(bestA - s.a);
    s.steer = clamp(delta * (2 + b.skill * 2), -1, 1);
    // ondata
    const final = here < W.landCost * 0.3;
    if (s.boost) {
      if (s.m < 0.22 || haz.length === 0 && !final && Math.random() < 0.1) s.boost = false;
    } else if (s.m > 0.5 && (final || haz.length > 0) && Math.random() < b.skill * 0.3) s.boost = true;
  }
}

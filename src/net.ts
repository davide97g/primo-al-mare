// Online: connessione al server della gara, sala d'attesa e "specchio" della gara.
// Il server simula; qui si ricevono 15 stati al secondo e si interpolano con un piccolo ritardo, così i torrenti
// scorrono lisci a 60 fps. Il client manda solo sterzo e ondata (20 al secondo).
import type { Ev, Race } from "./race";
import type { MapId } from "./world";
import { player } from "./scores";

const PROTO = 2;
const DELAY = 0.12; // secondi di ritardo per avere sempre due stati fra cui interpolare

export type RoomView = {
  code: string | null;
  pub: boolean;
  host: string;
  map: MapId;
  seed: number;
  phase: string;
  startIn: number | null;
  max: number;
  players: { pid: string; nick: string }[];
  you: string;
};
export type Go = { map: MapId; seed: number; raceSeed: number; names: string[]; you: number; pre: number };
export type MeStats = { st: Record<string, number>; endT: number; place: number; cause: "secco" | "assorbito" | null; by: number };

type Snap = { t: number; at: number; x: Int16Array; z: Int16Array; a: Int16Array; m: Uint16Array; f: Uint8Array };

function wsUrl() {
  const q = new URLSearchParams(location.search).get("server");
  if (q) return q;
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") return "ws://localhost:8799/mare/ws";
  if (location.hostname === "videogiochi.davideghiotto.it") return `wss://${location.host}/mare/ws`;
  return "wss://videogiochi.davideghiotto.it/mare/ws";
}

export class Net {
  ws: WebSocket | null = null;
  room: RoomView | null = null;
  onRoom: ((r: RoomView) => void) | null = null;
  onGo: ((g: Go) => void) | null = null;
  onErr: ((msg: string) => void) | null = null;
  onOver: (() => void) | null = null;
  me: MeStats | null = null;
  over = false;
  private snaps: Snap[] = [];
  private evq: (Ev & { at: number })[] = [];
  private lakeQ: number[][] = [];
  renderT = -99;
  latest = -99;
  private sendT = 0;
  private lastIn = "";
  private pending: unknown[] = [];
  // scelta del punto prima del via: i torrenti appena scambiati restano dove li ho messi finché il server non conferma
  private pin = new Map<number, number>();
  pinSwap(a: number, b: number) {
    const until = performance.now() + 700;
    this.pin.set(a, until);
    this.pin.set(b, until);
  }

  connect(nick: string) {
    if (this.ws && this.ws.readyState <= 1) return;
    this.over = false;
    const ws = new WebSocket(wsUrl());
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: "hello", proto: PROTO, id: player().id, nick }));
      for (const m of this.pending) ws.send(JSON.stringify(m));
      this.pending = [];
    };
    ws.onmessage = (e) => this.message(e.data);
    ws.onclose = () => {
      const was = this.ws === ws;
      if (was) this.ws = null;
      if (was && !this.over) this.onErr?.(this.started ? "Connessione persa" : "Server non raggiungibile");
    };
  }
  close() {
    this.room = null;
    this.over = true;
    this.ws?.close();
    this.ws = null;
  }
  send(m: unknown) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
    else this.pending.push(m);
  }

  private message(d: unknown) {
    if (d instanceof ArrayBuffer) {
      const dv = new DataView(d);
      if (dv.getUint8(0) !== 1) return;
      const n = (d.byteLength - 5) / 9;
      const s: Snap = { t: dv.getFloat32(1, true), at: performance.now(), x: new Int16Array(n), z: new Int16Array(n), a: new Int16Array(n), m: new Uint16Array(n), f: new Uint8Array(n) };
      let o = 5;
      for (let i = 0; i < n; i++) {
        s.x[i] = dv.getInt16(o, true);
        s.z[i] = dv.getInt16(o + 2, true);
        s.a[i] = dv.getInt16(o + 4, true);
        s.m[i] = dv.getUint16(o + 6, true);
        s.f[i] = dv.getUint8(o + 8);
        o += 9;
      }
      this.snaps.push(s);
      if (this.snaps.length > 40) this.snaps.shift();
      this.latest = s.t;
      return;
    }
    let m: any;
    try {
      m = JSON.parse(d as string);
    } catch {
      return;
    }
    switch (m.t) {
      case "room":
        this.room = m;
        this.onRoom?.(m);
        break;
      case "go":
        this.snaps = [];
        this.evq = [];
        this.lakeQ = [];
        this.me = null;
        this.over = false;
        this.renderT = -99;
        this.latest = -99;
        this.room = null;
        this.onGo?.(m);
        break;
      case "ev":
        for (const e of m.e) this.evq.push(e);
        for (const l of m.lakes) this.lakeQ.push(l);
        break;
      case "me":
        this.me = m;
        break;
      case "over":
        this.over = true;
        this.onOver?.();
        break;
      case "err":
        this.onErr?.(m.msg);
        break;
    }
  }

  // comandi: subito quando cambiano (al massimo 20 al secondo), altrimenti uno ogni mezzo secondo
  input(steer: number, boost: boolean, dt: number) {
    this.sendT -= dt;
    const k = `${Math.round(steer * 50)}|${boost ? 1 : 0}`;
    if (this.sendT > 0.45 || (k === this.lastIn && this.sendT > 0)) return;
    this.sendT = 0.5;
    this.lastIn = k;
    this.send({ t: "in", s: Math.round(steer * 50) / 50, b: boost ? 1 : 0 });
  }

  // tempo del server che sta per essere mostrato (negativo prima della partenza)
  get started() {
    return this.latest > -90;
  }

  // porta la gara locale al tempo di rendering: posizioni interpolate, eventi e laghi arrivati fin qui
  // steer: lo sterzo che il giocatore sta dando adesso (per prevedere il proprio torrente)
  apply(race: Race, dt: number, onLakes: () => void, steer = 0) {
    if (!this.snaps.length) return;
    const target = this.latest - DELAY;
    if (this.renderT < -90) this.renderT = target;
    this.renderT += dt;
    // si riallinea dolcemente se va avanti o resta indietro
    const drift = target - this.renderT;
    if (Math.abs(drift) > 0.5) this.renderT = target;
    else this.renderT += drift * Math.min(1, dt * 2);
    const T = this.renderT;
    let i = this.snaps.length - 1;
    while (i > 0 && this.snaps[i - 1].t > T) i--;
    const b = this.snaps[i];
    const a = this.snaps[Math.max(0, i - 1)];
    const k = b.t > a.t ? Math.max(0, Math.min(1, (T - a.t) / (b.t - a.t))) : 1;
    // via gli stati vecchi
    while (this.snaps.length > 3 && this.snaps[1].t < T - 0.5) this.snaps.shift();
    race.t = Math.max(0, T);
    const W = race.world;
    for (const s of race.streams) {
      const id = s.id;
      if (id >= b.x.length) break;
      const fb = b.f[id];
      const st = fb & 3;
      const ox = s.x;
      const oz = s.z;
      if (T < 0 && (this.pin.get(id) ?? 0) > performance.now()) continue;
      if (s.state === "run" && id === race.meId) {
        // il mio torrente: niente ritardo di interpolazione, l'ultimo stato del server spinto avanti fino a "adesso"
        // con la sterzata che sto dando, poi una correzione morbida (così risponde subito e non scatta)
        const L = this.snaps[this.snaps.length - 1];
        const age = L.t > 0 ? Math.min(0.2, (performance.now() - L.at) / 1000 + 0.04) : 0;
        const turn = 2.5 - 0.22 * Math.log2(1 + s.m * 4);
        const ta = L.a[id] / 10000 + steer * turn * age;
        const tx = L.x[id] / 10 + Math.cos(ta) * s.v * age;
        const tz = L.z[id] / 10 + Math.sin(ta) * s.v * age;
        const kk = Math.min(1, dt * 12);
        let dA = ta - s.a;
        dA = Math.atan2(Math.sin(dA), Math.cos(dA));
        if (Math.hypot(tx - s.x, tz - s.z) > 12) {
          s.x = tx;
          s.z = tz;
          s.a = ta;
        } else {
          s.x += (tx - s.x) * kk;
          s.z += (tz - s.z) * kk;
          s.a += dA * kk;
        }
      } else if (s.state === "run") {
        const x = (a.x[id] + (b.x[id] - a.x[id]) * k) / 10;
        const z = (a.z[id] + (b.z[id] - a.z[id]) * k) / 10;
        let da = (b.a[id] - a.a[id]) / 10000;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        s.a = a.a[id] / 10000 + da * k;
        s.x = x;
        s.z = z;
      }
      if (s.state === "run") {
        const x = s.x;
        const z = s.z;
        const m = (a.m[id] + (b.m[id] - a.m[id]) * k) / 10000;
        // un lago bevuto si vede come evento "lake": lo ricaviamo dalla crescita
        if (fb & 8 && m > s.m && race.t > 0) race.events.push({ t: "lake", a: id, lake: W.lakeAt(x, z), v: m - s.m });
        s.m = m;
        const sp = dt > 0 ? Math.hypot(s.x - ox, s.z - oz) / dt : s.v;
        if (sp < 40) s.v += (sp - s.v) * Math.min(1, dt * 6);
        s.w += (race.width(s.m) - s.w) * Math.min(1, dt * 3);
        s.y = W.surface(s.x, s.z);
        s.boost = !!(fb & 4);
        s.drinking = fb & 8 ? 0.3 : Math.max(0, s.drinking - dt);
        if (fb & 16) s.hit = Math.max(s.hit, 0.3);
        s.hit = Math.max(0, s.hit - dt);
        s.player = !!(fb & 64);
        // prima del via qualcuno ha cambiato punto di partenza: il corpo riparte da lì
        if (T < 0 && Math.hypot(s.x - ox, s.z - oz) > 8) {
          const [gx, gz] = W.gradient(s.x, s.z);
          s.a = Math.atan2(-gz, -gx);
          race.resetTrail(s);
        } else race.record(s);
      }
      if (st !== 0 && s.state === "run" && b.t <= T + 0.001) {
        s.state = st === 1 ? "sea" : "dead";
        if (st === 1) race.record(s, true);
        s.boost = false;
      }
    }
    // eventi e laghi arrivati fino a T
    while (this.evq.length && this.evq[0].at <= T) {
      const e = this.evq.shift()!;
      if (e.t === "arrive") {
        const s = race.streams[e.a];
        s.place = e.place;
        s.endT = e.at;
        race.arrived = Math.max(race.arrived, e.place);
      } else if (e.t === "absorb") {
        const s = race.streams[e.b];
        s.cause = "assorbito";
        s.by = e.a;
        s.endT = e.at;
        s.state = "dead";
        race.dead++;
      } else if (e.t === "dry") {
        const s = race.streams[e.a];
        s.cause = "secco";
        s.endT = e.at;
        s.state = "dead";
        race.dead++;
      } else if (e.t === "puddle") W.puddles[e.k].alive = false;
      race.events.push(e);
    }
    if (this.lakeQ.length) {
      for (const [id, left] of this.lakeQ) {
        const L = W.lakes[id];
        if (!L) continue;
        L.left = left / 10000;
        L.cur = L.floor + (L.level - L.floor) * Math.pow(Math.max(0, L.left) / L.cap, 0.6);
      }
      this.lakeQ = [];
      onLakes();
    }
    race.ranksSoon(dt);
  }
}

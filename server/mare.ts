// Primo al Mare online: la gara gira qui (autorevole), i giocatori mandano solo sterzo e ondata.
// Partita veloce: una stanza pubblica si riempie per 20 s (o fino a 16 persone), poi i bot prendono i posti liberi.
// Con gli amici: stanza con codice di 4 lettere, l'host sceglie l'isola e dà il via.
// Tutto in memoria, niente database. Gli id segreti (localStorage vg-player) non escono mai: agli altri va un pid.
//   bun server/mare.ts   (PORT 8799; nginx /mare/ sul sito)
import { FALL, Race, type Stream } from "../src/race";
import { MAPS, World, type MapId } from "../src/world";
import { daily } from "../src/daily";

const PORT = Number(process.env.PORT || 8799);
const HOST = process.env.HOST || "127.0.0.1";
const PROTO = 1;
const MAX_ROOMS = 10; // ~15 MB l'una: il container ha 256 MB
const MAX_HUMANS = 16;
const PUBLIC_WAIT = 20_000;
const PRE = 15; // secondi prima del via: caricamento, scelta del punto e caduta (gli ultimi FALL)
const MAX_RACE = 330; // dopo, la gara si chiude comunque
const TICK = 1 / 30;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_MSG = 2048;
const RATE = 60; // messaggi al secondo per socket (comandi a 20 Hz)

type Sock = { p: P | null; msgs: number; window: number };
type WS = Bun.ServerWebSocket<Sock>;
type P = { id: string; pid: string; nick: string; ws: WS | null; room: Room | null; sid: number; steer: number; boost: boolean };
type Room = {
  code: string;
  pub: boolean;
  host: string; // pid
  map: MapId;
  seed: number;
  players: P[];
  phase: "lobby" | "race" | "over";
  startAt: number; // pubblica: quando parte da sola
  race: Race | null;
  pre: number;
  tick: number;
  lakesSent: Float32Array | null;
  ev: unknown[];
  idle: number;
};

const rooms = new Map<string, Room>();
const mapIds = MAPS.map((m) => m.id);

const cleanNick = (v: unknown) =>
  typeof v === "string"
    ? v
        .normalize("NFC")
        .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 14)
    : "";
const newCode = () => {
  for (let i = 0; i < 60; i++) {
    let c = "";
    for (let j = 0; j < 4; j++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
};
const newPid = () => Math.random().toString(36).slice(2, 8);
const send = (ws: WS | null, m: unknown) => {
  if (ws && ws.readyState === 1) ws.send(typeof m === "string" || m instanceof ArrayBuffer ? (m as string) : JSON.stringify(m));
};
const each = (r: Room, m: unknown) => {
  const s = m instanceof ArrayBuffer ? m : JSON.stringify(m);
  for (const p of r.players) send(p.ws, s);
};

function view(r: Room) {
  return {
    t: "room",
    code: r.pub ? null : r.code,
    pub: r.pub,
    host: r.host,
    map: r.map,
    seed: r.seed,
    phase: r.phase,
    startIn: r.pub ? Math.max(0, r.startAt - Date.now()) : null,
    max: MAX_HUMANS,
    players: r.players.map((p) => ({ pid: p.pid, nick: p.nick })),
  };
}
const announce = (r: Room) => {
  for (const p of r.players) send(p.ws, { ...view(r), you: p.pid });
};

function makeRoom(pub: boolean, map: MapId, seed: number): Room | null {
  if (rooms.size >= MAX_ROOMS) return null;
  const code = newCode();
  if (!code) return null;
  const r: Room = { code, pub, host: "", map, seed, players: [], phase: "lobby", startAt: Date.now() + PUBLIC_WAIT, race: null, pre: PRE, tick: 0, lakesSent: null, ev: [], idle: 0 };
  rooms.set(code, r);
  return r;
}
function enter(p: P, r: Room) {
  leave(p);
  p.room = r;
  p.pid = newPid();
  r.players.push(p);
  if (!r.host) r.host = p.pid;
  announce(r);
  if (r.pub && r.players.length >= MAX_HUMANS) go(r);
}
function leave(p: P) {
  const r = p.room;
  if (!r) return;
  p.room = null;
  if (r.phase === "lobby") {
    r.players = r.players.filter((x) => x !== p);
    if (r.host === p.pid) r.host = r.players[0]?.pid ?? "";
    if (!r.players.length) rooms.delete(r.code);
    else announce(r);
    return;
  }
  // in gara: il suo torrente lo guida un bot
  if (r.race && p.sid >= 0) r.race.streams[p.sid].player = false;
  r.players = r.players.filter((x) => x !== p);
}

function go(r: Room) {
  if (r.phase !== "lobby" || !r.players.length) return;
  r.phase = "race";
  const world = new World(r.map, r.seed);
  const raceSeed = Math.floor(Math.random() * 1e6);
  const names = r.players.map((p) => p.nick || "anonimo");
  r.race = new Race(world, names, raceSeed, -1);
  r.lakesSent = new Float32Array(world.lakes.length).map((_, i) => world.lakes[i].left);
  r.players.forEach((p, k) => {
    p.sid = r.race!.humanIds[k];
    p.steer = 0;
    p.boost = false;
    send(p.ws, { t: "go", map: r.map, seed: r.seed, raceSeed, names, you: k, pre: PRE });
  });
}

// ---------- stato della gara, in binario: 9 byte a torrente ----------
function snapshot(r: Room) {
  const ss = r.race!.streams;
  const buf = new ArrayBuffer(5 + ss.length * 9);
  const dv = new DataView(buf);
  dv.setUint8(0, 1);
  dv.setFloat32(1, r.race!.t - r.pre, true);
  let o = 5;
  for (const s of ss) {
    dv.setInt16(o, Math.round(s.x * 10), true);
    dv.setInt16(o + 2, Math.round(s.z * 10), true);
    dv.setInt16(o + 4, Math.round(s.a * 10000), true);
    dv.setUint16(o + 6, Math.min(65535, Math.max(0, Math.round(s.m * 10000))), true);
    dv.setUint8(o + 8, flags(s));
    o += 9;
  }
  return buf;
}
const flags = (s: Stream) =>
  (s.state === "run" ? 0 : s.state === "sea" ? 1 : 2) | (s.boost ? 4 : 0) | (s.drinking > 0 ? 8 : 0) | (s.hit > 0 ? 16 : 0) | (s.stun > 0 ? 32 : 0) | (s.player ? 64 : 0);

function step(r: Room) {
  const race = r.race!;
  if (r.pre > 0) {
    r.pre = Math.max(0, r.pre - TICK);
  } else {
    for (const p of r.players) {
      const s = race.streams[p.sid];
      if (!s?.alive || !s.player) continue;
      s.steer = p.steer;
      s.boost = p.boost && s.m > 0.12;
    }
    race.step(TICK / 2);
    race.step(TICK / 2);
    for (const e of race.events) {
      if (e.t === "lake") continue; // tanti e piccoli: il client li ricava dal livello dei laghi e dal flag "beve"
      r.ev.push({ ...e, at: +(race.t - r.pre).toFixed(3) });
    }
    race.events.length = 0;
  }
  r.tick++;
  if (r.tick % 2) return;
  // 15 volte al secondo: stato, eventi, laghi cambiati
  each(r, snapshot(r));
  const lakes: number[][] = [];
  const W = race.world;
  for (let i = 0; i < W.lakes.length; i++) {
    const L = W.lakes[i];
    if (Math.abs(L.left - r.lakesSent![i]) > 0.002) {
      r.lakesSent![i] = L.left;
      lakes.push([i, Math.round(L.left * 10000)]);
    }
  }
  if (r.ev.length || lakes.length) {
    each(r, { t: "ev", e: r.ev, lakes });
    r.ev = [];
  }
  // statistiche personali, una volta al secondo (per la schermata finale)
  if (r.tick % 30 === 0) {
    for (const p of r.players) {
      const s = race.streams[p.sid];
      if (s) send(p.ws, { t: "me", st: s.stats, endT: s.endT, place: s.place, cause: s.cause, by: s.by });
    }
  }
  const humansIn = r.players.some((p) => p.ws);
  r.idle = humansIn ? 0 : r.idle + TICK * 2;
  if (!race.streams.some((s) => s.alive) || race.t > MAX_RACE || r.idle > 20) {
    r.phase = "over";
    for (const p of r.players) {
      const s = race.streams[p.sid];
      if (s) send(p.ws, { t: "me", st: s.stats, endT: s.endT, place: s.place, cause: s.cause, by: s.by });
    }
    each(r, { t: "over" });
    rooms.delete(r.code);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) {
    if (r.phase === "lobby") {
      if (r.pub && now >= r.startAt) go(r);
      continue;
    }
    if (r.phase === "race") {
      try {
        step(r);
      } catch (e) {
        console.error("stanza", r.code, e);
        each(r, { t: "over" });
        rooms.delete(r.code);
      }
    }
  }
}, TICK * 1000);

function onMessage(ws: WS, raw: string | Buffer) {
  const d = ws.data;
  const now = Date.now();
  if (now - d.window > 1000) {
    d.window = now;
    d.msgs = 0;
  }
  if (++d.msgs > RATE) return;
  if (typeof raw !== "string" || raw.length > MAX_MSG) return;
  let m: any;
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  if (!m || typeof m !== "object") return;
  const p = d.p;
  if (m.t === "hello") {
    if (m.proto !== PROTO) return send(ws, { t: "err", msg: "Aggiorna la pagina: il gioco è cambiato" });
    if (typeof m.id !== "string" || !ID_RE.test(m.id)) return;
    d.p = { id: m.id, pid: "", nick: cleanNick(m.nick), ws, room: null, sid: -1, steer: 0, boost: false };
    return send(ws, { t: "hi" });
  }
  if (!p) return;
  switch (m.t) {
    case "nick":
      p.nick = cleanNick(m.nick);
      if (p.room?.phase === "lobby") announce(p.room);
      return;
    case "quick": {
      // la partita veloce si gioca sempre sull'isola del giorno (quella della classifica)
      const d = daily();
      let r = [...rooms.values()].find((x) => x.pub && x.phase === "lobby" && x.players.length < MAX_HUMANS && x.map === d.map && x.seed === d.seed);
      if (!r) {
        r = makeRoom(true, d.map, d.seed) ?? undefined;
        if (!r) return send(ws, { t: "err", msg: "Server pieno, riprova fra poco" });
      }
      return enter(p, r);
    }
    case "create": {
      const map = mapIds.includes(m.map) ? (m.map as MapId) : "isola";
      const seed = Number.isInteger(m.seed) && m.seed > 0 && m.seed < 1e6 ? m.seed : 1;
      const r = makeRoom(false, map, seed);
      if (!r) return send(ws, { t: "err", msg: "Server pieno, riprova fra poco" });
      return enter(p, r);
    }
    case "join": {
      const r = typeof m.code === "string" ? rooms.get(m.code.toUpperCase()) : undefined;
      if (!r || r.pub) return send(ws, { t: "err", msg: "Stanza non trovata" });
      if (r.phase !== "lobby") return send(ws, { t: "err", msg: "La gara è già partita" });
      if (r.players.length >= MAX_HUMANS) return send(ws, { t: "err", msg: "Stanza piena" });
      return enter(p, r);
    }
    case "map": {
      const r = p.room;
      if (!r || r.pub || r.phase !== "lobby" || r.host !== p.pid || !mapIds.includes(m.map)) return;
      r.map = m.map;
      if (Number.isInteger(m.seed) && m.seed > 0 && m.seed < 1e6) r.seed = m.seed;
      return announce(r);
    }
    case "start": {
      const r = p.room;
      // stanza con amici: l'host; partita veloce: chi è da solo in coda può partire subito coi bot
      if (r && ((!r.pub && r.host === p.pid) || (r.pub && r.players.length === 1))) go(r);
      return;
    }
    case "in": {
      const s = typeof m.s === "number" && isFinite(m.s) ? Math.max(-1, Math.min(1, m.s)) : 0;
      p.steer = s;
      p.boost = m.b === 1;
      return;
    }
    case "spot": {
      // scelta del punto d'atterraggio: scambio col bot che sta lì (le persone non si spostano a vicenda)
      const r = p.room;
      if (!r?.race || r.pre <= FALL + 0.3 || p.sid < 0) return;
      const o = Number.isInteger(m.id) ? r.race.streams[m.id] : undefined;
      if (!o || o.player || o.id === p.sid) return;
      r.race.swap(r.race.streams[p.sid], o);
      return;
    }
    case "leave":
      return leave(p);
  }
}

const server = Bun.serve<Sock>({
  port: PORT,
  hostname: HOST,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/mare/health") return new Response(JSON.stringify({ ok: true, rooms: rooms.size }), { headers: { "content-type": "application/json" } });
    if (url.pathname === "/mare/ws") {
      if (srv.upgrade(req, { data: { p: null, msgs: 0, window: Date.now() } })) return;
      return new Response("upgrade richiesto", { status: 426 });
    }
    return new Response("not found", { status: 404 });
  },
  websocket: {
    maxPayloadLength: MAX_MSG,
    idleTimeout: 60,
    message: onMessage,
    close(ws) {
      const p = ws.data.p;
      if (!p) return;
      p.ws = null;
      leave(p);
    },
  },
});
console.log(`primo-al-mare online su ${server.hostname}:${server.port}`);

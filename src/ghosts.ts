// Fantasmi in stile Hoone: registrazione locale, sfida amici (?sfida=<id>), scia fluviale luminosa, split live.
import * as THREE from "three";
import type { Race, Stream } from "./race";
import { validWaterReplay, type WaterFrame, type WaterReplay } from "./ghost-format";

export type ChallengeGhost = { id: string; nick: string | null; replay: WaterReplay };
export type SplitHit = { pct: 25 | 50 | 75; deltaSec: number; against: string };

const PREFIX = "pam-ghost-v1.";
const RIBBON_SEGS = 24;
const SPLIT_PCTS: readonly (25 | 50 | 75)[] = [25, 50, 75];
const session = new Map<string, string>();

function read(key: string) {
  try {
    return localStorage.getItem(PREFIX + key) ?? session.get(key);
  } catch {
    return session.get(key);
  }
}
function write(key: string, value: string) {
  session.set(key, value);
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    /* Record di sessione. */
  }
}
function trackKey(r: Pick<WaterReplay, "map" | "seed" | "spot">) {
  return `${r.map}.${r.seed}.${r.spot}`;
}
function best(key: string) {
  try {
    const data = JSON.parse(read(key) || "null");
    if (validWaterReplay(data) && key === trackKey(data)) return data;
  } catch {
    /* Record di un'edizione precedente. */
  }
}
export const duration = (r: WaterReplay) => r.frames[r.frames.length - 1][0];
const seconds = (ms: number) => (ms / 1000).toFixed(1) + " s";

function remember(r: WaterReplay) {
  const key = trackKey(r);
  let history: string[] = [];
  try {
    const stored = JSON.parse(read("history") || "[]");
    if (Array.isArray(stored)) history = stored.filter((s) => typeof s === "string" && s !== key);
  } catch {
    /* Archivio vuoto. */
  }
  history.unshift(key);
  for (const old of history.splice(24)) {
    session.delete(old);
    try {
      localStorage.removeItem(PREFIX + old);
    } catch {
      /* Storage bloccato. */
    }
  }
  write("history", JSON.stringify(history));
  write(key, JSON.stringify(r));
}

function sample(frames: WaterFrame[], time: number) {
  let low = 0;
  let high = frames.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (frames[mid][0] < time) low = mid + 1;
    else high = mid;
  }
  const b = frames[low];
  const a = frames[Math.max(0, low - 1)];
  const k = Math.max(0, Math.min(1, (time - a[0]) / (b[0] - a[0] || 1)));
  return {
    x: (a[1] + (b[1] - a[1]) * k) / 10,
    z: (a[2] + (b[2] - a[2]) * k) / 10,
    width: (a[3] + (b[3] - a[3]) * k) / 100,
  };
}

export async function fetchChallenge(id: string): Promise<ChallengeGhost | null> {
  if (!/^[0-9a-f]{16}$/.test(id)) return null;
  try {
    const res = await fetch(`/valanga/api/ghosts?game=mare&id=${id}`, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const row = await res.json();
    if (!row || row.id !== id || !validWaterReplay(row.replay)) return null;
    return { id: row.id, nick: typeof row.nick === "string" && row.nick.trim() ? row.nick.trim() : null, replay: row.replay };
  } catch {
    return null;
  }
}

type Opponent = {
  id: string;
  replay: WaterReplay;
  title: string;
  color: number;
  priority: number; // 0 = sfida amico, 1 = record personale, 2 = rivale online
  ribbon: THREE.Mesh;
  head: THREE.Mesh;
  posArr: Float32Array;
  splits: (number | null)[]; // ms al 25%, 50%, 75% del percorso
  costSeries: { t: number; prog: number }[];
};

export class RiverGhosts {
  readonly group = new THREE.Group();
  readonly track: Pick<WaterReplay, "map" | "seed" | "spot">;
  private endpoint: string;
  private frames: WaterFrame[] = [];
  private opponents: Opponent[] = [];
  private finished: WaterReplay | null = null;
  private localRecord = false;
  private closed = false;
  private drawTime = -1;
  private startCost: number;
  private splitDone = [false, false, false];
  private publishedId: string | null = null;

  constructor(
    private race: Race,
    private enabled: boolean,
    private challenge: ChallengeGhost | null = null,
  ) {
    const w = race.world;
    const player = race.player;
    let spot = 0;
    let distance = Infinity;
    w.spawns.forEach((s, i) => {
      const d = Math.hypot(s.x - player.x, s.z - player.z);
      if (d < distance) {
        distance = d;
        spot = i;
      }
    });
    this.track = { map: w.map, seed: w.seed, spot };
    this.startCost = Math.max(1, w.costAt(w.spawns[spot].x, w.spawns[spot].z));
    this.endpoint = "/valanga/api/ghosts?" + new URLSearchParams({ game: "mare", map: w.map, seed: String(w.seed), spot: String(spot) });

    if (enabled && challenge && trackKey(challenge.replay) === trackKey(this.track)) {
      this.add(challenge.id, challenge.replay, `⚔️ ${challenge.nick || "Sfida"}`, 0xff5fa2, 0);
    }
    const local = best(trackKey(this.track));
    if (enabled && local) this.add("personal", local, "Tuo record", 0x7dffdf, 1);

    // Fissa la vera sorgente al tempo zero anche se la prima istantanea online arriva poco dopo il via.
    this.frames.push([0, Math.round(w.spawns[spot].x * 10), Math.round(w.spawns[spot].z * 10), Math.round(player.w * 100)]);
    if (enabled) void this.load();
  }

  private async load() {
    try {
      const response = await fetch(this.endpoint, { signal: AbortSignal.timeout(6000) });
      if (!response.ok) return;
      const rows = await response.json();
      if (this.closed || !Array.isArray(rows)) return;
      const myPub = read("public");
      const palette = [0xffd21f, 0xc39bff, 0xff9b54];
      let count = 0;
      for (const row of rows) {
        if (
          !row ||
          !/^[0-9a-f]{16}$/.test(row.id) ||
          row.id === myPub ||
          row.id === this.challenge?.id ||
          !validWaterReplay(row.replay) ||
          trackKey(row.replay) !== trackKey(this.track)
        ) {
          continue;
        }
        const label = typeof row.nick === "string" && row.nick.trim() ? row.nick.trim() : `Rivale ${row.id.slice(0, 5).toUpperCase()}`;
        this.add(row.id, row.replay, label, palette[count % palette.length], 2);
        if (++count === 3) break;
      }
    } catch {
      /* Senza rete corre il fantasma personale. */
    }
  }

  private buildRibbon(color: number) {
    const verts = (RIBBON_SEGS + 1) * 2;
    const posArr = new Float32Array(verts * 3);
    const colArr = new Float32Array(verts * 3);
    const c = new THREE.Color(color);
    for (let i = 0; i <= RIBBON_SEGS; i++) {
      // Testa (i = RIBBON_SEGS) luminosa, coda (i = 0) sfumata verso il nero (AdditiveBlending)
      const fade = Math.pow(i / RIBBON_SEGS, 1.45);
      for (let side = 0; side < 2; side++) {
        const idx = (i * 2 + side) * 3;
        colArr[idx] = c.r * fade;
        colArr[idx + 1] = c.g * fade;
        colArr[idx + 2] = c.b * fade;
      }
    }
    const indices: number[] = [];
    for (let i = 0; i < RIBBON_SEGS; i++) {
      const a = i * 2;
      const b = a + 1;
      const d = a + 2;
      const e = a + 3;
      indices.push(a, b, d, b, e, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(posArr, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(colArr, 3));
    geo.setIndex(indices);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const ribbon = new THREE.Mesh(geo, mat);
    ribbon.frustumCulled = false;

    const headGeo = new THREE.RingGeometry(0.55, 1.15, 24);
    headGeo.rotateX(-Math.PI / 2);
    const headMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const head = new THREE.Mesh(headGeo, headMat);
    head.frustumCulled = false;
    return { ribbon, head, posArr };
  }

  private add(id: string, replay: WaterReplay, title: string, color: number, priority: number) {
    const { ribbon, head, posArr } = this.buildRibbon(color);
    this.group.add(ribbon, head);

    const w = this.race.world;
    const splits: (number | null)[] = [null, null, null];
    const costSeries: { t: number; prog: number }[] = [];
    let bestProg = 0;
    for (const f of replay.frames) {
      const c = w.costAt(f[1] / 10, f[2] / 10);
      const prog = Math.max(bestProg, Math.min(1, 1 - c / this.startCost));
      bestProg = prog;
      costSeries.push({ t: f[0], prog });
      for (let i = 0; i < SPLIT_PCTS.length; i++) {
        if (splits[i] === null && prog >= SPLIT_PCTS[i] / 100) splits[i] = f[0];
      }
    }
    this.opponents.push({ id, replay, title, color, priority, ribbon, head, posArr, splits, costSeries });
  }

  private primary(): Opponent | null {
    if (!this.opponents.length) return null;
    // Priorità: sfida amico > fantasma più veloce
    const friend = this.opponents.find((o) => o.priority === 0);
    if (friend) return friend;
    return this.opponents.reduce((a, b) => (duration(b.replay) < duration(a.replay) ? b : a));
  }

  update(time: number, show: boolean) {
    this.group.visible = this.enabled && show;
    if (!this.group.visible || Math.abs(time - this.drawTime) < 0.02) return;
    this.drawTime = time;
    const ms = time * 1000;
    const world = this.race.world;

    for (const o of this.opponents) {
      const active = ms <= duration(o.replay) + 500;
      o.ribbon.visible = o.head.visible = active;
      if (!active) continue;

      // Campiona RIBBON_SEGS+1 punti lungo gli ultimi 2.4 secondi di scia
      const spanMs = 2400;
      const pts: { x: number; y: number; z: number; w: number }[] = [];
      for (let i = 0; i <= RIBBON_SEGS; i++) {
        const tm = Math.max(0, ms - (1 - i / RIBBON_SEGS) * spanMs);
        const p = sample(o.replay.frames, tm);
        pts.push({ x: p.x, y: world.surface(p.x, p.z) + 0.55, z: p.z, w: p.width });
      }
      for (let i = 0; i <= RIBBON_SEGS; i++) {
        const p = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(RIBBON_SEGS, i + 1)];
        let tx = next.x - prev.x;
        let tz = next.z - prev.z;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl;
        tz /= tl;
        // Normale orizzontale
        const nx = -tz;
        const nz = tx;
        const taper = 0.25 + 0.75 * (i / RIBBON_SEGS);
        const hw = Math.max(0.8, p.w * 0.58 * taper);
        const base = i * 6;
        o.posArr[base] = p.x - nx * hw;
        o.posArr[base + 1] = p.y;
        o.posArr[base + 2] = p.z - nz * hw;
        o.posArr[base + 3] = p.x + nx * hw;
        o.posArr[base + 4] = p.y;
        o.posArr[base + 5] = p.z + nz * hw;
      }
      o.ribbon.geometry.attributes.position.needsUpdate = true;

      const tip = pts[RIBBON_SEGS];
      o.head.position.set(tip.x, tip.y + 0.15, tip.z);
      const pulse = 1 + 0.12 * Math.sin(time * 9);
      o.head.scale.setScalar(Math.max(1.1, tip.w * 0.65) * pulse);
    }
  }

  // Controlla se il giocatore ha appena tagliato uno split (25%, 50%, 75%) rispetto al fantasma principale.
  checkSplit(timeSec: number, player: Stream): SplitHit | null {
    if (!this.enabled || !player.alive) return null;
    const target = this.primary();
    if (!target) return null;
    const prog = Math.max(0, Math.min(1, 1 - this.race.world.costAt(player.x, player.z) / this.startCost));
    for (let i = 0; i < SPLIT_PCTS.length; i++) {
      if (!this.splitDone[i] && prog >= SPLIT_PCTS[i] / 100) {
        this.splitDone[i] = true;
        const ghostMs = target.splits[i];
        if (ghostMs !== null) {
          return { pct: SPLIT_PCTS[i], deltaSec: timeSec - ghostMs / 1000, against: target.title };
        }
      }
    }
    return null;
  }

  // Distacco stimato in tempo reale (secondi, negativo = sei avanti) rispetto al fantasma principale.
  liveGap(timeSec: number, player: Stream): { deltaSec: number; against: string } | null {
    if (!this.enabled || !player.alive || timeSec < 1.5) return null;
    const target = this.primary();
    if (!target || target.costSeries.length < 2) return null;
    const prog = Math.max(0, Math.min(1, 1 - this.race.world.costAt(player.x, player.z) / this.startCost));
    // Trova il momento in cui il fantasma aveva lo stesso progresso
    let ghostMs = duration(target.replay);
    for (const pt of target.costSeries) {
      if (pt.prog >= prog) {
        ghostMs = pt.t;
        break;
      }
    }
    return { deltaSec: timeSec - ghostMs / 1000, against: target.title };
  }

  drawMini(canvas: HTMLCanvasElement, x: number, z: number, yaw: number, range: number) {
    if (!this.group.visible) return;
    const ctx = canvas.getContext("2d")!;
    const size = canvas.width;
    const scale = size / (2 * range);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(-yaw - Math.PI / 2);
    for (const o of this.opponents) {
      if (!o.head.visible) continue;
      ctx.beginPath();
      ctx.arc((o.head.position.x - x) * scale, (o.head.position.z - z) * scale, 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = "#0b1d2a";
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = "#" + o.color.toString(16).padStart(6, "0");
      ctx.lineWidth = 2.4;
      ctx.stroke();
    }
    ctx.restore();
  }

  get target() {
    if (!this.opponents.length) return "";
    const top = this.opponents.slice(0, 2);
    return top.map((o) => `${o.title} ${seconds(duration(o.replay))}`).join(" · ");
  }

  record(time: number, s: Stream) {
    if (this.finished || s.state === "dead" || time < 0) return;
    const t = Math.round((s.state === "sea" ? s.endT : time) * 1000);
    const last = this.frames[this.frames.length - 1];
    if (t <= last[0] || (s.state !== "sea" && t - last[0] < 125) || t > 340000) return;
    this.frames.push([t, Math.round(s.x * 10), Math.round(s.z * 10), Math.round(s.w * 100)]);
  }

  finish(s: Stream) {
    if (this.finished || s.state !== "sea" || s.endT <= 0) return;
    // L'evento online reca il tempo ufficiale che può precedere l'ultima previsione locale.
    const ms = Math.round(s.endT * 1000);
    while (this.frames.length > 1 && this.frames[this.frames.length - 1][0] >= ms) this.frames.pop();
    this.record(s.endT, s);
    const replay: WaterReplay = { version: 1, ...this.track, frames: this.frames };
    if (!validWaterReplay(replay)) return;
    this.finished = replay;
    const old = best(trackKey(this.track));
    this.localRecord = !old || ms < duration(old);
    if (this.localRecord) remember(replay);
  }

  get result() {
    if (!this.finished) return "";
    const ms = duration(this.finished);
    const target = this.primary();
    const gap = target ? ms - duration(target.replay) : NaN;
    return (
      (this.localRecord ? "Record personale" : "Tempo") +
      " · " +
      seconds(ms) +
      (Number.isFinite(gap)
        ? ` · ${gap < 0 ? "−" : "+"}${seconds(Math.abs(gap))} su ${target!.title}`
        : "")
    );
  }

  get canPublish() {
    return !!this.finished;
  }

  get publicId() {
    return this.publishedId;
  }

  async publish(nick = ""): Promise<string> {
    if (!this.finished) throw new Error("Arriva al mare per pubblicare la corsa.");
    if (this.publishedId) return this.publishedId;
    const key = read("key") || crypto.randomUUID();
    write("key", key);
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, nick: nick.trim().slice(0, 14) || undefined, replay: this.finished }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("Pubblicazione non riuscita. Riprova.");
    const { id } = await response.json();
    if (typeof id !== "string" || !/^[a-f0-9]{16}$/.test(id)) throw new Error("Risposta del server inattesa.");
    this.publishedId = id;
    write("public", id);
    return id;
  }

  dispose() {
    this.closed = true;
    this.group.removeFromParent();
    for (const o of this.opponents) {
      for (const m of [o.ribbon, o.head]) {
        m.geometry.dispose();
        const material = m.material;
        if (Array.isArray(material)) material.forEach((mat) => mat.dispose());
        else material.dispose();
      }
    }
    this.group.clear();
  }
}

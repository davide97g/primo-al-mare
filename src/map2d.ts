// Mappe 2D: rilievo dell'isola disegnato dalle altezze, i corsi di tutti i torrenti, minimappa e mappa grande.
import { Race } from "./race";
import { HALF, SIZE, World, look } from "./world";

const hex = (c: number) => "#" + c.toString(16).padStart(6, "0");

export function relief(w: World, px: number) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = px;
  const ctx = cv.getContext("2d")!;
  const img = ctx.createImageData(px, px);
  img.data.set(reliefData(w, px));
  ctx.putImageData(img, 0, 0);
  return cv;
}

// i pixel del rilievo (RGBA), senza DOM: li usa anche tools/thumbs.ts per le anteprime del menu
export function reliefData(w: World, px: number) {
  const d = new Uint8ClampedArray(px * px * 4);
  const L = look(w.map);
  const lx = -0.6;
  const lz = -0.5;
  for (let j = 0; j < px; j++) {
    for (let i = 0; i < px; i++) {
      const x = -HALF + ((i + 0.5) / px) * SIZE;
      const z = -HALF + ((j + 0.5) / px) * SIZE;
      const h = w.height(x, z);
      let r: number, g: number, b: number;
      if (h < 0) {
        const t = Math.min(1, -h / 26);
        r = 95 - 66 * t;
        g = 214 - 105 * t;
        b = 205 - 56 * t;
        if (h > -1.2) (r = 210), (g = 240), (b = 235);
      } else if (w.lakeAt(x, z) >= 0) {
        r = 76;
        g = 190;
        b = 215;
      } else {
        const e = (SIZE / px) * 0.9;
        const nx = w.height(x + e, z) - w.height(x - e, z);
        const nz = w.height(x, z + e) - w.height(x, z - e);
        const shade = Math.max(0.55, Math.min(1.3, 1 + (nx * lx + nz * lz) * 0.12));
        const hn = h / w.maxH;
        if (h < 3) (r = 228), (g = 214), (b = 160);
        else if (hn < 0.3) (r = 120 - hn * 80), (g = 165 - hn * 60), (b = 70);
        else if (hn < 0.68) (r = 135), (g = 135), (b = 110);
        else if (hn < 0.8) (r = 150), (g = 142), (b = 132);
        else (r = 238), (g = 240), (b = 244);
        // i colori dell'isola (autunno, deserto, fiordi…)
        const k = hn < 0.68 ? L.grass : L.rock;
        r *= shade * k[0];
        g *= shade * k[1];
        b *= shade * k[2];
      }
      const o = (i + j * px) * 4;
      d[o] = r;
      d[o + 1] = g;
      d[o + 2] = b;
      d[o + 3] = 255;
    }
  }
  return d;
}

export class Maps {
  base: HTMLCanvasElement;
  trails = document.createElement("canvas");
  private tctx: CanvasRenderingContext2D;
  private drawn: number[];
  private full = 0;
  private S = 768;

  constructor(private race: Race, private world: World) {
    this.base = relief(world, 384);
    this.trails.width = this.trails.height = this.S;
    this.tctx = this.trails.getContext("2d")!;
    this.drawn = race.streams.map(() => 0);
  }

  private toPx(v: number) {
    return ((v + HALF) / SIZE) * this.S;
  }

  update(dt: number) {
    const c = this.tctx;
    this.full -= dt;
    const redraw = this.full <= 0;
    if (redraw) {
      this.full = 1.5;
      c.clearRect(0, 0, this.S, this.S);
      this.drawn.fill(0);
    }
    c.lineCap = "round";
    c.lineJoin = "round";
    const k = this.S / SIZE;
    for (const s of this.race.streams) {
      if (s.state === "dead" && (redraw || this.drawn[s.id] >= s.n)) continue;
      const from = Math.max(0, this.drawn[s.id] - 1);
      if (s.n - from < 2) continue;
      c.strokeStyle = hex(s.color);
      c.globalAlpha = s.state === "dead" ? 0.35 : 1;
      c.beginPath();
      for (let i = from; i < s.n; i++) {
        const x = this.toPx(s.pts[i * 4]);
        const z = this.toPx(s.pts[i * 4 + 1]);
        if (i === from) c.moveTo(x, z);
        else c.lineTo(x, z);
        c.lineWidth = Math.max(2.4, s.pts[i * 4 + 2] * k * 2.4);
      }
      c.stroke();
      this.drawn[s.id] = s.n;
    }
    c.globalAlpha = 1;
  }

  // minimappa: intorno al giocatore, con la direzione verso l'alto
  drawMini(cv: HTMLCanvasElement, cx: number, cz: number, ang: number, radius: number, focus: number) {
    const ctx = cv.getContext("2d")!;
    const W = cv.width;
    ctx.fillStyle = "#1d6f95";
    ctx.fillRect(0, 0, W, W);
    ctx.save();
    ctx.translate(W / 2, W / 2);
    ctx.rotate(-ang - Math.PI / 2);
    const sc = W / 2 / radius; // px per unità
    ctx.scale(sc, sc);
    ctx.translate(-cx, -cz);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.base, -HALF, -HALF, SIZE, SIZE);
    ctx.drawImage(this.trails, -HALF, -HALF, SIZE, SIZE);
    for (const s of this.race.streams) {
      if (!s.alive) continue;
      const r = (s.id === focus ? 7 : 4.5) / sc;
      ctx.fillStyle = hex(s.color);
      ctx.beginPath();
      ctx.arc(s.x, s.z, r, 0, Math.PI * 2);
      ctx.fill();
      if (s.id === focus) {
        ctx.lineWidth = 2.5 / sc;
        ctx.strokeStyle = "#fff";
        ctx.stroke();
      }
    }
    ctx.restore();
    if (!this.race.streams[focus]?.alive) return;
    // Indica il tratto di percorso meno costoso, anche nelle conche chiuse.
    let best = Infinity;
    let heading = ang;
    for (let i = 0; i < 32; i++) {
      const a = i * Math.PI / 16;
      const cost = this.world.costAt(cx + 18 * Math.cos(a), cz + 18 * Math.sin(a));
      if (cost < best) {
        best = cost;
        heading = a;
      }
    }
    ctx.save();
    ctx.translate(W / 2, W / 2);
    ctx.rotate(heading - ang);
    ctx.translate(0, -W * 0.41);
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(8, 7);
    ctx.lineTo(0, 3);
    ctx.lineTo(-8, 7);
    ctx.closePath();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#123949";
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.restore();
  }

  drawBig(cv: HTMLCanvasElement, focus: number) {
    const ctx = cv.getContext("2d")!;
    const W = cv.width;
    ctx.drawImage(this.base, 0, 0, W, W);
    ctx.drawImage(this.trails, 0, 0, W, W);
    const k = W / SIZE;
    const lead = [...this.race.streams].sort((a, b) => a.rank - b.rank).slice(0, 3);
    ctx.font = "700 12px Rubik, sans-serif";
    ctx.textAlign = "center";
    for (const s of this.race.streams) {
      if (!s.alive && s.id !== focus) continue;
      const x = (s.x + HALF) * k;
      const z = (s.z + HALF) * k;
      ctx.fillStyle = hex(s.color);
      ctx.beginPath();
      ctx.arc(x, z, s.id === focus ? 7 : 4, 0, Math.PI * 2);
      ctx.fill();
      if (s.id === focus || lead.includes(s)) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#fff";
        ctx.stroke();
        const label = s.id === focus ? `${s.name} #${s.rank}` : `#${s.rank} ${s.name}`;
        ctx.fillStyle = "rgba(11,29,42,0.7)";
        const tw = ctx.measureText(label).width + 10;
        ctx.fillRect(x - tw / 2, z - 26, tw, 17);
        ctx.fillStyle = "#fff";
        ctx.fillText(label, x, z - 13);
      }
    }
  }
}

// Cartolina condivisibile stile Strava/Wordle: rilievo dell'isola + traccia del tuo fiume + statistiche.
import { relief } from "./map2d";
import { medalShort, type MedalKind } from "./medals";
import type { Race, Stream } from "./race";
import { HALF, MAPS, SIZE, type World } from "./world";

export type PostcardData = {
  world: World;
  race: Race;
  player: Stream;
  nick: string;
  dateLabel: string;
  medal: MedalKind;
  ghostDeltaText?: string;
  challengeUrl?: string;
  challengeNick?: string | null;
};

const fmtT = (sec: number) => {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(m > 0 ? 4 : 1, "0");
  return m > 0 ? `${m}:${s}` : `${s} s`;
};

const fmtL = (m: number) => {
  const l = Math.round(m * 1e6);
  return l >= 1_000_000 ? `${(l / 1_000_000).toFixed(2).replace(".", ",")}M L` : `${Math.round(l / 1000)}k L`;
};

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function renderPostcard(d: PostcardData): HTMLCanvasElement {
  const W = 1080;
  const H = 1350;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;

  // Sfondo oceano profondo con bagliore turchese in alto
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#0b2436");
  bg.addColorStop(0.55, "#081926");
  bg.addColorStop(1, "#051019");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W * 0.5, 110, 20, W * 0.5, 110, 540);
  glow.addColorStop(0, "rgba(34, 230, 210, 0.22)");
  glow.addColorStop(1, "rgba(34, 230, 210, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 650);

  // Header
  const mapInfo = MAPS.find((m) => m.id === d.world.map);
  const mapName = mapInfo?.name ?? d.world.map;

  ctx.fillStyle = "#22e6d2";
  ctx.font = "900 28px Rubik, system-ui, sans-serif";
  ctx.fillText("PRIMO AL MARE", 64, 86);

  ctx.fillStyle = "rgba(255,255,255,0.68)";
  ctx.font = "700 24px Rubik, system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(d.dateLabel.toUpperCase(), W - 64, 86);
  ctx.textAlign = "left";

  ctx.fillStyle = "#ffffff";
  ctx.font = "900 58px Rubik, system-ui, sans-serif";
  ctx.fillText(mapName, 64, 154);

  if (d.challengeNick) {
    ctx.fillStyle = "#ffd21f";
    ctx.font = "800 24px Rubik, system-ui, sans-serif";
    ctx.fillText(`⚔️ Sfida contro ${d.challengeNick}`, 64, 192);
  }

  // Rilievo isola + fiumi
  const mapSize = 720;
  const mx = (W - mapSize) / 2;
  const my = 216;
  const toX = (x: number) => mx + ((x + HALF) / SIZE) * mapSize;
  const toY = (z: number) => my + ((z + HALF) / SIZE) * mapSize;

  ctx.save();
  roundRect(ctx, mx, my, mapSize, mapSize, 36);
  ctx.clip();
  const base = relief(d.world, 512);
  ctx.drawImage(base, mx, my, mapSize, mapSize);

  // Rivali in trasparenza
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of d.race.streams) {
    if (s.id === d.player.id || s.n < 2) continue;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i < s.n; i++) {
      const px = toX(s.pts[i * 4]);
      const py = toY(s.pts[i * 4 + 1]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  // Il tuo fiume luminoso (alone + nucleo)
  const p = d.player;
  if (p.n >= 2) {
    ctx.strokeStyle = "rgba(34, 230, 210, 0.42)";
    ctx.lineWidth = 18;
    ctx.beginPath();
    for (let i = 0; i < p.n; i++) {
      const px = toX(p.pts[i * 4]);
      const py = toY(p.pts[i * 4 + 1]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.strokeStyle = "#22e6d2";
    ctx.lineWidth = 8;
    ctx.stroke();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // Sorgente (partenza)
    const sx = toX(p.pts[0]);
    const sy = toY(p.pts[1]);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(sx, sy, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#0b1d2a";
    ctx.lineWidth = 4;
    ctx.stroke();

    // Arrivo
    const ex = toX(p.pts[(p.n - 1) * 4]);
    const ey = toY(p.pts[(p.n - 1) * 4 + 1]);
    ctx.fillStyle = p.state === "sea" ? "#ffd21f" : "#ff5fa2";
    ctx.beginPath();
    ctx.arc(ex, ey, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#0b1d2a";
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  ctx.restore();

  // Bordo elegante intorno alla mappa
  roundRect(ctx, mx, my, mapSize, mapSize, 36);
  ctx.strokeStyle = "rgba(34, 230, 210, 0.45)";
  ctx.lineWidth = 4;
  ctx.stroke();

  // Riga risultato principale
  const yMain = 1020;
  ctx.fillStyle = p.state === "sea" ? "#ffd21f" : "#ff9fb0";
  ctx.font = "900 84px Rubik, system-ui, sans-serif";
  const rankTxt = p.state === "sea" ? `#${p.place}` : `#${p.rank}`;
  ctx.fillText(rankTxt, 64, yMain);

  ctx.fillStyle = "#ffffff";
  ctx.font = "900 76px Rubik, system-ui, sans-serif";
  const timeTxt = p.state === "sea" ? fmtT(p.endT) : p.cause === "secco" ? "A SECCO" : "ASSORBITO";
  ctx.fillText(timeTxt, 250, yMain);

  // Pill medaglia
  if (d.medal) {
    const label = medalShort(d.medal);
    ctx.font = "800 30px Rubik, system-ui, sans-serif";
    const tw = ctx.measureText(label).width;
    const pw = tw + 44;
    const px = W - 64 - pw;
    const py = yMain - 54;
    roundRect(ctx, px, py, pw, 58, 29);
    ctx.fillStyle = d.medal === "author" ? "rgba(34, 230, 210, 0.25)" : "rgba(255, 210, 31, 0.2)";
    ctx.fill();
    ctx.strokeStyle = d.medal === "author" ? "#22e6d2" : "#ffd21f";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, px + 22, py + 40);
  }

  // Statistiche in 4 colonne
  const stats: [string, string][] = [
    ["AL MARE", p.state === "sea" ? fmtL(p.m) : "—"],
    ["LAGHI", String(p.stats.lakes)],
    ["TAGLI · ASSORBITI", `${p.stats.cuts} · ${p.stats.absorbed}`],
    ["CASCATE", String(p.stats.cascades)],
  ];
  const cardY = 1070;
  const colW = (W - 128 - 48) / 4;
  stats.forEach(([k, v], i) => {
    const cx = 64 + i * (colW + 16);
    roundRect(ctx, cx, cardY, colW, 120, 20);
    ctx.fillStyle = "rgba(255,255,255,0.07)";
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.58)";
    ctx.font = "800 18px Rubik, system-ui, sans-serif";
    ctx.fillText(k, cx + 20, cardY + 38);
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 36px Rubik, system-ui, sans-serif";
    ctx.fillText(v, cx + 20, cardY + 92);
  });

  // Footer
  ctx.fillStyle = "#22e6d2";
  ctx.font = "800 28px Rubik, system-ui, sans-serif";
  ctx.fillText(d.nick || "Anonimo", 64, 1278);

  if (d.ghostDeltaText) {
    ctx.fillStyle = "rgba(255,255,255,0.78)";
    ctx.font = "700 22px Rubik, system-ui, sans-serif";
    ctx.fillText(d.ghostDeltaText, 64, 1312);
  }

  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.font = "700 24px Rubik, system-ui, sans-serif";
  ctx.fillText("videogiochi.davideghiotto.it/primo-al-mare", W - 64, 1286);
  ctx.textAlign = "left";

  return cv;
}

export function buildShareText(d: PostcardData): string {
  const mapName = MAPS.find((m) => m.id === d.world.map)?.name ?? d.world.map;
  const p = d.player;
  const head = `🌊 Primo al Mare · ${mapName} (${d.dateLabel})`;
  const body =
    p.state === "sea"
      ? `${d.medal ? medalShort(d.medal) + " · " : ""}#${p.place} in ${fmtT(p.endT)} · ${fmtL(p.m)} · ${p.stats.lakes} laghi · ${p.stats.cuts} tagli`
      : `#${p.rank} (${p.cause === "secco" ? "a secco" : "assorbito"}) · ${p.stats.lakes} laghi`;
  const url = d.challengeUrl || "https://videogiochi.davideghiotto.it/primo-al-mare/";
  const cta = d.challengeUrl ? `⚔️ Batti il mio fantasma: ${url}` : url;
  return `${head}\n${body}\n${cta}`;
}

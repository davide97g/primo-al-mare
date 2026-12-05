// Isola del giorno: ogni giorno (ora di Roma) una delle 10 isole con un seme suo, uguale per tutti.
// La usano il menu, la partita veloce online e la classifica (che conta solo questa).
import { MAPS, type MapId } from "./world";

export type Daily = { key: string; label: string; map: MapId; seed: number };

const mix = (n: number) => {
  let x = (n ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
};

export function daily(at = new Date()): Daily {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(at)
    .split("-")
    .map(Number);
  const day = Math.round(Date.UTC(y, m - 1, d) / 864e5);
  // ogni 10 giorni tutte e 10 le isole, in un ordine rimescolato a ogni giro
  const cycle = Math.floor(day / 10);
  const order = MAPS.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = mix(cycle * 31 + i) % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const map = MAPS[order[day % 10]].id;
  const pad = (n: number) => String(n).padStart(2, "0");
  const label = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "long" }).format(at);
  return { key: `${y}${pad(m)}${pad(d)}`, label, map, seed: 2 + (mix(day) % 9000) };
}

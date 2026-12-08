// Medaglie deterministiche (Bronzo, Argento, Oro, Autore) per una pista (mappa, seme, sorgente).
// Simula una discesa pulita di riferimento sullo stesso World (ripristinando laghi e pozzanghere)
// e ricava 4 soglie realistiche e coerenti con la fisica del gioco.
import { Race } from "./race";
import type { World } from "./world";

export type MedalKind = "author" | "gold" | "silver" | "bronze" | null;
export type Medals = { spot: number; author: number; gold: number; silver: number; bronze: number };

const cache = new Map<string, Medals>();

// Sorgente canonica del giorno: la mediana per distanza dal mare, uguale per tutti.
export function dailySpot(world: World): number {
  const order = world.spawns.map((s, i) => [world.costAt(s.x, s.z), i] as const).sort((a, b) => a[0] - b[0]);
  return order[Math.floor(order.length * 0.5)]?.[1] ?? 0;
}

export function placePlayerAtSpot(race: Race, spot: number) {
  const target = race.world.spawns[spot];
  if (!target) return;
  const current = race.streams.find((s) => Math.hypot(s.x - target.x, s.z - target.z) < 0.5);
  if (current && current !== race.player) race.swap(race.player, current);
}

export function computeMedals(world: World, spot = dailySpot(world)): Medals {
  const key = `${world.map}:${world.seed}:${spot}`;
  const hit = cache.get(key);
  if (hit) return hit;

  // Salva stato mutabile del mondo (laghi e pozzanghere) per ripristinarlo al termine.
  const lakesSnap = world.lakes.map((l) => ({ left: l.left, cur: l.cur }));
  const puddlesSnap = world.puddles.map((p) => p.alive);
  let refT = 55;
  try {
    const sim = new Race(world, "REF", world.seed * 31 + spot * 17, 0);
    placePlayerAtSpot(sim, spot);
    const p = sim.player;
    p.player = false;
    p.brain = { skill: 0.96, greed: 0.42, speed: 1, think: 0, lake: -1, lakeT: 0, noise: 0, wob: 0 };
    const dt = 1 / 30;
    while (p.alive && sim.t < 180) {
      sim.step(dt);
      sim.events.length = 0;
    }
    if (p.state === "sea" && p.endT > 6) {
      refT = p.endT;
    } else {
      const sea = sim.streams.filter((s) => s.state === "sea").sort((a, b) => a.endT - b.endT);
      if (sea.length) refT = sea[Math.floor(sea.length / 2)].endT;
    }
  } finally {
    world.lakes.forEach((l, i) => {
      l.left = lakesSnap[i].left;
      l.cur = lakesSnap[i].cur;
    });
    world.puddles.forEach((p, i) => {
      p.alive = puddlesSnap[i];
    });
  }

  const r1 = (v: number) => Math.max(8, Math.round(v * 10) / 10);
  const res: Medals = {
    spot,
    author: r1(refT * 0.88),
    gold: r1(refT * 0.96),
    silver: r1(refT * 1.08),
    bronze: r1(refT * 1.24),
  };
  cache.set(key, res);
  return res;
}

export function medalFor(timeSec: number, m: Medals): MedalKind {
  if (timeSec <= m.author) return "author";
  if (timeSec <= m.gold) return "gold";
  if (timeSec <= m.silver) return "silver";
  if (timeSec <= m.bronze) return "bronze";
  return null;
}

export function nextMedal(timeSec: number, m: Medals): { kind: Exclude<MedalKind, null>; target: number; gap: number } | null {
  if (timeSec > m.bronze) return { kind: "bronze", target: m.bronze, gap: timeSec - m.bronze };
  if (timeSec > m.silver) return { kind: "silver", target: m.silver, gap: timeSec - m.silver };
  if (timeSec > m.gold) return { kind: "gold", target: m.gold, gap: timeSec - m.gold };
  if (timeSec > m.author) return { kind: "author", target: m.author, gap: timeSec - m.author };
  return null;
}

export function medalLabel(k: MedalKind): string {
  switch (k) {
    case "author":
      return "🏆 Medaglia Autore";
    case "gold":
      return "🥇 Oro";
    case "silver":
      return "🥈 Argento";
    case "bronze":
      return "🥉 Bronzo";
    default:
      return "";
  }
}

export function medalShort(k: MedalKind): string {
  switch (k) {
    case "author":
      return "🏆 Autore";
    case "gold":
      return "🥇 Oro";
    case "silver":
      return "🥈 Argento";
    case "bronze":
      return "🥉 Bronzo";
    default:
      return "—";
  }
}

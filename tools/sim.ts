// Gara intera senza grafica: il giocatore va col pilota automatico. bun run sim [mappa] [seme]
import { Race } from "../src/race";
import { MAPS, World, type MapId } from "../src/world";

const maps = process.argv[2] ? [process.argv[2] as MapId] : MAPS.map((m) => m.id);
const seeds = process.argv[3] ? [Number(process.argv[3])] : [1, 2, 3];
for (const map of maps) {
  for (const seed of seeds) {
    const t0 = performance.now();
    const w = new World(map, seed);
    const tGen = performance.now() - t0;
    const r = new Race(w, "TU", seed);
    r.autopilot = !process.env.IDLE; // IDLE=1: il giocatore non tocca niente
    const dt = 1 / 60;
    let stepMs = 0;
    let sum = 0;
    let steps = 0;
    while (r.t < 400 && r.streams.some((s) => s.alive)) {
      const a = performance.now();
      r.step(dt);
      const d = performance.now() - a;
      stepMs = Math.max(stepMs, d);
      sum += d;
      steps++;
    }
    const p = r.player;
    const sea = r.streams.filter((s) => s.state === "sea").sort((a, b) => a.place - b.place);
    const lakeCap = w.lakes.reduce((a, l) => a + l.cap, 0);
    console.log(
      `${map}#${seed} gen ${tGen.toFixed(0)}ms step max ${stepMs.toFixed(1)} avg ${(sum / steps).toFixed(2)}ms | laghi ${w.lakes.length} (acqua ${lakeCap.toFixed(1)}) maxH ${w.maxH.toFixed(0)} partenze ${w.spawns.length} km ${(r.km(p)).toFixed(1)}`,
    );
    const ends = r.streams.map((s) => s.cause ?? s.state);
    const cnt = (k: string) => ends.filter((e) => e === k).length;
    console.log(
      `  primo ${sea[0]?.name} a ${sea[0]?.endT.toFixed(0)}s, ultimo al mare ${sea.at(-1)?.endT.toFixed(0)}s | mare ${cnt("sea")} secchi ${cnt("secco")} assorbiti ${cnt("assorbito")} | TU: ${p.state} ${p.cause ?? ""} #${p.rank} t ${p.endT.toFixed(0)} m ${p.m.toFixed(2)} laghi ${p.stats.lakes} tagli ${p.stats.cuts}`,
    );
    const top = sea.slice(0, 3).map((s) => `${s.name} m${s.m.toFixed(2)} sk${s.brain.skill.toFixed(2)} L${s.stats.lakes}`);
    console.log("  podio:", top.join(" | "), `| dist vincitore ${sea[0]?.dist.toFixed(0)} costo partenza ${w.costAt(w.spawns[0].x, w.spawns[0].z).toFixed(0)} landCost ${w.landCost.toFixed(0)}`);
  }
}

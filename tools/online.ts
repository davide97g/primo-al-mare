// Prova del server online senza browser: due client finti, stanza con codice, via, stati ed eventi.
//   bun run server   (in un altro terminale)   poi   bun run online
const URL = process.env.SERVER || "ws://localhost:8799/mare/ws";
const uuid = () => crypto.randomUUID();
type C = { ws: WebSocket; msgs: any[]; snaps: number; lastT: number; snap?: DataView };
function client(nick: string): Promise<C> {
  return new Promise((res) => {
    const ws = new WebSocket(URL);
    ws.binaryType = "arraybuffer";
    const c: C = { ws, msgs: [], snaps: 0, lastT: -99 };
    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        c.snaps++;
        c.snap = new DataView(e.data);
        c.lastT = c.snap.getFloat32(1, true);
      } else c.msgs.push(JSON.parse(e.data as string));
    };
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: "hello", proto: 2, id: uuid(), nick }));
      res(c);
    };
  });
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const send = (c: C, m: unknown) => c.ws.send(JSON.stringify(m));
const last = (c: C, t: string) => [...c.msgs].reverse().find((m) => m.t === t);

const a = await client("Anna");
const b = await client("Bruno");
send(a, { t: "create", map: "laghi", seed: 7 });
await wait(200);
const code = last(a, "room").code;
console.log("stanza", code);
send(b, { t: "join", code });
await wait(200);
console.log("giocatori", last(a, "room").players.map((p: any) => p.nick).join(", "), "· host è A:", last(a, "room").host === last(a, "room").you);
send(b, { t: "start" }); // non è l'host: non deve partire
await wait(200);
console.log("B non può dare il via:", !last(b, "go"));
send(a, { t: "start" });
await wait(1500);
const go = last(b, "go");
console.log("go:", go.map, go.seed, "nomi", go.names.join(","), "B è", go.you, "pre", go.pre);
// scelta del punto: B si mette al posto di un bot (prima del via)
const at = (dv: DataView, i: number) => [dv.getInt16(5 + i * 9, true) / 10, dv.getInt16(5 + i * 9 + 2, true) / 10];
const n = (b.snap!.byteLength - 5) / 9;
if (n !== 10 || last(a, "room").max !== 10) throw new Error("Capienza inattesa");
const humans = [...Array(n).keys()].filter((i) => b.snap!.getUint8(5 + i * 9 + 8) & 64);
const bot = [...Array(n).keys()].find((i) => !humans.includes(i))!;
const target = at(b.snap!, bot);
send(b, { t: "spot", id: bot });
send(a, { t: "spot", id: humans[1] }); // un'altra persona: rifiutato
await wait(400);
const moved = humans.filter((i) => { const p = at(b.snap!, i); return Math.hypot(p[0] - target[0], p[1] - target[1]) < 1; });
console.log("spot: un umano ora è dove stava il bot", moved.length === 1, "· tempo", b.lastT.toFixed(1));
const t0 = Date.now();
while (Date.now() - t0 < 16000) {
  send(b, { t: "in", s: Math.sin(Date.now() / 700), b: 0 });
  await wait(50);
}
const evs = a.msgs.filter((m) => m.t === "ev").flatMap((m) => m.e);
const kinds: Record<string, number> = {};
for (const e of evs) kinds[e.t] = (kinds[e.t] || 0) + 1;
console.log("stati ricevuti A", a.snaps, "B", b.snaps, "tempo gara", a.lastT.toFixed(1), "eventi", JSON.stringify(kinds));
console.log("me B:", JSON.stringify(last(b, "me")?.st));
a.ws.close(); // A esce: il suo torrente passa a un bot
await wait(1000);
console.log("B riceve ancora:", b.snaps);
b.ws.close();
const h = await (await fetch(URL.replace(/^ws/, "http").replace("/ws", "/health"))).json();
await wait(300);
console.log("health", JSON.stringify(h));
process.exit(0);

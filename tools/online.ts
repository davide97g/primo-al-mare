// Prova del server online senza browser: due client finti, stanza con codice, via, stati ed eventi.
//   bun run server   (in un altro terminale)   poi   bun run online
const URL = process.env.SERVER || "ws://localhost:8799/mare/ws";
const uuid = () => crypto.randomUUID();
type C = { ws: WebSocket; msgs: any[]; snaps: number; lastT: number };
function client(nick: string): Promise<C> {
  return new Promise((res) => {
    const ws = new WebSocket(URL);
    ws.binaryType = "arraybuffer";
    const c: C = { ws, msgs: [], snaps: 0, lastT: -99 };
    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        c.snaps++;
        c.lastT = new DataView(e.data).getFloat32(1, true);
      } else c.msgs.push(JSON.parse(e.data as string));
    };
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: "hello", proto: 1, id: uuid(), nick }));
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
const h = await (await fetch(URL.replace("ws://", "http://").replace("/ws", "/health"))).json();
await wait(300);
console.log("health", JSON.stringify(h));
process.exit(0);

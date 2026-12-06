// Due giocatori veri nella stessa stanza, in Chromium headless (niente finestre, niente audio): screenshot in shots/.
//   bun run server   poi   bun run build && bun tools/online-shot.ts
import { chromium } from "playwright";
import { spawn } from "node:child_process";

const root = new URL("..", import.meta.url).pathname;
const PORT = 5414;
const srv = spawn("bunx", ["serve", "dist", "-l", String(PORT)], { cwd: root, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const glob = new Bun.Glob("chromium_headless_shell-*/*/chrome-headless-shell");
const cache = `${process.env.HOME}/Library/Caches/ms-playwright`;
const shells = (await Array.fromAsync(glob.scan({ cwd: cache }))).sort();
const executablePath = process.env.PW_CHROME || (shells.length ? `${cache}/${shells.at(-1)}` : undefined);
const browser = await chromium.launch({ headless: true, executablePath, args: ["--mute-audio", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const errs: string[] = [];
const page = async (q: string, w = 1280, h = 720) => {
  const mobile = w < 900;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: mobile ? 2 : 1, hasTouch: mobile, isMobile: mobile });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errs.push(String(e)));
  p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  await p.goto(`http://localhost:${PORT}/${q}`);
  await p.waitForTimeout(1500);
  return p;
};
const A = await page("?mute");
await A.fill("#name", "Anna");
await A.click("#create");
await A.waitForTimeout(800);
const code = (await A.textContent("#lobTitle"))!.replace("Stanza", "").trim();
console.log("stanza", code);
await A.screenshot({ path: `${root}shots/on-lobby.png` });
const B = await page(`?mute&touch&stanza=${code}`, 390, 844);
await B.waitForTimeout(800);
await A.waitForTimeout(300);
console.log("A vede:", await A.textContent("#lobPlayers"));
await A.click("#lobStart");
await A.waitForTimeout(5000);
await A.screenshot({ path: `${root}shots/on-pick.png` });
// B sceglie un altro punto toccando l'isola: A lo vede spostarsi
const vb = B.viewportSize()!;
await B.mouse.click(vb.width * 0.3, vb.height * 0.6);
await A.waitForTimeout(1500);
await A.screenshot({ path: `${root}shots/on-pick2.png` });
await A.waitForTimeout(6200);
await A.screenshot({ path: `${root}shots/on-fall.png` });
await A.waitForTimeout(4500);
await A.screenshot({ path: `${root}shots/on-race-a.png` });
await B.screenshot({ path: `${root}shots/on-race-b.png` });
await A.keyboard.down("ArrowLeft");
await A.waitForTimeout(1500);
await A.keyboard.up("ArrowLeft");
await A.keyboard.down(" ");
await A.waitForTimeout(1000);
await A.keyboard.up(" ");
await A.waitForTimeout(6000);
await A.screenshot({ path: `${root}shots/on-race-a2.png` });
const info = await A.evaluate(() => {
  const g = (window as any).game;
  const r = g.race;
  return { st: g.st, t: r.t.toFixed(1), me: r.meId, humans: r.humanIds, rank: r.player.rank, m: r.player.m.toFixed(3), alive: r.streams.filter((s: any) => s.alive).length };
});
console.log("A:", JSON.stringify(info));
console.log("errori:", errs.length ? errs.slice(0, 8).join("\n") : "nessuno");
await browser.close();
srv.kill();

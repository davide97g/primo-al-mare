// Screenshot in Chromium headless (nessuna finestra, niente audio), in shots/.
//   bun run shot [scena...]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const only = process.argv.slice(2);
const PORT = 5412;
mkdirSync(`${root}shots`, { recursive: true });
const srv = spawn("bunx", ["serve", "dist", "-l", String(PORT)], { cwd: root, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const glob = new Bun.Glob("chromium_headless_shell-*/*/chrome-headless-shell");
const cache = `${process.env.HOME}/Library/Caches/ms-playwright`;
const shells = (await Array.fromAsync(glob.scan({ cwd: cache }))).sort();
const executablePath = process.env.PW_CHROME || (shells.length ? `${cache}/${shells.at(-1)}` : undefined);
const browser = await chromium.launch({ headless: true, executablePath, args: ["--mute-audio", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const errs: string[] = [];
const M = process.env.MAP ? `&map=${process.env.MAP}` : "";
const scenes: Record<string, { q: string; wait?: number; w?: number; h?: number }> = {
  menu: { q: "?mute", wait: 1500 },
  menuphone: { q: "?mute&touch", wait: 2500, w: 390, h: 844 },
  intro: { q: "?mute&intro", wait: 1800 },
  intronp: { q: "?mute&intro&nopost", wait: 1800 },
  intronb: { q: "?mute&intro&nobloom", wait: 1800 },
  dive: { q: "?mute&intro", wait: 5600 },
  start: { q: "?mute&play&bot", wait: 6500 },
  race: { q: "?mute&bot&t=14", wait: 2500 },
  late: { q: "?mute&bot&t=30", wait: 2500 },
  phone: { q: "?mute&bot&t=12&touch", wait: 2000, w: 390, h: 844 },
  top: { q: "?mute&bot&t=35&cam=0,1500,900,0,0,0", wait: 1500 },
  end: { q: "?mute&bot&t=80", wait: 3500 },
  bigmap: { q: "?mute&bot&t=25", wait: 1500 },
};
for (const [name, s] of Object.entries(scenes)) {
  if (only.length && !only.includes(name)) continue;
  const mobile = (s.w ?? 1280) < 900;
  const ctx = await browser.newContext({ viewport: { width: s.w ?? 1280, height: s.h ?? 720 }, deviceScaleFactor: mobile ? 2 : 1, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errs.push(`${name}: ${m.text()}`));
  page.on("pageerror", (e) => errs.push(`${name}: ${e.message}`));
  const t0 = Date.now();
  await page.goto(`http://localhost:${PORT}/${s.q}${M}`);
  await page.waitForFunction(() => (window as any).game, null, { timeout: 90000 });
  console.log(name, "pronto in", ((Date.now() - t0) / 1000).toFixed(1), "s");
  await page.waitForTimeout(s.wait ?? 2000);
  if (name === "bigmap") { await page.keyboard.press("m"); await page.waitForTimeout(400); }
  if (process.env.FPS) {
    console.log("  ", await page.evaluate(() => new Promise<string>((res) => { const g: number[] = []; let l = performance.now(); const t0 = l; const tick = () => { const n = performance.now(); g.push(n - l); l = n; if (n - t0 < 2000) requestAnimationFrame(tick); else { g.sort((a, b) => a - b); const ri = (window as any).game.renderer.info.render; res(`frame mediana ${g[g.length >> 1].toFixed(1)} p95 ${g[Math.floor(g.length * 0.95)].toFixed(1)} calls ${ri.calls} tris ${(ri.triangles / 1e6).toFixed(2)}M`); } }; requestAnimationFrame(tick); })));
  }
  await page.screenshot({ path: `${root}shots/${name}.png` });
  console.log("shot", name);
  await ctx.close();
}
await browser.close();
srv.kill();
if (errs.length) console.log("ERRORI:\n" + errs.join("\n"));

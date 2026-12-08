// Primo al Mare: battle royale di torrenti. Menu, intro dall'alto, gara, telecamera, HUD, comandi.
import * as THREE from "three";
import { ambience, isMuted, music, setIntensity, sfx, toggleMute, unlock } from "./audio";
import { Fx } from "./fx";
import { Vegetation } from "./vegetation";
import { Maps, relief } from "./map2d";
import { EAT, PLAYER_COLOR, RATIO, Race, Stream } from "./race";
import { StreamView } from "./streams";
import { FOG, buildScenery, type Scenery } from "./terrain";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { MAPS, World, type MapId } from "./world";
import { Net, type Go, type RoomView } from "./net";
import { GAME, board as fetchBoard, fmtTime, player as vgPlayer, setNick, shownName, submit } from "./scores";
import { daily } from "./daily";
import { Drop, FALL } from "./drop";
import { RiverGhosts, duration as ghostDuration, fetchChallenge, type ChallengeGhost } from "./ghosts";
import { computeMedals, dailySpot, medalFor, medalLabel, medalShort, nextMedal, placePlayerAtSpot, type Medals } from "./medals";
import { buildShareText, renderPostcard, type PostcardData } from "./card";

const Q = new URLSearchParams(location.search);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const hasPad = matchMedia("(pointer: coarse)").matches || Q.has("touch");
const lite = hasPad || Q.has("lite");
if (hasPad) document.body.classList.add("has-pad");
if (Q.has("cover")) document.body.classList.add("cover"); // foto per copertine: niente interfaccia
const fmtL = (m: number) => Math.round(m * 1e6).toLocaleString("it-IT");

// ---------- three ----------
const canvas = $<HTMLCanvasElement>("c");
const usePost = !lite && !Q.has("nopost");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !usePost && (!lite || devicePixelRatio < 2), powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, lite ? 1.6 : 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = !lite && !Q.has("noshadow");
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(FOG, 250, 1500);
scene.background = FOG;
const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 9000);

// post: bloom leggero, gradazione, vignetta, scia di velocità con l'ondata
let composer: EffectComposer | null = null;
let bloom: UnrealBloomPass | null = null;
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uBlur: { value: 0 }, uTime: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uBlur; varying vec2 vUv;
    void main(){
      vec2 c = vUv - vec2(0.5, 0.45);
      vec4 col = texture2D(tDiffuse, vUv);
      if (uBlur > 0.001) {
        vec4 acc = col;
        for (int i = 1; i < 8; i++) acc += texture2D(tDiffuse, vUv - c * float(i) * 0.012 * uBlur);
        col = mix(col, acc / 8.0, smoothstep(0.08, 0.45, length(c)));
      }
      float l = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
      col.rgb = mix(vec3(l), col.rgb, 1.12);
      col.rgb *= 1.0 - smoothstep(0.45, 0.95, length(c * vec2(1.1, 1.0))) * 0.35;
      gl_FragColor = col;
    }`,
});
if (usePost) {
  const rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 4 });
  composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  bloom = new UnrealBloomPass(new THREE.Vector2(16, 16), 0.32, 0.55, 0.92);
  // niente NaN/infiniti nel bloom (altrimenti si allargano in quadrati neri)
  composer.addPass(new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv);
      if (!(c.r >= 0.0)) c.r = 0.0; if (!(c.g >= 0.0)) c.g = 0.0; if (!(c.b >= 0.0)) c.b = 0.0; c.rgb = min(c.rgb, vec3(40.0)); c.a = 1.0; gl_FragColor = c; }`,
  }));
  if (!Q.has("nobloom")) composer.addPass(bloom);
  composer.addPass(grade);
  composer.addPass(new OutputPass());
}

function resize() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  composer?.setPixelRatio(renderer.getPixelRatio());
  composer?.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  view?.setPixelScale(h * renderer.getPixelRatio());
}
addEventListener("resize", resize);

// ---------- stato ----------
type St = "menu" | "intro" | "count" | "play" | "end" | "watch";
let st: St = "menu";
// si parte dall'isola del giorno (l'unica che conta per la classifica); le altre sono allenamento
let today = daily();
let mapId: MapId = (Q.get("map") as MapId) || today.map;
let seed = Number(Q.get("seed") ?? (Q.has("map") ? (localStorage.getItem("pam-seed-" + mapId) ?? 1) : today.seed));
let dailyRun: string | null = null; // la gara in corso è sull'isola del giorno: chiave AAAAMMGG
const isToday = (m: MapId, s: number) => m === today.map && s === today.seed;
let ghosts: RiverGhosts | null = null;
let activeChallenge: ChallengeGhost | null = null;
let curMedals: Medals | null = null;
let worldLakesSnap: { left: number; cur: number }[] = [];
let baseFogMats = 0;
let lastCardCanvas: HTMLCanvasElement | null = null;
let lastCardData: PostcardData | null = null;
let splitT = 0;
let world: World;
let race: Race;
let scenery: Scenery;
let view: StreamView;
let maps: Maps;
let veg: Vegetation;
let fx: Fx;
let drop: Drop;
let timeScale = 1;
let slowT = 0;
let slowTo = 1;
let lastRank = 0;
let wasBoost = false;
let lakeRingT = 0;
let fresh = false; // la gara costruita non è ancora partita
let stT = 0; // tempo nello stato
let clock = 0;
let acc = 0;
let paused = false;
let focus = 0;
let steerKey = 0;
let steerTouch = 0;
let boostKey = false;
let boostTouch = false;
let shake = 0;
let endShown = false;
let orbitA = 0;
let roll = 0;
let online: Go | null = null; // gara online in corso (null: offline o menu)
const net = new Net();
const name = () => (($<HTMLInputElement>("name").value || "TU").trim().slice(0, 14) || "TU");

function build(go: Go | null = null) {
  ghosts?.dispose();
  ghosts = null;
  online = go;
  if (scenery) {
    scene.remove(scenery.group, view.group, veg.group, fx.group, drop.group);
    for (const g of [scenery.group, view.group, veg.group, fx.group, drop.group]) disposeGroup(g);
  }
  world = go ? new World(go.map, go.seed) : new World(mapId, seed);
  worldLakesSnap = world.lakes.map((l) => ({ left: l.left, cur: l.cur }));
  today = daily();
  dailyRun = isToday(world.map, world.seed) ? today.key : null;
  race = go ? new Race(world, go.names, go.raceSeed, go.you) : new Race(world, name(), seed * 7 + Math.floor(Math.random() * 1000));
  race.autopilot = Q.has("bot");
  if (!go) {
    const fixedSpot =
      activeChallenge && activeChallenge.replay.map === world.map && activeChallenge.replay.seed === world.seed
        ? activeChallenge.replay.spot
        : dailyRun
          ? dailySpot(world)
          : null;
    if (fixedSpot !== null) placePlayerAtSpot(race, fixedSpot);
  }
  const curSpot = (() => {
    let idx = 0, best = Infinity;
    world.spawns.forEach((s, i) => {
      const d = Math.hypot(s.x - race.player.x, s.z - race.player.z);
      if (d < best) { best = d; idx = i; }
    });
    return idx;
  })();
  curMedals = computeMedals(world, dailyRun ? dailySpot(world) : curSpot);
  scenery = buildScenery(world, race, { shadows: renderer.shadowMap.enabled, lite });
  baseFogMats = scenery.fogMats.length;
  view = new StreamView(race, world, scenery.fogMats);
  maps = new Maps(race, world);
  veg = new Vegetation(world, { lite, shadows: renderer.shadowMap.enabled });
  fx = new Fx(world);
  if (Q.has("debug")) Object.assign(window, { pam: { world, race, camera, scene, scenery, view, fx, veg, get drop() { return drop; } } });
  scenery.fogMats.push(...fx.fogMats);
  fx.onFish = (x, z, big) => {
    const [pan, vol] = where(x, z);
    if (vol > 0.05) sfx.fish(pan, vol * (big ? 0.45 : 0.3));
  };
  drop = new Drop(race);
  scene.add(scenery.group, view.group, veg.group, fx.group, drop.group);
  veg.update(0, camera.position, true);
  timeScale = 1;
  slowT = 0;
  lastRank = 0;
  focus = race.player.id;
  camInit = false;
  fresh = true;
  endShown = false;
  resize();
  (window as any).game = { race, world, camera, renderer, scene, view, setState, get st() { return st; } };
}

function disposeGroup(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else mat?.dispose();
  });
}

function setState(s: St) {
  if (s === "play" && !ghosts && !race.autopilot && !Q.has("bot") && !Q.has("t")) {
    ghosts = new RiverGhosts(race, $<HTMLInputElement>("ghostMode").checked, activeChallenge);
    scene.add(ghosts.group);
    curMedals = computeMedals(world, ghosts.track.spot);
  }
  st = s;
  stT = 0;
  $("menu").hidden = s !== "menu";
  $("end").hidden = s !== "end";
  $("hud").hidden = s === "menu" || s === "end";
  $("count").hidden = s !== "count";
  $("pick").hidden = s !== "intro";
  $("spots").hidden = s !== "intro";
  if (scenery) scenery.noClouds = s === "intro"; // dall'alto le nuvole coprirebbero i punti
  if (drop && s !== "count" && s !== "play") {
    drop.stop();
    for (const x of race.streams) view.release(x.id);
  }
  if (s !== "intro") caption("");
  if (s === "count") fresh = false;
  if (s === "menu") race.autopilot = true; // gara dimostrativa sotto al menu
  music(s !== "menu");
  document.body.dataset.st = s;
  resize(); // nel menu e nel finale la scena occupa anche lo spazio della barra dei comandi
}

// ---------- menu ----------
function menu() {
  today = daily();
  const box = $("maps");
  box.innerHTML = "";
  const tm = MAPS.find((m) => m.id === today.map)!;
  const day = document.createElement("button");
  day.className = "map day";
  day.dataset.key = "day";
  const dayM = isToday(world.map, world.seed) && curMedals ? curMedals : null;
  const medalsHtml = dayM
    ? `<div class="medals-row"><span>🏆 ${dayM.author.toFixed(1)}s</span><span>🥇 ${dayM.gold.toFixed(1)}s</span><span>🥈 ${dayM.silver.toFixed(1)}s</span><span>🥉 ${dayM.bronze.toFixed(1)}s</span></div>`
    : "";
  day.innerHTML = `<canvas width="200" height="200"></canvas><div><i>Isola del giorno · ${today.label}</i><b>${tm.name}</b><span>${tm.desc}</span><small>Sorgente unica · classifica a tempo</small>${medalsHtml}</div>`;
  box.appendChild(day);
  const strip = document.createElement("div");
  strip.className = "strip";
  strip.innerHTML = `<p>Allenamento</p>`;
  const row = document.createElement("div");
  for (const m of MAPS) {
    const b = document.createElement("button");
    b.className = "map";
    b.dataset.key = m.id;
    b.title = m.desc;
    b.innerHTML = `<canvas width="200" height="200"></canvas><b>${m.name}</b>`;
    row.appendChild(b);
  }
  strip.appendChild(row);
  box.appendChild(strip);
  for (const b of box.querySelectorAll<HTMLButtonElement>(".map")) {
    b.onclick = () => pickMap(b.dataset.key!);
    b.onmouseenter = () => sfx.hover();
  }
  markSel();
  thumbs();
}
const selKey = () => (isToday(mapId, seed) ? "day" : mapId);
function markSel() {
  const k = selKey();
  document.querySelectorAll<HTMLElement>("#maps .map").forEach((x) => x.classList.toggle("sel", x.dataset.key === k));
  $("reroll").hidden = k === "day";
  document.querySelector<HTMLElement>("#maps .sel:not(.day)")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function pickMap(key: string) {
  if (key === selKey()) return;
  if (key === "day") {
    mapId = today.map;
    seed = today.seed;
  } else {
    mapId = key as MapId;
    seed = Number(localStorage.getItem("pam-seed-" + mapId) ?? 1);
    if (isToday(mapId, seed)) seed++;
  }
  if (net.room && !net.room.pub && net.room.host === net.room.you) net.send({ t: "map", map: mapId, seed });
  markSel();
  sfx.ui();
  loading(() => {
    build();
    race.autopilot = true;
  });
}
// miniature: quelle già pronte (public/maps, seme 1); le isole rimescolate e quella del giorno si disegnano qui
function thumbs() {
  const draw = (c: HTMLCanvasElement | null, m: MapId, s: number, delay: number) => {
    if (!c) return;
    const g = c.getContext("2d")!;
    if (s === 1) {
      const img = new Image();
      img.onload = () => g.drawImage(img, 0, 0, c.width, c.height);
      img.src = `maps/${m}.png`;
      return;
    }
    setTimeout(() => {
      const w = world && world.map === m && world.seed === s ? world : new World(m, s);
      g.drawImage(relief(w, c.width), 0, 0);
    }, delay);
  };
  draw(document.querySelector("#maps .day canvas"), today.map, today.seed, 40);
  MAPS.forEach((m, i) => draw(document.querySelector(`#maps [data-key="${m.id}"] canvas`), m.id, Number(localStorage.getItem("pam-seed-" + m.id) ?? 1), 120 + i * 40));
}
// passaggio fra le schermate: un velo d'acqua scende, si ricostruisce sotto, poi si scopre
function loading(fn: () => void) {
  const L = $("loading");
  L.hidden = false;
  L.classList.remove("out");
  void L.offsetWidth;
  L.classList.add("in");
  sfx.whooshIntro();
  setTimeout(() => {
    fn();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      L.classList.remove("in");
      L.classList.add("out");
      setTimeout(() => (L.hidden = true), 700);
    }));
  }, 420);
}
function renderChallengeBanner() {
  const banner = $("challengeBanner");
  if (!activeChallenge) {
    banner.hidden = true;
    return;
  }
  const mn = MAPS.find((m) => m.id === activeChallenge!.replay.map)?.name ?? activeChallenge.replay.map;
  const sec = (ghostDuration(activeChallenge.replay) / 1000).toFixed(2);
  $("challengeText").innerHTML = `⚔️ Sfida di <b>${esc(activeChallenge.nick || "Rivale")}</b> · ${sec} s su ${esc(mn)}`;
  banner.hidden = false;
}
$("clearChallenge").onclick = () => {
  activeChallenge = null;
  renderChallengeBanner();
  const u = new URL(location.href);
  u.searchParams.delete("sfida");
  history.replaceState(null, "", u.pathname + u.search);
  sfx.ui();
};

// riavvio istantaneo (<50 ms): riusa isola, vegetazione e shader senza ricaricare
function quickRestart(forceSpot?: number) {
  if (online || !world) return;
  const keepSpot =
    forceSpot !== undefined
      ? forceSpot
      : activeChallenge && activeChallenge.replay.map === world.map && activeChallenge.replay.seed === world.seed
        ? activeChallenge.replay.spot
        : dailyRun
          ? dailySpot(world)
          : ghosts?.track.spot;
  for (let i = 0; i < world.lakes.length; i++) {
    const snap = worldLakesSnap[i];
    if (snap) {
      world.lakes[i].left = snap.left;
      world.lakes[i].cur = snap.cur;
    }
  }
  for (const p of world.puddles) p.alive = true;
  scenery.resetPuddles();
  scenery.syncLakes();
  if (view) {
    scene.remove(view.group);
    disposeGroup(view.group);
  }
  if (fx) {
    scene.remove(fx.group);
    disposeGroup(fx.group);
  }
  if (drop) {
    scene.remove(drop.group);
    disposeGroup(drop.group);
  }
  if (ghosts) {
    scene.remove(ghosts.group);
    ghosts.dispose();
    ghosts = null;
  }
  scenery.fogMats.length = baseFogMats;
  race = new Race(world, name(), seed * 7 + Math.floor(Math.random() * 1000));
  race.autopilot = Q.has("bot");
  if (keepSpot !== undefined) placePlayerAtSpot(race, keepSpot);
  curMedals = computeMedals(world, keepSpot ?? dailySpot(world));
  scenery.wet.reset(race);
  view = new StreamView(race, world, scenery.fogMats);
  maps = new Maps(race, world);
  fx = new Fx(world);
  scenery.fogMats.push(...fx.fogMats);
  fx.onFish = (x, z, big) => {
    const [pan, vol] = where(x, z);
    if (vol > 0.05) sfx.fish(pan, vol * (big ? 0.45 : 0.3));
  };
  drop = new Drop(race);
  scene.add(view.group, fx.group, drop.group);
  focus = race.meId;
  acc = 0;
  outT = -1;
  endShown = false;
  lastRank = 0;
  paused = false;
  wasBoost = false;
  camInit = false;
  slowT = 0;
  timeScale = 1;
  splitT = 0;
  drinkAcc = 0;
  drinkT = 0;
  $("split").className = "";
  $("sprint").hidden = true;
  $("surgeTag").className = "";
  $("surgeTag").textContent = "";
  $("km").classList.remove("hot");
  $("feed").innerHTML = "";
  $("toasts").innerHTML = "";
  $("pick").hidden = true;
  $("spots").hidden = true;
  caption("");
  sfx.ui();
  setState("play");
  (window as any).game = { race, world, camera, renderer, scene, view, setState, get st() { return st; } };
}

$("play").onclick = () => {
  unlock();
  saveName();
  if (net.room) leaveLobby();
  sfx.ui();
  const isFixed =
    Boolean(activeChallenge && activeChallenge.replay.map === mapId && activeChallenge.replay.seed === seed) ||
    isToday(mapId, seed);
  loading(() => {
    build();
    if (isFixed) startCount();
    else startIntro();
  });
};
$("reroll").onclick = () => {
  seed = Math.floor(Math.random() * 9000) + 2;
  localStorage.setItem("pam-seed-" + mapId, String(seed));
  if (net.room && !net.room.pub && net.room.host === net.room.you) net.send({ t: "map", map: mapId, seed });
  sfx.ui();
  loading(() => {
    build();
    race.autopilot = true;
    thumbs();
  });
};
$<HTMLInputElement>("name").value = localStorage.getItem("pam-name") ?? vgPlayer().nick ?? "";
function saveName() {
  localStorage.setItem("pam-name", name());
  if ($<HTMLInputElement>("name").value.trim()) setNick(name());
}
$("again").onclick = () => {
  unlock();
  if (online) {
    // ancora online: si torna al menu (gara dimostrativa) e si cerca subito un'altra partita
    loading(() => {
      build();
      setState("menu");
      menu();
      goOnline({ t: "quick" });
    });
    return;
  }
  quickRestart();
};
$("toMenu").onclick = () => {
  if (online) net.send({ t: "leave" });
  loading(() => {
    build();
    setState("menu");
    menu();
  });
};

// ---------- online: sala d'attesa ----------
let roomAt = 0;
function goOnline(m: unknown) {
  unlock();
  saveName();
  sfx.ui();
  // agli altri va il nick vero (vuoto: "anonimo"), mai il "TU" di comodo
  const nick = $<HTMLInputElement>("name").value.trim().slice(0, 14);
  net.connect(nick);
  net.send({ t: "nick", nick });
  net.send(m);
  $("lobby").hidden = false;
  $("lobTitle").textContent = "Collegamento…";
  $("lobInfo").textContent = "";
  $("lobPlayers").innerHTML = "";
}
function leaveLobby() {
  net.send({ t: "leave" });
  net.room = null;
  $("lobby").hidden = true;
}
$("quick").onclick = () => goOnline({ t: "quick" });
$("create").onclick = () => goOnline({ t: "create", map: mapId, seed });
$("joinBtn").onclick = () => {
  const c = $<HTMLInputElement>("code").value.trim().toUpperCase();
  if (c.length === 4) goOnline({ t: "join", code: c });
};
$("lobLeave").onclick = () => {
  sfx.ui();
  leaveLobby();
};
$("lobStart").onclick = () => {
  sfx.ui();
  net.send({ t: "start" });
};
$("lobCopy").onclick = () => {
  const r = net.room;
  if (!r?.code) return;
  navigator.clipboard?.writeText(`${location.origin}${location.pathname}?stanza=${r.code}`).catch(() => {});
  $("lobCopy").textContent = "Copiato!";
  setTimeout(() => ($("lobCopy").textContent = "Copia link"), 1500);
};
let lastPlayers = 0;
net.onRoom = (r: RoomView) => {
  roomAt = performance.now();
  $("lobby").hidden = false;
  $("lobby").dataset.pub = r.pub ? "1" : "0";
  const mapName = MAPS.find((m) => m.id === r.map)?.name ?? "";
  $("lobTitle").innerHTML = r.pub ? "Partita veloce" : `Stanza <em>${r.code}</em>`;
  const me = r.you;
  $("lobPlayers").innerHTML =
    r.players.map((p) => `<i class="${p.pid === me ? "me" : ""}">${esc(p.nick || "anonimo")}${p.pid === r.host && !r.pub ? " ★" : ""}</i>`).join("") +
    `<i class="bot">+ ${r.max - r.players.length} bot</i>`;
  if (r.players.length > lastPlayers && lastPlayers > 0) sfx.rank(true);
  lastPlayers = r.players.length;
  $("lobStart").hidden = r.pub ? r.players.length > 1 : r.host !== me;
  $("lobStart").textContent = r.pub ? "Parti subito" : "Via!";
  $("lobCopy").hidden = r.pub;
  lobbyInfo();
  if (!r.pub && mapId !== r.map && r.host !== me) {
    // l'isola la sceglie l'host
    mapId = r.map;
    seed = r.seed;
    markSel();
  }
  $("lobInfo").dataset.map = mapName;
};
function lobbyInfo() {
  const r = net.room;
  if (!r) return;
  const map = $("lobInfo").dataset.map ?? "";
  if (r.pub) {
    const left = Math.max(0, Math.ceil(((r.startIn ?? 0) - (performance.now() - roomAt)) / 1000));
    $("lobInfo").textContent = `${map} · ${r.players.length}/${r.max} persone · si parte tra ${left} s`;
  } else $("lobInfo").textContent = `${map} · ${r.host === r.you ? "scegli l'isola e dai il via" : "aspetta il via dell'host"}`;
}
net.onOver = () => {
  if (online && (st === "play" || st === "count" || st === "intro") && !endShown) outT = 1;
};
net.onGo = (g: Go) => {
  lostNet = false;
  $("lobby").hidden = true;
  sfx.ui();
  loading(() => {
    build(g);
    startIntro();
  });
};
let lostNet = false;
net.onErr = (msg: string) => {
  if (online && st !== "menu") {
    feed(`<em>${esc(msg)}</em>`);
    // a metà gara: si chiude con la schermata finale, non con una gara congelata
    if (st !== "end" && st !== "watch" && !endShown) {
      lostNet = true;
      caption(esc(msg), true, 2);
      outT = 1.6;
    }
  } else {
    $("lobby").hidden = false;
    $("lobTitle").textContent = "Online";
    $("lobInfo").textContent = msg;
  }
};
$("watch").onclick = () => {
  sfx.ui();
  setState("watch");
};
document.querySelectorAll<HTMLElement>(".btn").forEach((b) => b.addEventListener("mouseenter", () => sfx.hover()));
$("mute").onclick = () => {
  unlock();
  $("mute").textContent = toggleMute() ? "♪ OFF" : "♪ ON";
};
$("mute").textContent = isMuted() ? "♪ OFF" : "♪ ON";

// ---------- partenza: si sceglie dove cadere, poi tutti piovono dal cielo ----------
// "intro" = scelta del punto (tutti fermi in cielo, vista dall'alto); "count" = la caduta con il conto alla rovescia.
const PICK = 10; // secondi per scegliere (offline; online decide il server)
let introIds: number[] = [];
const spots: HTMLDivElement[] = [];
function startIntro() {
  setState("intro");
  focus = race.player.id;
  introIds = [];
  for (const s of race.streams) view.hold.add(s.id);
  drop.stop();
  pickCam = null;
  $("pick").hidden = false;
  $("pickGo").hidden = !!online;
  const box = $("spots");
  box.hidden = false;
  if (spots.length !== race.streams.length) {
    box.innerHTML = "";
    spots.length = 0;
    for (let i = 0; i < race.streams.length; i++) {
      const d = document.createElement("div");
      box.appendChild(d);
      spots.push(d);
    }
  }
  sfx.whooshIntro();
}
function skipIntro() {
  if (st === "intro" && !online) startCount();
}
let lastCount = -1;
function startCount() {
  setState("count");
  lastCount = -1;
  $("pick").hidden = true;
  $("spots").hidden = true;
  for (const s of race.streams) view.hold.add(s.id);
  drop.start();
  dropLocal = 0;
  sfx.fall();
}
// tempo dall'inizio della caduta (online: dal tempo del server, che arriva a 0 al via)
let dropLocal = 0;
const dropT = () => (online ? net.latest + FALL : dropLocal);
// tocco sull'isola: il punto libero più vicino (i posti delle persone vere non si rubano)
function pickAt(cx: number, cy: number) {
  const r = canvas.getBoundingClientRect();
  const W = r.width;
  const H = r.height;
  const me = race.player;
  let best: Stream | null = null;
  let bd = 60;
  for (const s of race.streams) {
    if (s === me || (s.player && online)) continue;
    pv.set(s.x, s.y, s.z).project(camera);
    const d = Math.hypot(((pv.x + 1) / 2) * W - (cx - r.left), ((1 - pv.y) / 2) * H - (cy - r.top));
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  if (!best) return;
  race.swap(me, best);
  if (online) {
    net.pinSwap(me.id, best.id);
    net.send({ t: "spot", id: best.id });
  }
  fx.ring(me.x, me.y, me.z, 30, PLAYER_COLOR, 1.2);
  sfx.ui();
}
function updateSpots() {
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  for (const s of race.streams) {
    const el = spots[s.id];
    if (!el) continue;
    pv.set(s.x, s.y, s.z).project(camera);
    const cls = s.id === race.meId ? "me" : s.player ? "human" : "";
    if (el.className !== cls) {
      el.className = cls;
      el.textContent = cls ? (s.id === race.meId ? "TU" : s.name) : "";
      el.style.setProperty("--c", "#" + s.color.toString(16).padStart(6, "0"));
    }
    el.style.transform = `translate(${((pv.x + 1) / 2) * W}px, ${((1 - pv.y) / 2) * H}px)`;
  }
}
// inquadratura della scelta: dall'alto, tutti i punti di partenza dentro lo schermo
let pickCam: { p: THREE.Vector3; l: THREE.Vector3 } | null = null;
function pickView() {
  if (pickCam) return pickCam;
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, y = 0;
  for (const s of race.streams) {
    x0 = Math.min(x0, s.x);
    x1 = Math.max(x1, s.x);
    z0 = Math.min(z0, s.z);
    z1 = Math.max(z1, s.z);
    y = Math.max(y, s.y);
  }
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const asp = camera.aspect;
  const t = Math.tan(THREE.MathUtils.degToRad(30));
  const rx = (x1 - x0) / 2 + 90;
  const rz = (z1 - z0) / 2 + 90;
  const d = Math.max(rz / t, rx / (t * asp)) * 1.12;
  const tilt = 0.42; // un po' inclinata, si vedono i rilievi
  pickCam = { p: new THREE.Vector3(cx, y + d * Math.cos(tilt), cz + d * Math.sin(tilt)), l: new THREE.Vector3(cx, y * 0.5, cz) };
  return pickCam;
}

// ---------- didascalie e messaggi ----------
let capT = 0;
function caption(html: string, low = false, dur = 0) {
  const c = $("caption");
  if (!html) {
    c.classList.add("off");
    return;
  }
  c.innerHTML = html;
  c.classList.toggle("low", low);
  c.classList.remove("off");
  capT = dur;
}
const hintsDone = new Set<string>();
let hintGap = 0;
function hint(key: string, html: string) {
  if (hintsDone.has(key) || hintGap > 0 || st !== "play") return;
  hintsDone.add(key);
  hintGap = 5;
  caption(html, true, 3.2);
}
function toast(html: string, bad = false) {
  const box = $("toasts");
  const d = document.createElement("div");
  d.innerHTML = html;
  if (bad) d.className = "bad";
  box.appendChild(d);
  while (box.children.length > 3) box.firstChild!.remove();
  setTimeout(() => d.remove(), 1400);
}
function feed(html: string) {
  const box = $("feed");
  const d = document.createElement("div");
  d.innerHTML = html;
  box.prepend(d);
  while (box.children.length > 6) box.lastChild!.remove();
  setTimeout(() => (d.style.opacity = "0"), 5500);
  setTimeout(() => d.remove(), 6200);
}
const tag = (s: Stream) => `<i style="color:#${s.color.toString(16).padStart(6, "0")}">${esc(s.name)}</i>`;
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- eventi della gara ----------
let drinkAcc = 0;
let drinkT = 0;
// panorama stereo e volume di un punto, rispetto alla telecamera
const wv = new THREE.Vector3();
function where(x: number, z: number): [number, number] {
  wv.set(x, world.surface(x, z), z).project(camera);
  const d = camera.position.distanceTo(wv.set(x, world.surface(x, z), z));
  return [Math.max(-1, Math.min(1, wv.x)), Math.max(0, 1 - d / 260)];
}
function slowmo(to: number, dur: number) {
  if (online) return; // online il tempo è quello del server
  slowTo = to;
  slowT = dur;
}
function waterFireworks(x: number, z: number, colors: number[], n: number, spread = 30) {
  for (let i = 0; i < n; i++) {
    const d = i * 0.28 + Math.random() * 0.15;
    setTimeout(() => {
      if (!world) return;
      const px = x + (Math.random() - 0.5) * spread;
      const pz = z + (Math.random() - 0.5) * spread;
      const c = colors[i % colors.length];
      view.burst(px, 0.5, pz, c, 70, 18);
      fx.ring(px, 0, pz, 6 + Math.random() * 6, c, 1.6);
      const [pan, vol] = where(px, pz);
      sfx.far(pan, 0.15 + vol * 0.4);
    }, d * 1000);
  }
}
function events() {
  const P = race.player;
  const F = race.streams[focus];
  for (const e of race.events) {
    switch (e.t) {
      case "puddle": {
        scenery.hidePuddle(e.k);
        const a = race.streams[e.a];
        const pd = world.puddles[e.k];
        if (Math.hypot(pd.x - camera.position.x, pd.z - camera.position.z) < 200) fx.ring(pd.x, world.height(pd.x, pd.z), pd.z, 3 + a.w, 0xbff6ff, 0.9);
        if (e.a === F.id && st !== "menu") {
          toast(`+${fmtL(e.v)} L`);
          sfx.puddle();
          view.burst(a.x, a.y, a.z, 0xbff6ff, 12, 6);
        }
        break;
      }
      case "lake": {
        const a = race.streams[e.a];
        if (e.a === F.id) {
          if (drinkT <= 0 && st !== "menu") {
            sfx.lakeIn();
            fx.ring(a.x, a.y, a.z, 10 + a.w * 2, 0xffffff, 1.6);
            view.burst(a.x, a.y, a.z, 0xffffff, 40, 11);
            shake = Math.max(shake, 0.3);
          }
          drinkAcc += e.v;
          drinkT = 0.45;
          if (st !== "menu") sfx.gulp();
        }
        break;
      }
      case "cut": {
        const a = race.streams[e.a];
        const b = race.streams[e.b];
        const [pan, vol] = where(b.x, b.z);
        if (vol > 0.02) {
          fx.ring(b.x, b.y, b.z, 6 + a.w, a.color, 1.1);
          view.burst(b.x, b.y, b.z, a.color, 18 + Math.round(vol * 20), 9);
        }
        if (a.id === F.id && st !== "menu") {
          toast(`Tagliato fuori ${esc(b.name)}! <em>+${fmtL(e.v * 0.75)} L</em>`);
          sfx.cut(pan);
          slowmo(0.45, 0.25);
          zoomKick = 1;
        } else if (b.id === F.id && st !== "menu") {
          toast(`${esc(a.name)} ti ha tagliato! −${fmtL(e.v)} L`, true);
          sfx.hurt(pan);
          shake = 0.7;
          flash("hurt");
        } else if (vol > 0.2 && st !== "menu") sfx.far(pan, vol * 0.3);
        break;
      }
      case "bump": {
        const a = race.streams[e.a];
        if (a.id !== F.id) break;
        sfx.bump();
        shake = Math.max(shake, 0.3);
        fx.ring(a.x, a.y, a.z, 4 + a.w, 0xffffff, 0.7);
        break;
      }
      case "shove": {
        const a = race.streams[e.a];
        const b = race.streams[e.b];
        const [pan, vol] = where(b.x, b.z);
        if (vol > 0.02) {
          fx.ring(b.x, b.y, b.z, 7 + a.w, 0xffd21f, 1.0);
          view.burst(b.x, b.y, b.z, 0xffe066, 22, 11);
        }
        if (st === "menu") break;
        if (a.id === F.id) {
          toast(`Ondata! Spinto via <em>${esc(b.name)}</em>`);
          sfx.cut(pan);
          zoomKick = 0.85;
        } else if (b.id === F.id) {
          toast(`${esc(a.name)} ti ha spinto con l'ondata!`, true);
          sfx.bump();
          shake = 0.65;
        }
        break;
      }
      case "cascade": {
        const a = race.streams[e.a];
        const [pan, vol] = where(a.x, a.z);
        if (vol > 0.02) {
          fx.ring(a.x, a.y, a.z, 8 + a.w * 1.6, 0x7fe0ff, 1.3);
          view.burst(a.x, a.y, a.z, 0xffffff, 32, 14);
        }
        if (a.id === F.id && st !== "menu") {
          toast(`<em>CASCATA!</em> +25% velocità`);
          sfx.boost();
          zoomKick = 0.75;
        } else if (vol > 0.25 && st !== "menu") sfx.far(pan, vol * 0.25);
        break;
      }
      case "absorb": {
        const a = race.streams[e.a];
        const b = race.streams[e.b];
        if (st !== "menu") feed(`${tag(a)} ha assorbito ${tag(b)}`);
        const [pan, vol] = where(b.x, b.z);
        if (vol > 0.02) {
          view.burst(b.x, b.y, b.z, b.color, 60, 14);
          fx.ring(b.x, b.y, b.z, 12 + b.w * 2, b.color, 1.8);
          fx.ring(b.x, b.y, b.z, 7, 0xffffff, 1.2, 0.15);
        }
        if (st === "menu") break;
        if (a.id === F.id) {
          toast(`Hai assorbito ${esc(b.name)}! <em>+${fmtL(b.m * 0.6 + 0.02)} L</em>`);
          sfx.absorbOther(pan);
          slowmo(0.3, 0.45);
          zoomKick = 1.5;
          flash("good");
        } else if (vol > 0.15) sfx.far(pan, vol * 0.5);
        if (b.id === P.id) {
          sfx.dead();
          shake = 1.2;
          slowmo(0.2, 1.4);
          flash("hurt");
          playerOut();
        }
        break;
      }
      case "dry": {
        const a = race.streams[e.a];
        if (st !== "menu") feed(`${tag(a)} è rimasto a secco`);
        if (a.id === P.id && st !== "menu") {
          sfx.dead();
          slowmo(0.3, 1.2);
          playerOut();
        }
        break;
      }
      case "arrive": {
        const a = race.streams[e.a];
        if (st !== "menu") feed(`${tag(a)} è arrivato al mare <em>#${e.place}</em>`);
        const [pan, vol] = where(a.x, a.z);
        view.burst(a.x, 1, a.z, a.color, 90, 18);
        fx.ring(a.x, 0, a.z, 18, a.color, 2.2);
        fx.ring(a.x, 0, a.z, 10, 0xffffff, 1.8, 0.3);
        if (a.id === P.id && st !== "menu") {
          if (dailyRun && ((!race.autopilot && !Q.has("bot")) || Q.has("prova-classifica"))) {
            const centis = Math.max(1, Math.round(a.endT * 100));
            lastSubmit = Promise.all([submit(centis), submit(centis, `${GAME}-${dailyRun}`)]).then((r) => r[1]);
          }
          if (e.place === 1) {
            sfx.win();
            waterFireworks(a.x, a.z, [a.color, 0xffd21f, 0xffffff, 0xff5fa2, 0x7fe0ff], 16, 40);
            flash("win");
          } else {
            sfx.arrive();
            waterFireworks(a.x, a.z, [a.color, 0xffffff], e.place <= 3 ? 8 : 4, 25);
          }
          slowmo(0.25, 1.6);
          playerOut();
        } else if (st !== "menu") {
          if (vol > 0.05) sfx.otherArrive(pan);
          if (e.place === 1) toast(`${esc(a.name)} è primo al mare!`, true);
        }
        break;
      }
    }
  }
  race.events.length = 0;
  if (drinkT > 0) {
    drinkT -= 1 / 60;
    lakeRingT -= 1 / 60;
    if (lakeRingT <= 0) {
      lakeRingT = 0.35;
      fx.ring(F.x, F.y, F.z, 5 + F.w * 1.5, 0xffffff, 1.3);
    }
    if (drinkT <= 0 && drinkAcc > 0.005 && st !== "menu") {
      toast(`Lago! <em>+${fmtL(drinkAcc)} L</em>`);
      drinkAcc = 0;
    }
  }
}
let zoomKick = 0;
function flash(kind: "hurt" | "good" | "win") {
  const f = $("flash");
  f.className = "";
  void f.offsetWidth;
  f.className = kind;
}

let outT = -1;
let lastSubmit: Promise<unknown> | null = null;
function playerOut() {
  outT = 2.2;
}

function showEnd() {
  const P = race.player;
  race.ranks();
  endShown = true;
  setState("end");
  const r = $("endRank");
  const why = $("endWhy");
  r.className = "";
  if (P.state === "sea") {
    r.textContent = `#${P.place}`;
    why.innerHTML = P.place === 1 ? "<em>Primo al mare!</em>" : P.place <= 3 ? "Sul podio, al mare" : "Al mare";
  } else {
    r.textContent = `#${P.rank}`;
    r.className = "lose";
    why.innerHTML = P.alive && lostNet ? "Connessione persa" : P.alive ? "Gara chiusa" : P.cause === "secco" ? "Sei rimasto a secco" : `Assorbito da ${tag(race.streams[P.by >= 0 ? P.by : P.id])}`;
  }
  ghosts?.finish(P);
  $("replayResult").textContent = ghosts?.result || "";
  const medal = P.state === "sea" && curMedals ? medalFor(P.endT, curMedals) : null;
  const nxt = P.state === "sea" && curMedals ? nextMedal(P.endT, curMedals) : null;
  const medalEl = $("endMedal");
  if (P.state === "sea" && curMedals) {
    medalEl.hidden = false;
    medalEl.innerHTML = medal
      ? `<b>${medalLabel(medal)}</b>${nxt ? ` · −${nxt.gap.toFixed(2)} s per ${medalShort(nxt.kind)}` : " · Record battuto!"}`
      : nxt
        ? `Obiettivo ${medalShort(nxt.kind)}: <b>−${nxt.gap.toFixed(2)} s</b>`
        : "";
  } else {
    medalEl.hidden = true;
    medalEl.innerHTML = "";
  }
  const publish = $<HTMLButtonElement>("publishReplay");
  publish.hidden = !ghosts?.canPublish;
  publish.disabled = false;
  publish.textContent = "Pubblica replay";
  const shareBtn = $<HTMLButtonElement>("shareChallenge");
  shareBtn.hidden = !ghosts?.canPublish;
  shareBtn.disabled = false;
  shareBtn.textContent = "⚔️ Sfida un amico";
  const t = P.endT;
  $("endStats").innerHTML = [
    ["Tempo", P.state === "sea" ? fmtTime(Math.round(t * 100)) : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`],
    ["Litri al mare", fmtL(P.m)],
    ["Laghi · Cascate", `${P.stats.lakes} · ${P.stats.cascades}`],
    ["Tagli · assorbiti", `${P.stats.cuts} · ${P.stats.absorbed}`],
  ]
    .map(([a, b]) => `<div>${a}<b>${b}</b></div>`)
    .join("");
  // cartolina stile Strava/Wordle
  const cardData: PostcardData = {
    world,
    race,
    player: P,
    nick: name(),
    dateLabel: dailyRun ? today.label : "Allenamento",
    medal,
    ghostDeltaText: ghosts?.result || undefined,
    challengeNick: activeChallenge?.nick ?? null,
  };
  lastCardData = cardData;
  lastCardCanvas = renderPostcard(cardData);
  const prev = $<HTMLCanvasElement>("cardPreview");
  const pctx = prev.getContext("2d")!;
  pctx.clearRect(0, 0, prev.width, prev.height);
  pctx.drawImage(lastCardCanvas, 0, 0, prev.width, prev.height);
  $("cardRow").hidden = false;
  podium();
  $("again").textContent = online ? "Ancora online" : "Rigioca (R)";
  $("toMenu").textContent = online ? "Menu" : "Cambia mappa";
  showBoard(P.state === "sea" ? Math.max(1, Math.round(P.endT * 100)) : 0);
}
// classifica giornaliera a tempo (centesimi di secondo, vince il più veloce)
async function showBoard(mineCentis: number) {
  const el = $("board");
  el.innerHTML = mineCentis ? `Tempo al mare: <b>${fmtTime(mineCentis)}</b>` : "";
  if (lastSubmit) await lastSubmit.catch(() => {});
  lastSubmit = null;
  const practice = dailyRun ? "" : `<small>Allenamento: in classifica conta solo l'isola del giorno</small><br>`;
  if (!dailyRun) el.innerHTML = (mineCentis ? `Tempo al mare: <b>${fmtTime(mineCentis)}</b><br>` : "") + practice;
  const b = await fetchBoard(5, `${GAME}-${dailyRun ?? today.key}`);
  if (!b || !b.rows.length) return;
  const nextLine =
    b.next && b.me && b.me.score > b.next.score
      ? `<br><small>−${((b.me.score - b.next.score) / 100).toFixed(2)} s per superare ${esc(shownName(b.next))}</small>`
      : "";
  el.innerHTML =
    (mineCentis ? `Tempo al mare: <b>${fmtTime(mineCentis)}</b><br>` : "") +
    practice +
    `<b>Classifica del giorno · ${today.label}</b><br>` +
    b.rows.map((r) => `<span class="${r.me ? "me" : ""}">${r.rank}. ${esc(shownName(r))} · ${fmtTime(r.score)}</span>`).join("<br>") +
    (b.me && b.me.rank && b.me.rank > 5 ? `<br><span class="me">${b.me.rank}. tu · ${fmtTime(b.me.score)}</span>` : "") +
    nextLine +
    (vgPlayer().nick ? "" : `<br><small>Scrivi il tuo nome nel menu per comparire in classifica</small>`);
}
$("publishReplay").onclick = async () => {
  const current = ghosts;
  if (!current?.canPublish) return;
  const button = $<HTMLButtonElement>("publishReplay");
  button.disabled = true;
  button.textContent = "Pubblicazione…";
  try {
    await current.publish(name());
    if (ghosts === current) button.textContent = "Replay pubblicato";
  } catch {
    if (ghosts === current) {
      button.disabled = false;
      button.textContent = "Riprova a pubblicare";
    }
  }
};
$("shareChallenge").onclick = async () => {
  const current = ghosts;
  if (!current?.canPublish) return;
  const btn = $<HTMLButtonElement>("shareChallenge");
  btn.disabled = true;
  btn.textContent = "Creo link sfida…";
  try {
    const id = current.publicId || (await current.publish(name()));
    const url = `${location.origin}${location.pathname}?sfida=${id}`;
    if (lastCardData) lastCardData.challengeUrl = url;
    const text = lastCardData ? buildShareText(lastCardData) : `Batti il mio fiume in Primo al Mare!\n${url}`;
    let shared = false;
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title: "Primo al Mare — Sfida", text, url });
        shared = true;
      } catch {
        shared = false;
      }
    }
    if (!shared) await navigator.clipboard?.writeText(url).catch(() => {});
    if (ghosts === current) {
      btn.disabled = false;
      btn.textContent = shared ? "✓ Sfida inviata!" : "✓ Link sfida copiato!";
      const pub = $<HTMLButtonElement>("publishReplay");
      if (!pub.hidden) { pub.disabled = true; pub.textContent = "Replay pubblicato"; }
      setTimeout(() => { if (ghosts === current) btn.textContent = "⚔️ Copia link sfida"; }, 2600);
    }
  } catch {
    if (ghosts === current) {
      btn.disabled = false;
      btn.textContent = "Riprova link sfida";
    }
  }
};
function downloadCard() {
  if (!lastCardCanvas) return;
  const a = document.createElement("a");
  a.download = `primo-al-mare-${world.map}-${dailyRun ?? seed}.png`;
  a.href = lastCardCanvas.toDataURL("image/png");
  a.click();
  sfx.ui();
}
$("dlCard").onclick = downloadCard;
$("cardPreview").onclick = downloadCard;
$("copyText").onclick = async () => {
  if (!lastCardData) return;
  if (ghosts?.publicId && !lastCardData.challengeUrl) {
    lastCardData.challengeUrl = `${location.origin}${location.pathname}?sfida=${ghosts.publicId}`;
  }
  const txt = buildShareText(lastCardData);
  await navigator.clipboard?.writeText(txt).catch(() => {});
  const btn = $("copyText");
  btn.textContent = "✓ Copiato!";
  setTimeout(() => (btn.textContent = "📋 Copia riepilogo"), 2000);
};
function podium() {
  const sea = race.streams.filter((s) => s.state === "sea").sort((a, b) => a.place - b.place).slice(0, 3);
  $("podium").innerHTML = sea.length ? sea.map((s) => `#${s.place} ${tag(s)} · ${s.endT.toFixed(1)} s`).join("<br>") : "Nessuno è ancora arrivato al mare";
}

// ---------- comandi ----------
addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).tagName === "INPUT") {
    if (e.key === "Enter") $("play").click();
    return;
  }
  unlock();
  const k = e.key.toLowerCase();
  if (st === "intro") {
    if (k === "enter" || k === " ") skipIntro();
    return;
  }
  if (k === "arrowleft" || k === "a") {
    steerKey = -1;
    if (st === "watch") cycle(-1);
  }
  if (k === "arrowright" || k === "d") {
    steerKey = 1;
    if (st === "watch") cycle(1);
  }
  if (k === " " || k === "shift" || k === "arrowup" || k === "w") {
    boostKey = true;
    e.preventDefault();
  }
  if (k === "m" || k === "tab") {
    e.preventDefault();
    bigMap(!bigOn);
  }
  if (k === "r" && !online && (st === "play" || st === "count" || st === "end")) {
    e.preventDefault();
    quickRestart();
    return;
  }
  if ((k === "p" || k === "escape") && (st === "play" || st === "count") && !online) {
    paused = !paused;
    caption(paused ? "Pausa" : "");
  }
  if ((k === "escape" || k === "enter") && st === "watch") setState("end");
});
addEventListener("keyup", (e) => {
  const k = e.key.toLowerCase();
  if ((k === "arrowleft" || k === "a") && steerKey < 0) steerKey = 0;
  if ((k === "arrowright" || k === "d") && steerKey > 0) steerKey = 0;
  if (k === " " || k === "shift" || k === "arrowup" || k === "w") boostKey = false;
});
canvas.addEventListener("pointerdown", (e) => {
  unlock();
  if (st === "intro") pickAt(e.clientX, e.clientY);
});
$("pickGo").onclick = () => {
  sfx.ui();
  skipIntro();
};
let bigOn = false;
function bigMap(on: boolean) {
  bigOn = on;
  $("big").hidden = !on;
}
$("mini").onclick = () => bigMap(true);
$("big").onclick = () => bigMap(false);
function cycle(d: number) {
  const alive = race.streams.filter((s) => s.alive).sort((a, b) => a.rank - b.rank);
  if (!alive.length) return;
  const i = alive.findIndex((s) => s.id === focus);
  focus = alive[(i + d + alive.length) % alive.length].id;
}
// barra touch
const slider = $("slider");
const knob = $("knob");
slider.addEventListener("pointerdown", (e) => {
  unlock();
  slider.setPointerCapture(e.pointerId);
  moveKnob(e);
});
slider.addEventListener("pointermove", (e) => {
  if (slider.hasPointerCapture(e.pointerId)) moveKnob(e);
});
const release = () => {
  steerTouch = 0;
  knob.style.left = "50%";
};
slider.addEventListener("pointerup", release);
slider.addEventListener("pointercancel", release);
function moveKnob(e: PointerEvent) {
  const r = slider.getBoundingClientRect();
  const x = Math.max(27, Math.min(r.width - 27, e.clientX - r.left));
  knob.style.left = `${x}px`;
  const v = (x - r.width / 2) / (r.width / 2 - 27);
  steerTouch = Math.abs(v) < 0.1 ? 0 : Math.max(-1, Math.min(1, (v - Math.sign(v) * 0.1) / 0.9));
}
const bb = $("boostBtn");
bb.addEventListener("pointerdown", (e) => {
  unlock();
  bb.setPointerCapture(e.pointerId);
  boostTouch = true;
  bb.classList.add("on");
});
const bOff = () => {
  boostTouch = false;
  bb.classList.remove("on");
};
bb.addEventListener("pointerup", bOff);
bb.addEventListener("pointercancel", bOff);
document.addEventListener("pointerdown", () => unlock(), { capture: true });

// ---------- telecamera ----------
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();
let camYaw = 0;
let camInit = false;
const fixedCam = Q.get("cam")?.split(",").map(Number);
// ?drone=K: telecamera da drone, più lontana e alta, che gira piano (per le clip: il torrente si vede sbandare)
const DRONE = Number(Q.get("drone") || 0);
function chaseTarget(s: Stream, out: THREE.Vector3, look: THREE.Vector3, dt: number) {
  camYaw += wrapA(s.a - camYaw) * Math.min(1, dt * (s.alive ? (DRONE ? 0.9 : 2.6) : 0.4));
  const fx = Math.cos(camYaw);
  const fz = Math.sin(camYaw);
  const dist = (16 + s.w * 2.2 + s.v * 0.35) * (DRONE || 1);
  const hgt = (15 + s.w * 2 + s.v * 0.25) * (DRONE ? DRONE * 1.25 : 1);
  out.set(s.x - fx * dist, s.y + hgt, s.z - fz * dist);
  // niente colline fra la telecamera e la testa
  for (let t = 0.15; t <= 1.001; t += 0.085) {
    const g = world.surface(s.x + (out.x - s.x) * t, s.z + (out.z - s.z) * t) + 2.2;
    const need = s.y + (g - s.y) / t;
    if (out.y < need) out.y = need;
  }
  look.set(s.x + fx * 12, s.y, s.z + fz * 12);
}
const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

function updateCamera(dt: number) {
  if (fixedCam) {
    camera.position.set(fixedCam[0], fixedCam[1], fixedCam[2]);
    camera.lookAt(fixedCam[3], fixedCam[4], fixedCam[5]);
    return;
  }
  const s = race.streams[focus];
  if (st === "menu" || st === "end" || (st !== "intro" && st !== "count" && !s.alive && s.state !== "sea")) {
    cine(s, dt);
    return;
  }
  if (st === "intro") {
    // scelta: si scivola sulla vista dall'alto
    const v = pickView();
    const k = Math.min(1, dt * 2.2);
    camera.position.lerp(v.p, k);
    lookS.lerp(v.l, k);
    camera.lookAt(lookS);
    camera.fov += (60 - camera.fov) * k;
    camInit = true;
    return;
  }
  if (st === "count") {
    // caduta: la telecamera insegue la mia goccia e all'ultimo si mette dietro al torrente
    const t = dropT();
    const u = drop.pos(s.id, t, tmpA);
    const bx = -Math.cos(s.a);
    const bz = -Math.sin(s.a);
    const cp = tmpB.set(tmpA.x + bx * 36, tmpA.y + 44, tmpA.z + bz * 36);
    const lk = new THREE.Vector3(tmpA.x - bx * 14, tmpA.y - 22, tmpA.z - bz * 14);
    camYaw = s.a;
    chaseTarget(s, camPos, camLook, 1);
    const end = ease(Math.max(0, Math.min(1, (u - 0.72) / 0.28)));
    cp.lerp(camPos, end);
    lk.lerp(camLook, end);
    const k = Math.min(1, dt * (t < 0.7 ? 3 : 9));
    camera.position.lerp(cp, k);
    const g = world.surface(camera.position.x, camera.position.z) + (end > 0.6 ? 2.5 : 12); // a monte c'è il pendio: restagli sopra
    if (camera.position.y < g) camera.position.y = g;
    lookS.lerp(lk, k);
    camera.lookAt(lookS);
    camera.fov += (72 - 10 * end - camera.fov) * Math.min(1, dt * 3);
    if (shake > 0) {
      shake = Math.max(0, shake - dt * 2);
      camera.position.x += (Math.random() - 0.5) * shake;
      camera.position.y += (Math.random() - 0.5) * shake;
    }
    camInit = true;
    return;
  }
  if (s.state === "sea") {
    // giro lento sopra il punto d'arrivo, mentre si alza
    orbitA += dt * 0.25;
    const r = 60 + Math.min(40, stT * 4);
    tmpA.set(s.x + Math.cos(orbitA) * r, 30 + Math.min(40, stT * 3), s.z + Math.sin(orbitA) * r);
    camera.position.lerp(tmpA, Math.min(1, dt * 1.2));
    lookS.lerp(tmpB.set(s.x, 0, s.z), Math.min(1, dt * 2));
    camera.lookAt(lookS);
    return;
  }
  chaseTarget(s, camPos, camLook, dt);
  if (!camInit) {
    camera.position.copy(camPos);
    camInit = true;
  }
  camera.position.lerp(camPos, Math.min(1, dt * 5));
  const g = world.surface(camera.position.x, camera.position.z) + 2.5;
  if (camera.position.y < g) camera.position.y = g;
  if (shake > 0) {
    shake = Math.max(0, shake - dt * 2);
    camera.position.x += (Math.random() - 0.5) * shake;
    camera.position.y += (Math.random() - 0.5) * shake;
  }
  lookS.copy(camLook);
  camera.lookAt(camLook);
  // leggero rollio in curva
  roll += ((DRONE ? 0 : -s.steer * 0.05 * Math.min(1, s.v / 12)) - roll) * Math.min(1, dt * 3);
  camera.rotateZ(roll);
  zoomKick = Math.max(0, zoomKick - dt * 2.5);
  const fov = 60 + Math.min(14, s.v * 0.35) + (s.boost ? 6 : 0) - zoomKick * 5;
  camera.fov += (fov - camera.fov) * Math.min(1, dt * 3);
  camera.updateProjectionMatrix();
}

// regia da drone: gira attorno al torrente seguito, dolce
const lookS = new THREE.Vector3();
function cine(s: Stream, dt: number) {
  orbitA += dt * 0.11;
  const r = 52 + s.w * 4;
  tmpA.set(s.x + Math.cos(orbitA) * r, s.y + 34 + s.w * 2, s.z + Math.sin(orbitA) * r);
  for (let t = 0.15; t <= 1.001; t += 0.1) {
    const g = world.surface(s.x + (tmpA.x - s.x) * t, s.z + (tmpA.z - s.z) * t) + 4;
    const need = s.y + (g - s.y) / t;
    if (tmpA.y < need) tmpA.y = need;
  }
  if (!camInit) {
    camera.position.copy(tmpA);
    lookS.set(s.x, s.y, s.z);
    camInit = true;
  }
  camera.position.lerp(tmpA, Math.min(1, dt * 0.9));
  lookS.lerp(tmpB.set(s.x + Math.cos(s.a) * 8, s.y, s.z + Math.sin(s.a) * 8), Math.min(1, dt * 1.6));
  camera.lookAt(lookS);
  camera.fov += (55 - camera.fov) * Math.min(1, dt * 2);
  camera.updateProjectionMatrix();
}

// ---------- etichette ----------
const labels: HTMLDivElement[] = [];
for (let i = 0; i < 26; i++) {
  const d = document.createElement("div");
  d.hidden = true;
  $("labels").appendChild(d);
  labels.push(d);
}
// frecce ai bordi: chi può assorbirti e non si vede ancora
const arrows: HTMLDivElement[] = [];
for (let i = 0; i < 4; i++) {
  const d = document.createElement("div");
  d.className = "arrow";
  d.hidden = true;
  $("labels").appendChild(d);
  arrows.push(d);
}
const pv = new THREE.Vector3();
function updateLabels() {
  const F = race.streams[focus];
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  let n = 0;
  let danger = false;
  const showAll = false;
  const cand: [Stream, number][] = [];
  if (st !== "menu" && st !== "end") {
    for (const s of race.streams) {
      if (!s.alive) continue;
      if (showAll ? !introIds.includes(s.id) : s.id === focus) continue;
      if (view.hold.has(s.id)) continue; // ancora in cielo
      const d = camera.position.distanceTo(pv.set(s.x, s.y, s.z));
      if (!showAll && d > 240) continue;
      cand.push([s, d]);
    }
  }
  cand.sort((a, b) => a[1] - b[1]);
  let na = 0;
  for (const [s] of cand) {
    if (n >= labels.length) break;
    pv.set(s.x, s.y + s.w + 2.5, s.z).project(camera);
    if (pv.z > 1 || Math.abs(pv.x) > 1.05 || Math.abs(pv.y) > 1.05) {
      // fuori dallo schermo: se è abbastanza grosso da assorbirti ed è vicino, una freccia rossa sul bordo
      const dd = Math.hypot(s.x - F.x, s.z - F.z);
      if (st === "play" && F.alive && na < arrows.length && F.m / s.m < EAT && dd < 75) {
        let x = pv.x;
        let y = pv.y;
        if (pv.z > 1) {
          x = -x;
          y = -y;
        }
        const k = 1 / Math.max(Math.abs(x), Math.abs(y), 1e-3);
        const mx = 1 - 34 / (W / 2);
        const my = 1 - 34 / (H / 2);
        const ax = Math.max(-mx, Math.min(mx, x * k));
        const ay = Math.max(-my, Math.min(my, y * k));
        const el = arrows[na++];
        el.hidden = false;
        el.style.transform = `translate(${((ax + 1) / 2) * W}px, ${((1 - ay) / 2) * H}px) rotate(${Math.atan2(-y, x)}rad)`;
        el.style.opacity = String(Math.min(1, (75 - dd) / 25));
        if (dd < 35) danger = true;
      }
      continue;
    }
    const el = labels[n++];
    el.hidden = false;
    el.style.transform = `translate(${((pv.x + 1) / 2) * W}px, ${((1 - pv.y) / 2) * H}px)`;
    el.style.opacity = showAll ? "1" : String(Math.max(0, Math.min(1, (1 - camera.position.distanceTo(tmpA.set(s.x, s.y, s.z)) / 240) * 2.2)) * Math.min(1, (1.05 - Math.abs(pv.x)) * 6));
    let cls = "";
    if (!showAll && F.alive) {
      const r = F.m / s.m;
      const diff = Math.abs(F.m - s.m) > 0.12;
      if (r < EAT) cls = "eat";
      else if (r < 1 / RATIO && diff) cls = "big";
      else if (r > RATIO && diff) cls = "prey";
      if (cls === "eat") {
        const ahead = (s.x - F.x) * Math.cos(F.a) + (s.z - F.z) * Math.sin(F.a);
        if (ahead > -5 && Math.hypot(s.x - F.x, s.z - F.z) < 35) {
          danger = true;
          hint("big", "Pianifica il percorso<br>o ti <em>tagliano fuori</em>");
        }
      }
      if (cls === "prey" && Math.hypot(s.x - F.x, s.z - F.z) < 50) hint("prey", "Sei più grosso:<br><em>passagli sopra</em>");
    }
    if (online && s.player && s.id !== race.meId) cls = (cls + " human").trim(); // una persona vera, non un bot
    if (el.className !== cls) el.className = cls;
    const txt = s.id === race.meId ? `${s.name} (tu)` : s.name;
    if (el.textContent !== txt) el.textContent = txt;
  }
  for (let i = n; i < labels.length; i++) labels[i].hidden = true;
  for (let i = na; i < arrows.length; i++) arrows[i].hidden = true;
  $("warn").classList.toggle("on", danger && st === "play");
}

// ---------- HUD ----------
let hudT = 0;
function hud(dt: number) {
  hudT -= dt;
  const F = race.streams[focus];
  const bar = $("boost").querySelector("i") as HTMLElement;
  if (hudT > 0) return;
  hudT = 0.1;
  const rk = $("rank");
  rk.innerHTML = `#${F.rank}<small>/${race.streams.length}</small>`;
  if (lastRank && F.rank !== lastRank && st === "play") {
    const up = F.rank < lastRank;
    rk.classList.remove("up", "down");
    void rk.offsetWidth;
    rk.classList.add(up ? "up" : "down");
    sfx.rank(up);
  }
  lastRank = F.rank;
  rk.classList.toggle("top3", F.rank <= 3);
  const kmNow = race.km(F);
  $("km").innerHTML = `<b>${kmNow.toFixed(2)}</b> KM AL MARE`;
  $("km").classList.toggle("hot", st === "play" && F.alive && kmNow <= 0.5);
  ($("lit").querySelector("b") as HTMLElement).textContent = fmtL(F.m);
  const alive = race.streams.filter((s) => s.alive).length;
  $("alive").textContent = st === "watch" ? `Guardi ${F.name} · ← → cambia · Invio torna` : `${alive} in gara · ${race.arrived} al mare`;
  const frac = Math.max(0, Math.min(1, (F.m - 0.12) / 0.6));
  bar.style.width = `${frac * 100}%`;
  ($("boostBtn").querySelector("i") as HTMLElement).style.width = `${frac * 100}%`;
  $("boost").classList.toggle("on", F.boost);
  // badge scia / cascata
  const surge = $("surgeTag");
  if (st === "play" && F.alive && F.cascade) {
    surge.textContent = "CASCATA! +25%";
    surge.className = "on casc";
  } else if (st === "play" && F.alive && F.draft) {
    surge.textContent = "SCIA +20%";
    surge.className = "on";
  } else {
    surge.className = "";
    surge.textContent = "";
  }
  // volata finale (< 0.5 km)
  const spEl = $("sprint");
  if (st === "play" && F.alive && kmNow <= 0.5) {
    const rivals = race.streams.filter((s) => s.id !== F.id && (s.alive || s.state === "sea"));
    rivals.sort((a, b) => a.rank - b.rank);
    const ref = F.rank === 1 ? rivals[0] : rivals.find((s) => s.rank === 1) ?? rivals[0];
    spEl.hidden = false;
    if (ref) {
      const diffM = Math.max(1, Math.round(Math.abs(race.km(ref) - kmNow) * 1000));
      if (F.rank === 1) {
        spEl.classList.add("lead");
        spEl.innerHTML = `VOLATA FINALE · <b>IN TESTA</b> +${diffM} m su ${esc(ref.name)}`;
      } else {
        spEl.classList.remove("lead");
        spEl.innerHTML = `VOLATA FINALE · <b>−${diffM} m</b> da ${esc(ref.name)} (#1)`;
      }
    } else {
      spEl.classList.add("lead");
      spEl.innerHTML = `VOLATA FINALE · <b>ULTIMI ${Math.max(1, Math.round(kmNow * 1000))} m</b>`;
    }
  } else {
    spEl.hidden = true;
  }
  const mini = $("mini").querySelector("canvas")!;
  maps.drawMini(mini, F.x, F.z, camYaw, 170, focus);
  ghosts?.drawMini(mini, F.x, F.z, camYaw, 170);
  const gt = $("ghostTime");
  if (st === "play" && ghosts) {
    const gap = F.alive ? ghosts.liveGap(race.t, F) : null;
    if (gap) {
      const sign = gap.deltaSec <= 0 ? "−" : "+";
      const cls = gap.deltaSec <= 0 ? "ahead" : "behind";
      gt.innerHTML = `${esc(gap.against)} <span class="${cls}">${sign}${Math.abs(gap.deltaSec).toFixed(1)} s</span>`;
    } else gt.textContent = ghosts.target || "";
  } else gt.textContent = "";
  if (bigOn) maps.drawBig($("big").querySelector("canvas")!, focus);
}

// ---------- ciclo ----------
const DT = 1 / 60;
let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!race) return;
  // rallentatore dei momenti forti
  if (slowT > 0) {
    slowT -= dt;
    timeScale += (slowTo - timeScale) * Math.min(1, dt * 12);
  } else timeScale += (1 - timeScale) * Math.min(1, dt * 2.5);
  const sdt = dt * timeScale;
  clock += sdt;
  stT += dt;
  if (capT > 0) {
    capT -= dt;
    if (capT <= 0) caption("");
  }
  if (splitT > 0) {
    splitT -= dt;
    if (splitT <= 0) $("split").className = "";
  }
  hintGap = Math.max(0, hintGap - dt);
  const P = race.player;

  if (online && st !== "menu") {
    net.apply(race, dt, () => scenery.syncLakes(), st === "play" ? steerKey || steerTouch : 0);
    const me = net.me;
    if (me) {
      Object.assign(P.stats, me.st);
      if (me.place) P.place = me.place;
      if (me.endT) P.endT = me.endT;
      if (me.cause) P.cause = me.cause;
      if (me.by >= 0) P.by = me.by;
    }
    if (st === "play" && P.alive) net.input(steerKey || steerTouch, boostKey || boostTouch, dt);
  }
  if (!online && net.room && st === "menu") lobbyInfo();
  if (st === "intro") {
    const left = online ? (net.started ? -net.latest - FALL : PICK) : PICK - stT;
    $("pickBar").style.scale = `${Math.max(0, Math.min(1, left / PICK))} 1`;
    updateSpots();
    if (online ? net.started && net.latest > -FALL : stT > PICK) startCount();
  }
  if (drop.t >= 0 && !paused) dropLocal += dt;
  const t = dropT();
  if (drop.t >= 0 && (st === "count" || st === "play")) {
    for (const id of drop.update(dt, t)) {
      // schianto sull'isola
      const s = race.streams[id];
      view.release(id);
      const mine = id === race.meId;
      fx.ring(s.x, s.y, s.z, mine ? 26 : 14, s.color, 1.4);
      fx.ring(s.x, s.y, s.z, mine ? 14 : 8, 0xffffff, 1.1, 0.12);
      view.burst(s.x, s.y, s.z, s.color, mine ? 90 : 26, mine ? 16 : 11);
      view.burst(s.x, s.y, s.z, 0xffffff, mine ? 60 : 14, mine ? 20 : 12);
      const [pan, vol] = where(s.x, s.z);
      if (mine) {
        sfx.land(0, 0.9, true);
        shake = 2.2;
        flash("good");
      } else if (vol > 0.05) sfx.land(pan, vol * 0.5);
    }
    if (drop.landed.every(Boolean)) drop.stop();
  }
  if (st === "count") {
    const n = t >= FALL ? 0 : Math.ceil(FALL - t);
    if (n !== lastCount) {
      lastCount = n;
      const el = $("count");
      el.textContent = n > 0 ? String(n) : "VIA!";
      el.classList.remove("pop");
      void el.offsetWidth;
      el.classList.add("pop");
      sfx.beep(n <= 0);
    }
    if (online ? net.latest >= 0 : t >= FALL) {
      for (const s of race.streams) view.release(s.id);
      setState("play");
      $("count").hidden = false; // il "VIA!" finisce la sua animazione
      setTimeout(() => ($("count").hidden = st !== "count"), 700);
      caption("Segui la freccia per il mare.<br>I laghi ti fanno <em>crescere</em>", true, 3);
    }
  }
  const running = (st === "play" || st === "end" || st === "watch" || st === "menu") && !paused;
  if (running) {
    P.steer = steerKey || steerTouch;
    if (!online) {
      P.boost = (boostKey || boostTouch) && P.m > 0.12;
      acc += sdt;
      let k = 0;
      while (acc >= DT && k++ < 4) {
        race.step(DT);
        acc -= DT;
      }
      if (k >= 4) acc = 0;
    }
    if (st === "play" && P.alive) {
      ghosts?.record(race.t, P);
      const sp = ghosts?.checkSplit(race.t, P);
      if (sp) {
        const el = $("split");
        const ahead = sp.deltaSec <= 0;
        const sign = ahead ? "−" : "+";
        el.innerHTML = `${sign}${Math.abs(sp.deltaSec).toFixed(2)} s <small>${sp.pct}% vs ${esc(sp.against)}</small>`;
        el.className = `on ${ahead ? "ahead" : "behind"}`;
        splitT = 2.4;
        sfx.rank(ahead);
      }
    }
    events();
    scenery.syncLakes();
    maps.update(dt);
    if (P.boost && !wasBoost && st === "play") {
      sfx.boost();
      fx.ring(P.x, P.y, P.z, 6 + P.w, 0xffd21f, 0.8);
      zoomKick = -0.8;
    }
    wasBoost = P.boost;
    // menu: la regia segue i primi della gara dimostrativa; finita, ne parte un'altra
    if (st === "menu") {
      if (!race.streams.some((x) => x.alive)) {
        build();
        race.autopilot = true;
      } else if (stT > 11 || !race.streams[focus].alive) {
        const top = race.streams.filter((x) => x.alive).sort((a, b) => a.rank - b.rank).slice(0, 6);
        focus = top[Math.floor(Math.random() * top.length)].id;
        stT = 0;
      }
    }
    if (st === "end" || st === "watch") podium();
    // in spettatore: chi seguo è fuori? passa al primo in gara
    if (st === "watch" && !race.streams[focus].alive) {
      const by = race.streams[focus].by;
      if (by >= 0 && race.streams[by].alive) focus = by;
      else if (race.streams[focus].state === "dead") cycle(1);
    }
    if (st === "play" && P.alive) {
      // suggerimenti
      for (const L of world.lakes) {
        if (L.left > 0.1 && Math.hypot(L.cx - P.x, L.cz - P.z) < 110) {
          hint("lake", "Bevi i laghi<br>per <em>crescere</em>");
          break;
        }
      }
      if (race.km(P) < 2.2) hint("sprint", "Ultimo tratto:<br><em>ondata!</em>");
      if (P.m < 0.1) hint("dry", "Stai <em>evaporando</em>:<br>cerca acqua!");
    }
  }
  if (outT > 0 && !paused) {
    outT -= dt;
    if (outT <= 0 && !endShown) showEnd();
  }
  const F = race.streams[focus];
  const alt = camera.position.y - world.surface(camera.position.x, camera.position.z);
  const kmSea = race.km(F);
  ambience({ speed: F.alive ? F.v : 0, width: F.w, on: F.alive && !paused && st !== "intro", altitude: alt, sea: Math.max(0, 1 - kmSea / 1.5), drinking: F.drinking > 0, boost: F.boost, menu: st === "menu" });
  setIntensity(st === "play" && P.alive ? (race.km(P) <= 0.5 ? 1 : (P.rank <= 5 ? 0.35 : 0.2) + (P.boost ? 0.3 : 0) + (race.km(P) < 3 ? 0.3 : 0) + (P.rank <= 3 ? 0.2 : 0)) : st === "count" ? 0.3 : 0.1);
  updateCamera(dt);
  ghosts?.update(race.t,st==="play");
  view.update(sdt, clock, camera.position);
  scenery.update(clock, camera.position, sdt);
  veg.update(clock, camera.position);
  fx.update(clock, sdt, camera.position);
  // nebbia e ombre seguono la telecamera
  const cy = Math.max(0, camera.position.y - world.surface(camera.position.x, camera.position.z));
  const near = 220 + cy * 1.2;
  const far = 1250 + cy * 3.2;
  (scene.fog as THREE.Fog).near = near;
  (scene.fog as THREE.Fog).far = far;
  for (const m of scenery.fogMats) {
    m.uniforms.uFogNear.value = near;
    m.uniforms.uFogFar.value = far;
  }
  const sd = scenery.sun;
  const tx = st === "menu" || st === "intro" ? 0 : F.x;
  const tz = st === "menu" || st === "intro" ? 0 : F.z;
  sd.target.position.set(tx, world.surface(tx, tz), tz);
  sd.position.set(tx + 200, world.surface(tx, tz) + 240, tz + 120);
  if (st !== "menu") {
    updateLabels();
    hud(dt);
  }
  document.body.classList.toggle("slow", timeScale < 0.7);
  grade.uniforms.uBlur.value += ((F.alive && F.boost && st !== "watch" && !DRONE ? 1 : 0) + Math.min(0.4, Math.max(0, F.v - 14) * 0.04) - grade.uniforms.uBlur.value) * Math.min(1, dt * 4);
  if (composer) composer.render();
  else renderer.render(scene, camera);
}

// ---------- avvio ----------
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); // installabile sulla Home
setTimeout(() => {
  build();
  $("loading").hidden = true;
  if (Q.has("t")) {
    const T = Number(Q.get("t"));
    while (race.t < T) {
      race.step(DT);
      events();
    }
    scenery.syncLakes();
    maps.update(10);
    scenery.wet.update(1, true);
  }
  if (Q.has("play") || Q.has("t")) {
    if (Q.has("t")) setState("play");
    else startCount();
    if (Q.has("t")) caption("");
  } else if (Q.has("intro")) startIntro();
  else {
    setState("menu");
    menu();
    const sfida = Q.get("sfida");
    if (sfida && /^[a-f0-9]{16}$/i.test(sfida)) {
      fetchChallenge(sfida.toLowerCase()).then((ch) => {
        if (!ch) return;
        activeChallenge = ch;
        mapId = ch.replay.map as MapId;
        seed = ch.replay.seed;
        build();
        race.autopilot = true;
        menu();
        renderChallengeBanner();
        markSel();
      });
    }
    const code = Q.get("stanza");
    if (code && /^[A-Za-z]{4}$/.test(code)) {
      $<HTMLInputElement>("code").value = code.toUpperCase();
      goOnline({ t: "join", code: code.toUpperCase() });
    }
  }
  requestAnimationFrame(frame);
}, 20);

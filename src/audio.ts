// Suoni: campioni CC0 (acqua, uccelli, vento, schizzi, strolaghe, aquile: vedi CREDITS.md) + sintesi Web Audio
// (glu-glu, tagli, fanfara, musica). Tappeti in loop che seguono velocità, quota e vicinanza del mare; colpi con
// intonazione casuale e panorama stereo dalla posizione sullo schermo.
let ctx: AudioContext | null = null;
let master: GainNode;
let sfxBus: GainNode;
let musicBus: GainNode;
let noiseBuf: AudioBuffer;
let muted = localStorage.getItem("pam-mute") === "1" || new URLSearchParams(location.search).has("mute");
const bufs = new Map<string, AudioBuffer>();
const SAMPLES = ["water", "birds_forest", "wind_trees", "live_wind", "wind_gusts", "splash_0", "splash_1", "loon_0", "loon_1", "eagle_0", "eagle_1", "chime", "whoosh", "pop", "boing", "pop_k", "hit_soft_0_k", "thump_0_k", "thunder_0"];
// i loop di Ciamioncino finiscono con 0,25 s di copia dell'inizio
const LOOP_TAIL = 0.25;
type Bed = { g: GainNode; f: BiquadFilterNode; src: AudioBufferSourceNode | null; name: string };
const beds: Record<string, Bed> = {};
let surfGain: GainNode;
let surfLfo: GainNode;
let lastGulp = 0;

export const isMuted = () => muted;

export function unlock() {
  if (!ctx) {
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession) nav.audioSession.type = "playback";
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    master.connect(comp).connect(ctx.destination);
    sfxBus = ctx.createGain();
    sfxBus.connect(master);
    musicBus = ctx.createGain();
    musicBus.gain.value = 0;
    musicBus.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    let b0 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.985 * b0 + w * 0.15;
      d[i] = b0 * 0.7 + w * 0.15;
    }
    for (const n of ["water", "birds_forest", "live_wind", "wind_trees"]) bed(n);
    // risacca sintetica: rumore filtrato che respira
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 700;
    surfGain = ctx.createGain();
    surfGain.gain.value = 0;
    const swell = ctx.createGain();
    swell.gain.value = 0.5;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.13;
    surfLfo = ctx.createGain();
    surfLfo.gain.value = 0.5;
    lfo.connect(surfLfo).connect(swell.gain);
    lfo.start();
    s.connect(lp).connect(swell).connect(surfGain).connect(sfxBus);
    s.start();
    for (const n of SAMPLES) load(n);
    const sil = ctx.createBufferSource();
    sil.buffer = ctx.createBuffer(1, 1, 22050);
    sil.connect(ctx.destination);
    sil.start();
  }
  if (ctx.state !== "running") ctx.resume();
}

function load(name: string) {
  fetch(`./sfx/${name}.mp3`)
    .then((r) => r.arrayBuffer())
    .then((a) => ctx!.decodeAudioData(a))
    .then((b) => {
      bufs.set(name, b);
      const bd = beds[name];
      if (bd && !bd.src) startBed(bd, b);
    })
    .catch(() => {});
}

function bed(name: string) {
  const g = ctx!.createGain();
  g.gain.value = 0;
  const f = ctx!.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.value = 20000;
  f.connect(g).connect(sfxBus);
  beds[name] = { g, f, src: null, name };
}
function startBed(b: Bed, buf: AudioBuffer) {
  const s = ctx!.createBufferSource();
  s.buffer = buf;
  s.loop = true;
  s.loopStart = 0.05;
  s.loopEnd = Math.max(0.5, buf.duration - LOOP_TAIL);
  s.connect(b.f);
  s.start(0, Math.random() * buf.duration * 0.5);
  b.src = s;
}

export function toggleMute() {
  muted = !muted;
  localStorage.setItem("pam-mute", muted ? "1" : "0");
  if (ctx) master.gain.setTargetAtTime(muted ? 0 : 0.9, ctx.currentTime, 0.05);
  return muted;
}

// paesaggio sonoro: chiamato ogni fotogramma
export function ambience(o: { speed: number; width: number; on: boolean; altitude: number; sea: number; drinking: boolean; boost: boolean; menu: boolean }) {
  if (!ctx) return;
  const t = ctx.currentTime;
  const set = (n: string, v: number, lp = 20000, rate = 1) => {
    const b = beds[n];
    if (!b) return;
    b.g.gain.setTargetAtTime(v, t, 0.35);
    b.f.frequency.setTargetAtTime(lp, t, 0.3);
    if (b.src) b.src.playbackRate.setTargetAtTime(rate, t, 0.3);
  };
  const hi = Math.min(1, Math.max(0, (o.altitude - 30) / 120));
  set("water", o.on ? 0.25 + Math.min(0.5, o.speed * 0.018 + o.width * 0.035) + (o.drinking ? 0.2 : 0) : 0, 900 + o.speed * 220 + o.width * 300, 0.85 + Math.min(0.35, o.speed * 0.012) + (o.boost ? 0.12 : 0));
  set("birds_forest", (o.menu ? 0.18 : 0.22) * (1 - hi) * (1 - o.sea * 0.6));
  set("wind_trees", 0.12 + 0.05 * (1 - hi));
  set("live_wind", 0.06 + hi * 0.4 + (o.boost ? 0.15 : 0) + Math.min(0.2, o.speed * 0.006), 1200 + hi * 3000);
  surfGain.gain.setTargetAtTime(0.03 + o.sea * 0.35, t, 0.5);
}

type PlayOpt = { vol?: number; rate?: number; pan?: number; delay?: number; jitter?: number };
export function play(name: string, o: PlayOpt = {}) {
  if (!ctx) return;
  const b = bufs.get(name);
  if (!b) return;
  const t = ctx.currentTime + (o.delay ?? 0);
  const s = ctx.createBufferSource();
  s.buffer = b;
  s.playbackRate.value = (o.rate ?? 1) * (1 + (Math.random() - 0.5) * (o.jitter ?? 0.12));
  const g = ctx.createGain();
  g.gain.value = o.vol ?? 1;
  const p = ctx.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, o.pan ?? 0));
  s.connect(g).connect(p).connect(sfxBus);
  s.start(t);
}

function burst(freq: number, q: number, dur: number, vol: number, type: BiquadFilterType = "bandpass", delay = 0, pan = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, t);
  f.frequency.exponentialRampToValueAtTime(freq * 0.4, t + dur);
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  const p = ctx.createStereoPanner();
  p.pan.value = pan;
  s.connect(f).connect(g).connect(p).connect(sfxBus);
  s.start(t, Math.random());
  s.stop(t + dur + 0.05);
}

function tone(freq: number, dur: number, vol: number, type: OscillatorType = "sine", delay = 0, glide = 0, bus?: GainNode) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (glide) o.frequency.exponentialRampToValueAtTime(freq * glide, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(bus ?? sfxBus);
  o.start(t);
  o.stop(t + dur + 0.05);
}

// goccia: sinusoide che sale veloce, come una bolla che scoppia
function drop(f: number, vol: number, delay = 0) {
  tone(f, 0.12, vol, "sine", delay, 2.2);
}

export const sfx = {
  puddle(pan = 0) {
    drop(700 + Math.random() * 500, 0.16);
    play("splash_" + (Math.random() < 0.5 ? 0 : 1), { vol: 0.35, rate: 1.5, pan });
  },
  lakeIn(pan = 0) {
    play("splash_0", { vol: 0.9, rate: 0.75, pan });
    play("splash_1", { vol: 0.6, rate: 1.0, pan, delay: 0.08 });
    burst(500, 0.7, 0.6, 0.25, "lowpass");
    if (Math.random() < 0.55) play("loon_" + (Math.random() < 0.5 ? 0 : 1), { vol: 0.32, delay: 0.5 + Math.random(), jitter: 0.05 });
  },
  gulp() {
    if (!ctx || ctx.currentTime - lastGulp < 0.09) return;
    lastGulp = ctx.currentTime;
    drop(220 + Math.random() * 260, 0.13);
  },
  cut(pan = 0) {
    play("whoosh", { vol: 0.7, rate: 1.2, pan });
    play("splash_1", { vol: 0.9, rate: 0.9, pan, delay: 0.05 });
    tone(196, 0.3, 0.22, "triangle", 0.03, 0.5);
    [523, 784].forEach((f, i) => tone(f, 0.18, 0.08, "sine", 0.08 + i * 0.06));
  },
  hurt(pan = 0) {
    play("thump_0_k", { vol: 0.9, pan });
    play("splash_0", { vol: 0.6, rate: 0.7, pan });
    tone(330, 0.35, 0.16, "sawtooth", 0, 0.45);
  },
  bump(pan = 0) {
    play("hit_soft_0_k", { vol: 0.7, pan });
    play("boing", { vol: 0.12, rate: 1.3, pan });
  },
  absorbOther(pan = 0) {
    play("splash_0", { vol: 1, rate: 0.6, pan });
    play("thump_0_k", { vol: 0.7, rate: 0.8, pan });
    [392, 523, 659, 784].forEach((f, i) => tone(f, 0.25, 0.08, "triangle", 0.05 + i * 0.05));
  },
  far(pan = 0, vol = 0.2) {
    play("splash_" + (Math.random() < 0.5 ? 0 : 1), { vol, rate: 0.8, pan });
  },
  dead() {
    play("thump_0_k", { vol: 1, rate: 0.6 });
    tone(440, 0.7, 0.2, "triangle", 0, 0.35);
    tone(330, 0.9, 0.16, "triangle", 0.25, 0.35);
    play("thunder_0", { vol: 0.25, delay: 0.3, rate: 1.1 });
  },
  beep: (hi = false) => {
    tone(hi ? 880 : 587, hi ? 0.5 : 0.16, 0.2, "triangle");
    if (hi) {
      play("whoosh", { vol: 0.8, rate: 0.9 });
      tone(1318, 0.4, 0.08, "sine", 0.05);
    }
  },
  boost() {
    play("whoosh", { vol: 0.55, rate: 0.8 + Math.random() * 0.2 });
    burst(1200, 0.6, 0.5, 0.2, "highpass");
  },
  rank(up: boolean) {
    if (up) tone(1046 + Math.random() * 200, 0.14, 0.06, "sine");
  },
  hint: () => play("chime", { vol: 0.35, jitter: 0 }),
  ui: () => play("pop_k", { vol: 0.5 }),
  hover: () => play("pop_k", { vol: 0.18, rate: 1.4 }),
  whooshIntro: () => play("whoosh", { vol: 0.9, rate: 0.55, jitter: 0 }),
  eagle: (pan = 0) => play("eagle_" + (Math.random() < 0.5 ? 0 : 1), { vol: 0.22, pan }),
  fish: (pan = 0, vol = 0.25) => play("splash_" + (Math.random() < 0.5 ? 0 : 1), { vol, rate: 1.3, pan }),
  // un torrente caduto dal cielo si schianta sull'isola
  land(pan = 0, vol = 0.5, big = false) {
    play("splash_" + (Math.random() < 0.5 ? 0 : 1), { vol, rate: big ? 0.55 : 0.75, pan });
    if (big) {
      play("thump_0_k", { vol: 1, rate: 0.6, jitter: 0 });
      play("whoosh", { vol: 0.5, rate: 1.4, jitter: 0 });
    }
  },
  fall: () => play("whoosh", { vol: 0.8, rate: 0.45, jitter: 0 }),
  win() {
    [523, 659, 784, 1046, 1318, 1568].forEach((f, i) => tone(f, 0.6, 0.15, "triangle", i * 0.09, 0, musicBus));
    [262, 330, 392].forEach((f) => tone(f, 1.8, 0.08, "sawtooth", 0.55, 0, musicBus));
    play("splash_0", { vol: 1, rate: 0.5 });
    play("chime", { vol: 0.6, delay: 0.5 });
    for (let i = 0; i < 6; i++) burst(3000, 0.4, 0.4, 0.12, "highpass", 0.4 + i * 0.18, (Math.random() - 0.5) * 1.6);
  },
  arrive() {
    [392, 523, 659, 784].forEach((f, i) => tone(f, 0.45, 0.13, "triangle", i * 0.08));
    play("splash_1", { vol: 0.9, rate: 0.6 });
    play("chime", { vol: 0.4, delay: 0.3 });
  },
  otherArrive: (pan = 0) => {
    tone(784, 0.25, 0.05, "sine", 0);
    tone(1046, 0.3, 0.05, "sine", 0.08);
    play("splash_1", { vol: 0.25, pan, rate: 0.8 });
  },
};

// ---------- musica: tappeto + arpeggio di gocce + ritmo che sale con l'intensità ----------
let musicOn = false;
let intensity = 0;
export function setIntensity(v: number) {
  intensity = Math.max(0, Math.min(1, v));
}
export function music(on: boolean) {
  if (!ctx) return;
  musicBus.gain.setTargetAtTime(on ? 0.55 : 0.32, ctx.currentTime, 1.5);
  if (musicOn) return;
  musicOn = true;
  const c = ctx;
  // La maggiore → Fa#m → Re → Mi
  const prog = [
    [220, 277.18, 329.63, 440],
    [185, 220, 277.18, 369.99],
    [146.83, 220, 293.66, 369.99],
    [164.81, 246.94, 329.63, 415.3],
  ];
  const scale = [440, 493.88, 554.37, 659.25, 739.99, 880, 987.77, 1108.73];
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 1100;
  const padG = c.createGain();
  padG.gain.value = 0.11;
  lp.connect(padG).connect(musicBus);
  const voices = prog[0].map((f, i) => {
    const o = c.createOscillator();
    o.type = i % 2 ? "triangle" : "sawtooth";
    o.frequency.value = f;
    o.detune.value = (i - 1.5) * 7;
    const g = c.createGain();
    g.gain.value = i === 0 ? 0.3 : 0.18;
    o.connect(g).connect(lp);
    o.start();
    return o;
  });
  const BPM = 96;
  const step = 60 / BPM / 2; // crome
  let n = 0;
  let next = c.currentTime + 0.1;
  const kick = (t: number, v: number) => {
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.18);
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(g).connect(musicBus);
    o.start(t);
    o.stop(t + 0.3);
  };
  const hat = (t: number, v: number) => {
    const s = c.createBufferSource();
    s.buffer = noiseBuf;
    const f = c.createBiquadFilter();
    f.type = "highpass";
    f.frequency.value = 7000;
    const g = c.createGain();
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    s.connect(f).connect(g).connect(musicBus);
    s.start(t, Math.random());
    s.stop(t + 0.06);
  };
  const pluck = (f: number, t: number, v: number) => {
    const o = c.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(f, t);
    const o2 = c.createOscillator();
    o2.type = "sine";
    o2.frequency.setValueAtTime(f * 3.01, t);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    const g2 = c.createGain();
    g2.gain.value = 0.15;
    o.connect(g).connect(musicBus);
    o2.connect(g2).connect(g);
    o.start(t);
    o2.start(t);
    o.stop(t + 0.5);
    o2.stop(t + 0.5);
  };
  const pattern = [0, 2, 4, 2, 5, 4, 2, 3];
  setInterval(() => {
    while (next < c.currentTime + 0.25) {
      const bar = Math.floor(n / 8) % 4;
      const k = n % 8;
      if (k === 0) voices.forEach((o, i) => o.frequency.setTargetAtTime(prog[bar][i], next, 0.25));
      // arpeggio di gocce, sempre
      if (k % 2 === 0 || intensity > 0.4) pluck(scale[(pattern[k] + bar * 2) % scale.length] * (k % 4 === 3 ? 0.5 : 1), next, 0.05 + intensity * 0.03);
      if (intensity > 0.25 && (k === 0 || k === 4)) kick(next, 0.18 + intensity * 0.2);
      if (intensity > 0.55 && k % 2 === 1) hat(next, 0.04 + intensity * 0.04);
      if (intensity > 0.8 && (k === 2 || k === 6)) kick(next, 0.1);
      next += step;
      n++;
    }
  }, 60);
}

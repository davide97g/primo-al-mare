// Suoni sintetizzati (Web Audio): scroscio che cresce con la velocità, glu-glu dei laghi, schiaffi d'acqua,
// conto alla rovescia, fanfara, e un tappeto musicale leggero.
let ctx: AudioContext | null = null;
let master: GainNode;
let waterGain: GainNode;
let waterLP: BiquadFilterNode;
let musicGain: GainNode;
let noiseBuf: AudioBuffer;
let muted = localStorage.getItem("pam-mute") === "1" || new URLSearchParams(location.search).has("mute");
let lastGulp = 0;

export const isMuted = () => muted;

export function unlock() {
  if (!ctx) {
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession) nav.audioSession.type = "playback";
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.8;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99 * b0 + w * 0.1;
      b1 = 0.6 * b1 + w * 0.4;
      d[i] = (b0 + b1) * 0.6;
    }
    // scroscio continuo
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    waterLP = ctx.createBiquadFilter();
    waterLP.type = "lowpass";
    waterLP.frequency.value = 600;
    waterGain = ctx.createGain();
    waterGain.gain.value = 0;
    src.connect(waterLP).connect(waterGain).connect(master);
    src.start();
    musicGain = ctx.createGain();
    musicGain.gain.value = 0;
    musicGain.connect(master);
    const sil = ctx.createBufferSource();
    sil.buffer = ctx.createBuffer(1, 1, 22050);
    sil.connect(ctx.destination);
    sil.start();
  }
  if (ctx.state !== "running") ctx.resume();
}

export function toggleMute() {
  muted = !muted;
  localStorage.setItem("pam-mute", muted ? "1" : "0");
  if (ctx) master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.05);
  return muted;
}

export function water(speed: number, width: number, on: boolean) {
  if (!ctx) return;
  const t = ctx.currentTime;
  waterGain.gain.setTargetAtTime(on ? 0.12 + Math.min(0.25, speed * 0.008 + width * 0.02) : 0, t, 0.15);
  waterLP.frequency.setTargetAtTime(350 + speed * 55 + width * 60, t, 0.2);
}

function burst(freq: number, q: number, dur: number, vol: number, type: BiquadFilterType = "bandpass", delay = 0) {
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
  s.connect(f).connect(g).connect(master);
  s.start(t, Math.random());
  s.stop(t + dur + 0.05);
}

function tone(freq: number, dur: number, vol: number, type: OscillatorType = "sine", delay = 0, glide = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (glide) o.frequency.exponentialRampToValueAtTime(freq * glide, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

export const sfx = {
  splash: (big = 1) => burst(1800, 0.8, 0.25 + 0.1 * big, 0.35 * big),
  gulp() {
    if (!ctx || ctx.currentTime - lastGulp < 0.11) return;
    lastGulp = ctx.currentTime;
    tone(260 + Math.random() * 260, 0.09, 0.12, "sine", 0, 1.8);
  },
  cut() {
    burst(900, 1.2, 0.35, 0.5);
    tone(140, 0.25, 0.3, "triangle", 0, 0.5);
  },
  hurt() {
    burst(500, 1.5, 0.4, 0.45);
    tone(320, 0.35, 0.2, "sawtooth", 0, 0.4);
  },
  bump: () => burst(700, 2, 0.15, 0.25),
  dead() {
    tone(440, 0.6, 0.25, "triangle", 0, 0.35);
    tone(330, 0.8, 0.2, "triangle", 0.25, 0.35);
    burst(400, 1, 0.9, 0.3, "lowpass", 0.1);
  },
  beep: (hi = false) => tone(hi ? 880 : 520, hi ? 0.45 : 0.18, 0.25, "square"),
  win() {
    [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 0.5, 0.18, "triangle", i * 0.1));
    burst(2500, 0.5, 1.2, 0.25, "highpass", 0.2);
  },
  arrive() {
    [392, 523, 659].forEach((f, i) => tone(f, 0.4, 0.15, "triangle", i * 0.08));
    burst(1500, 0.6, 0.8, 0.3, "bandpass", 0.05);
  },
};

// tappeto: accordi lenti di due onde sfasate, filtrati
let musicOn = false;
export function music(on: boolean) {
  if (!ctx) return;
  musicGain.gain.setTargetAtTime(on ? 0.09 : 0, ctx.currentTime, 1.2);
  if (!on || musicOn) return;
  musicOn = true;
  const chords = [
    [220, 277.2, 329.6, 440],
    [196, 246.9, 293.7, 392],
    [174.6, 220, 261.6, 349.2],
    [196, 246.9, 329.6, 392],
  ];
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 900;
  lp.connect(musicGain);
  const voices = chords[0].map((f, i) => {
    const o = ctx!.createOscillator();
    o.type = i % 2 ? "triangle" : "sawtooth";
    o.frequency.value = f;
    o.detune.value = (i - 1.5) * 6;
    const g = ctx!.createGain();
    g.gain.value = i === 0 ? 0.35 : 0.2;
    o.connect(g).connect(lp);
    o.start();
    return o;
  });
  let k = 0;
  const step = () => {
    if (!ctx) return;
    k = (k + 1) % chords.length;
    const t = ctx.currentTime;
    voices.forEach((o, i) => o.frequency.setTargetAtTime(chords[k][i], t, 0.4));
    // arpeggio d'acqua
    chords[k].forEach((f, i) => tone(f * 2, 0.5, 0.035, "sine", i * 0.25 + 0.5));
  };
  setInterval(step, 4000);
}

// Classifica online: niente login, solo un nick (anche nessuno).
// L'id segreto vive in localStorage ("vg-player", condiviso da tutti i giochi della sfida):
// ai giochi dopo il nick è già pronto, e rinominarsi si porta dietro tutti i punteggi.
// In classifica compare il nick; chi non l'ha messo è "anonimo #TAG" (mai l'id), e "TU" per chi gioca.
const API =
  location.hostname === "videogiochi.davideghiotto.it"
    ? "/api"
    : location.hostname === "localhost"
      ? `http://localhost:${Number(new URLSearchParams(location.search).get("api")) || 8790}/api` // bun ../../videogiochi/scores/server.ts
      : "https://videogiochi.davideghiotto.it/api";
const KEY = "vg-player";

export type Player = { id: string; nick: string | null };
export type Row = { rank: number; tag: string; name: string | null; score: number; floor: number; me?: boolean };
export type Board = {
  rows: Row[];
  total: number;
  me: { tag: string; name: string | null; score: number; rank: number | null } | null;
  next?: { tag: string; name: string | null; score: number; rank: number } | null;
};

// Nome mostrato: il nick, altrimenti "anonimo #TAG".
export const shownName = (r: { tag: string; name: string | null }) => r.name || `anonimo #${r.tag}`;

// Formatta un tempo in centesimi di secondo (es. 3428 -> "34.28 s", 6412 -> "1:04.12").
export function fmtTime(centis: number): string {
  const s = Math.max(0, centis) / 100;
  if (s < 60) return `${s.toFixed(2)} s`;
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(2).padStart(5, "0");
  return `${m}:${rem}`;
}

function uuid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let mem: Player | null = null;
export function player(): Player {
  if (mem) return mem;
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || "null");
    if (p && typeof p.id === "string") return (mem = { id: p.id, nick: p.nick || null });
  } catch {
    /* storage bloccato: giocatore di sessione */
  }
  mem = { id: uuid(), nick: null };
  save();
  return mem;
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(mem));
  } catch {
    /* pazienza */
  }
}

export function cleanNick(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, 16);
}

export function setNick(nick: string) {
  const p = player();
  const n = cleanNick(nick) || null;
  if (n === p.nick) return;
  p.nick = n;
  save();
  fetch(`${API}/players/${p.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nick: n }),
  }).catch(() => {});
}

// Classifica di Primo al Mare: tempo d'arrivo al mare in centesimi di secondo (chi non ci arriva non segna). Vince il più basso.
export const GAME = "primo-al-mare";

// Manda il tempo (centesimi); se la rete manca tiene il migliore (più basso) in sospeso e riprova alla prossima.
// game: GAME (classifica di sempre) o la classifica del giorno (GAME-AAAAMMGG).
export async function submit(score: number, game = GAME): Promise<{ rank: number | null; record: boolean } | null> {
  const p = player();
  const key = `vg-pending-t-${game}`;
  let send = Math.round(score);
  if (send <= 0) return null;
  try {
    const old = Number(localStorage.getItem(key) || 0);
    if (old > 0 && old < send) send = old;
  } catch {
    /* niente */
  }
  try {
    const r = await fetch(`${API}/scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: p.id, game, nick: p.nick, score: send }),
    });
    if (!r.ok) throw new Error(String(r.status));
    try {
      localStorage.removeItem(key);
    } catch {
      /* niente */
    }
    return (await r.json()) as { rank: number | null; record: boolean };
  } catch {
    try {
      localStorage.setItem(key, String(send));
    } catch {
      /* niente */
    }
    return null;
  }
}

export async function board(limit = 5, game = GAME): Promise<Board | null> {
  try {
    const r = await fetch(`${API}/leaderboard/${game}?limit=${limit}&player=${player().id}`);
    if (!r.ok) return null;
    const b = (await r.json()) as Board;
    for (const row of b.rows) row.me = !!b.me && row.tag === b.me.tag;
    return b;
  } catch {
    return null;
  }
}

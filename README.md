# Primo al Mare

Battle royale di torrenti, da un trailer di "giochi che vorrei esistessero" visto su Instagram. Ogni corso d'acqua è
un giocatore: 10 torrenti partono dalle cime di un'isola, l'acqua scende da sola a valle, chi arriva per primo al mare
vince. Bevi laghi e pozzanghere per crescere; se sei più grosso passi sopra gli altri e rubi acqua, se sbatti contro
uno molto più grosso ti assorbe; in salita e con l'ondata evapori, e se resti a secco sei fuori. Contro i bot o online.

Gioca: https://videogiochi.davideghiotto.it/primo-al-mare/

- `src/world.ts`: l'isola procedurale con seme. Dieci forme, ognuna con colori, neve, sabbia e boschi suoi (`look`):
  Isola dei Picchi, Catena del Drago, Altopiano dei Laghi, Il Vulcano, L'Anello, Il Gran Canyon, Le Terrazze, Terra
  dei Fiordi, Le Due Sorelle, L'Arcipelago. Poi
  laghi trovati riempiendo le conche (priority flood), campo "distanza dal mare" (Dijkstra, la salita costa), pozzanghere,
  partenze alla stessa distanza dal mare.
- `src/race.ts`: la gara, logica pura: fisica dell'acqua (pendenza, trascinamento a valle, evaporazione), laghi che si
  svuotano, scontri vicino alle teste dopo 10 secondi, scie libere dietro la schiuma. Scontri su griglia (taglio, rimbalzo, assorbimento), bot (seguono il campo, deviano sui laghi, evitano i più
  grossi), classifica.
- `src/terrain.ts`: terreno a colori per quota e pendenza, mare con bassi fondali e schiuma sulla riva, laghi che
  calano mentre li bevi, boschi e massi instanziati, cielo.
- `src/drop.ts`: la partenza. Prima si sceglie dove cadere (vista dall'alto, si tocca un punto e si prende il posto del
  bot che c'era; online lo decide il server, messaggio `spot`, e i posti delle persone non si rubano), poi tutti i 10
  torrenti piovono dal cielo insieme (gocce con la scia, 3 s, conto alla rovescia) e si schiantano sull'isola: lì parte
  la gara.
- `src/streams.ts`: un nastro d'acqua per torrente che scorre e si allarga, testa schiumosa, spruzzi.
- `src/map2d.ts`: rilievo 2D, minimappa (direzione in alto) e mappa grande con tutti i corsi. Le miniature del menu
  (seme 1) sono già pronte in `public/maps/`: `bun tools/thumbs.ts 200` le rifà dopo aver toccato le forme.
- `src/daily.ts`: l'isola del giorno (ora di Roma): ogni 10 giorni tutte e 10 le isole in ordine rimescolato, con un
  seme suo. È quella della partita veloce online e l'unica che conta in classifica; le altre sono allenamento.
- `src/audio.ts`: tutto Web Audio (scroscio, glu-glu, tagli, fanfara, tappeto).

```sh
bun run dev     # build + http://localhost:5411
bun run check   # typecheck
bun run sim     # gare intere senza grafica, giocatore col pilota automatico
bun run shot    # screenshot in Chromium headless (shots/)
```

Comandi: ← → o A D sterzi, SPAZIO ondata, M mappa, P pausa. Telefono: cursore e tasto ONDATA nella barra sotto.
Per i test: `?map=<id>` (allenamento), `?seed=N`, `?bot` (pilota automatico), `?play` (salta il menu), `?intro`,
`?t=S` (salta avanti S secondi), `?touch`, `?mute`, `?lite`, `?noshadow`, `?cam=x,y,z,tx,ty,tz`.

## Online

La gara gira sul server (`server/mare.ts`, autorevole): i client mandano solo sterzo e ondata e ricevono 15 stati al
secondo (9 byte a torrente), interpolati con 120 ms di ritardo. **Online** = partita veloce (stanza pubblica, parte dopo
20 s o con 10 persone, i bot riempiono i 10 posti); **Stanza con amici** = codice di 4 lettere, link `?stanza=CODE`,
l'host sceglie l'isola e dà il via. Chi esce lascia il torrente a un bot.

- `bun run server` (porta 8799) e `bun run online`: prova con due client finti; `bun tools/online-shot.ts`: due browser
  headless nella stessa stanza.
- Sul sito: `bun run server:build`, poi copia `server-dist/mare.js` in `videogiochi/mare/primo-al-mare.js` e `dist/` in
  `videogiochi/public/primo-al-mare/` (servizio `mare` nel compose, nginx `/mare/`).
- Classifica della serie (`primo-al-mare`): i litri che porti al mare sull'isola del giorno, vince il più alto; in
  più la classifica del giorno `primo-al-mare-AAAAMMGG`, quella mostrata a fine gara. `?cover` nasconde
  l'interfaccia per le foto.

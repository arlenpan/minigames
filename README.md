# Minigames

Quick party games for friends, played in real time over WebSockets.

| Game | Path | Players |
| --- | --- | --- |
| **A to Z**: name a thing for every letter of the alphabet before anyone else | `/a-to-z/` | 1–8 online, or pass-and-play at `/a-to-z/local.html` |

## Run it

```bash
npm install
npm start          # http://localhost:3000  (PORT sets the port)
```

## How it fits together

```
server.js                 HTTP static files + WebSocket router (/ws/<game-id>)
public/index.html         landing page; reads public/games.json
public/games.json         the list of games shown on the landing page
games/<id>/game.js        a game's server logic: exports { id, connection(ws), sweep() }
public/<id>/              that game's browser client
```

The server is authoritative: it keeps rooms in memory, runs turn timers,
draws categories and decides which answers count. Clients only send intents
(`spin`, `answer`, `reject`…) and render the state the server broadcasts.

**Adding a game:** create `games/<id>/game.js` and `public/<id>/index.html`,
register the module in the `GAMES` list in `server.js`, and add an entry to
`public/games.json`.

## A to Z rules

Based on the electronic handheld game of the same name.

1. Everyone starts with all 26 letters lit; players take turns.
2. On your turn, spin for a category; after 3 seconds your clock runs (30 s by default).
3. Type answers that fit, or say them out loud and tap the letter on the unit
   (handy on a voice call; tap again to undo). Each answer switches off the letter it starts with.
   A multi-word name can use any of its initials you still have; leading
   "The", "A" and "An" don't count.
4. A letter can be used once per game, and an answer can be said once per game.
5. Other players can **Challenge** an answer; it's struck and its letter relights.
6. First player to switch off all 26 letters wins.

Host options: timer (15–90 s), *lightning finish* (timer halves once anyone has
5 or fewer letters), and *easy Q/X/Z* (an answer containing one of those can claim it).

The category list is this project's own.

## Deploy

Any host that runs a long-lived Node process with WebSockets works:
Render, Railway, Fly.io, Koyeb, or a small VPS. Serverless function
hosts (Vercel, Netlify functions) don't.

- **Render:** New → Blueprint → pick this repo (`render.yaml` sets it up), or
  New → Web Service with build `npm ci` and start `npm start`.
- **Run exactly one instance.** Rooms live in memory; a restart ends games in progress.
- Behind HTTPS the client uses `wss://` automatically. Health check: `GET /healthz`.

## Test

```bash
npm i --no-save playwright && npx playwright install chromium   # once
npm test   # 3 browsers play a full game against a live server
```

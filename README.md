# Minigames

Quick party games for friends, played in real time over WebSockets.

| Game | Path | Players |
| --- | --- | --- |
| **A to Z**: name a thing for every letter of the alphabet before anyone else | `/a-to-z/` | 2–6 online, or pass-and-play on one device at `/a-to-z/local.html` |
| **Deadeye**: hold'em with no suits where you can call out a hand to make it lose | `/deadeye/` | 2–6 online |
| **Hold Out**: a blind auction paid in time; hold the button longest to win the round | `/hold-out/` | 2–8 online |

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

Follows the official rules of the Fundex *A to Z Electronic* handheld, adapted for online play.

1. 2–6 players or teams. Everyone starts with all 26 letters lit; player 1 goes first.
2. On your turn, spin for a category; after a 3-second lead-in, you have **30 seconds**.
3. Call out things that fit. Type each one, or say it out loud and tap its first
   letter; that letter goes dark. Tap again to relight a mistake.
4. Two-word answers count for one letter only: "Abraham Lincoln" is A or L, not both.
5. Dark letters stay dark for the rest of the game.
6. **Steal turn** (red unit): pick an opponent; for 15 seconds each answer turns one of
   their dark letters back on.
7. **Free turn** (green unit): switch off any one of your letters; your turn ends.
8. First to switch off all 26 letters wins.

Pass-and-play follows the same rules, packs and house rules on a single device; as on
the handheld, another player reads the category aloud and presses **Go** to start the timer.

Online additions: other players can **Challenge** an answer (its letter relights), and an
offline player's turn is skipped after 15 seconds.

The official sheet doesn't say how often Steal and Free turns come up. Here, from
round 2, 1 turn in 5 is a Steal turn; otherwise about 1 turn in 10 is a Free turn.

### Category packs

The host picks any mix of packs in the lobby and can add their own categories (one per
line, up to 100). Categories shared by two packs are only used once.

| Pack | Categories | Flavour |
| --- | --- | --- |
| Classic | 56 | The everyday mix (default) |
| Around the world | 30 | Geography, in the spirit of City, Country, River |
| Silly | 30 | Whimsical prompts: excuses, wizards, bad ideas |
| Food & drink | 30 | Breakfast to cocktails |
| Pop culture | 30 | Films, songs, TV, games |
| Nature & science | 30 | Creatures, plants, space, labs |
| Kids | 30 | Simple and friendly |
| Holidays & seasons | 30 | Winter, summer, spooky, romantic |
| Everyday life | 30 | Home, work, junk drawers |
| Sports & games | 30 | Teams, kit, things you play |

Packs live in `public/a-to-z/packs.js`, one file shared by the server and the
pass-and-play page; adding a pack is a new entry in that array.

House rules (off by default): other timer lengths, *lightning finish* (timer halves
once anyone has 5 or fewer letters), *easy Q/X/Z* (an answer containing one of those
can claim it). The category list is this project's own, not the official cards.

## Deadeye rules

A poker variant built around one twist: before the showdown, every player may call out a hand,
and any hand that was called out loses.

1. 40 cards, four each of 1–10. No suits, so no flushes. Everyone starts with 60 chips
   (30 or 100 in the lobby).
2. Each hand everyone antes 1, gets 2 private cards, and 2 shared cards are turned up.
   Betting round, then 2 more shared cards, then a second betting round.
3. Check, bet, call, raise or fold. Nobody can put more into a hand than the smallest stack at
   the table, so there are never side pots.
4. **Call-outs:** starting left of the dealer, each player still in names one hand by kind and
   top number ("Straight to 8", "Pair of 7s", "Full house, 6s full") or holds fire.
5. **Showdown:** your hand is the best 5 of your 2 cards plus the 4 shared ones. Hands that
   exactly match a call-out lose; the best hand left takes the pot. If every hand was
   called out, the pot is split. Ties go to the higher cards, then the higher private card.
6. Reach the bank target (75 by default) to cash out safely; the order players bank sets the
   places. Running out of chips knocks you out. The last player left at the table loses.

Hands, best first: four of a kind, full house, straight, three of a kind, two pair, pair, high
card. The hand logic is in `public/deadeye/hands.js`, shared by the server and the page.

## Hold Out rules

1. Everyone gets the same secret time bank for the whole game (10 minutes by default; 2 or
   5 in the lobby) and plays 19 rounds (or 9 or 13).
2. Each round everyone presses and holds the button (mouse, finger or space bar). Once
   everyone is holding, or after 15 seconds, a 5-second countdown starts.
3. Letting go during the countdown sits the round out for free. After it, holding drains
   your bank; letting go sets your bid. Running out lets go for you.
4. Longest hold wins the round's point. Releases within 0.1 s of each other at the top are
   a tie, and nobody scores.
5. Nobody sees who is still holding or anyone else's bank. Most points wins; ties go to
   more time left. Every bid is revealed at the end.

House rule: *blind* hides your own clock and bank too, until the end.

The server timestamps every press and release, so a slow connection shifts your bid by
its lag. A player who disconnects while holding is treated as letting go.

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
npm test   # browsers play full games online (incl. forced Steal and Free turns) and pass-and-play
```

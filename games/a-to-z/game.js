'use strict';
// A to Z: the WebSocket game logic. The server is authoritative: it owns
// rooms, turn order, the timer, category draws and which letters each
// player has left. Mounted by ../../server.js at /ws/a-to-z.

const crypto = require('crypto');
const PACKS = require('./packs');
// identifies this deploy; open pages reload when it changes (Render sets RENDER_GIT_COMMIT)
const VERSION = (process.env.RENDER_GIT_COMMIT || String(Date.now())).slice(0, 12);
const PACK_IDS = new Set(PACKS.map(p => p.id));
// what the lobby shows for each pack
const PACK_INFO = PACKS.map(p => ({ id: p.id, name: p.name, blurb: p.blurb, count: p.cats.length, sample: p.cats.slice(0, 3).map(x => x[0]) }));
const MAX_CUSTOM = 100;

const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const MAX_PLAYERS = 6;              // official: 2 to 6 players or teams
const CATEGORY_LEAD_MS = 3000;     // category shown before the clock starts
const TIMEUP_MS = 4000;            // pause between turns
const OFFLINE_SKIP_MS = 15000;     // skip an absent player's turn after this
const ROOM_TTL_MS = 30 * 60 * 1000;
// chance a turn (from round 2) is a Steal turn; A2Z_STEAL_ODDS overrides it for tests
const STEAL_ODDS = process.env.A2Z_STEAL_ODDS !== undefined ? +process.env.A2Z_STEAL_ODDS : 0.2;
const FREE_ODDS = process.env.A2Z_FREE_ODDS !== undefined ? +process.env.A2Z_FREE_ODDS : 0.1;
const STEAL_SECONDS = 15;          // a Steal turn's clock, as on the handheld

// ---------- helpers ----------
const rooms = new Map();
const rid = (n = 16) => crypto.randomBytes(n).toString('hex');
const CODE_CHARS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels: no accidental words
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
const cleanCategory = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 50);
const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

// The letter an answer claims: the first letter of its first word that is
// still available, so "Abraham Lincoln" gives A or L but never both. With the
// easy Q/X/Z house rule on, an answer may also claim Q, X or Z if it merely
// contains it.
function claimLetter(text, lit, easy) {
  let words = norm(text).split(/[^A-Z0-9]+/).filter(Boolean);
  for (const w of words) if (/^[A-Z]/.test(w) && lit.has(w[0])) return w[0];
  if (easy) { const all = words.join(''); for (const c of 'QXZ') if (all.includes(c) && lit.has(c)) return c; }
  return null;
}

// ---------- rooms ----------
function createRoom() {
  const room = {
    code: newCode(), players: [], hostId: null,
    settings: { time: 30, lightning: false, easy: false, steal: true, free: true, packs: ['classic'], custom: [] },
    state: 'lobby', cur: 0, round: 1, cat: null, endsAt: 0, rerolled: false,
    turn: [], history: [], used: new Set(), deck: [], winner: null,
    timer: null, skipTimer: null, lastActive: Date.now(), turnLen: 30, steal: null, free: false, cats: [],
  };
  rooms.set(room.code, room);
  return room;
}
const curPlayer = r => r.players[r.cur];
const online = r => r.players.filter(p => p.sockets.size);

// ---------- steal turns ----------
// On a Steal turn the current player picks an opponent and, for 15 seconds,
// each answer turns one of that opponent's switched-off letters back on.
const victims = r => r.players.filter(p => p !== curPlayer(r) && p.on.size < 26);
const victim = r => r.steal && r.players.find(p => p.id === r.steal.victim);
// letters an answer may claim this turn
function pool(room) {
  if (!room.steal) return curPlayer(room).on;
  const v = victim(room);
  return new Set(v ? L.filter(x => !v.on.has(x)) : []);
}
function apply(room, letter) {
  if (room.steal) victim(room)?.on.add(letter); else curPlayer(room).on.delete(letter);
}
function revert(room, a) {
  if (room.steal) victim(room)?.on.delete(a.letter); else curPlayer(room).on.add(a.letter);
  if (a.key) room.used.delete(a.key);
}

function snapshot(room, you) {
  const c = room.cat !== null && !['lobby', 'ready'].includes(room.state) ? room.cats[room.cat] : null;
  return {
    t: 'state', now: Date.now(), you, v: VERSION,
    code: room.code, host: room.hostId, settings: room.settings,
    state: room.state, cur: room.cur, round: room.round, endsAt: room.endsAt, turnLen: room.turnLen,
    rerolled: room.rerolled, winner: room.winner,
    steal: room.steal && { victim: room.steal.victim }, free: room.free,
    cat: c && { n: room.cat + 1, name: c[0], hint: c[1], pack: c[2] },
    packs: PACK_INFO,
    players: room.players.map(p => ({ id: p.id, name: p.name, online: p.sockets.size > 0, left: L.filter(x => p.on.has(x)).join('') })),
    turn: room.turn,
    history: room.history.slice(-40),
  };
}
function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players) for (const ws of p.sockets) send(ws, snapshot(room, p.id));
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function clearTimers(room) { clearTimeout(room.timer); room.timer = null; }

function drawCat(room) {
  if (!room.deck.length) room.deck = shuffle(room.cats.map((_, i) => i));
  return room.deck.pop();
}
function turnTime(room) {
  const s = room.settings;
  if (room.steal) return STEAL_SECONDS;
  return s.lightning && room.players.some(p => p.on.size <= 5) ? Math.max(10, Math.round(s.time / 2)) : s.time;
}

// The game's category list: every chosen pack plus the host's own categories,
// each as [name, hint, pack name]. Falls back to Classic if nothing is chosen.
function buildCats(settings) {
  const out = [], seen = new Set();
  const add = (n, h, pack) => { const k = n.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push([n, h, pack]); } };
  for (const p of PACKS) if (settings.packs.includes(p.id)) for (const [n, h] of p.cats) add(n, h, p.name);
  for (const n of settings.custom) add(n, '', 'Custom');
  return out.length ? out : PACKS[0].cats.map(([n, h]) => [n, h, PACKS[0].name]);
}

function startGame(room) {
  clearTimers(room);
  for (const p of room.players) p.on = new Set(L);
  room.cats = buildCats(room.settings);
  Object.assign(room, { state: 'ready', round: 1, cat: null, turn: [], history: [], used: new Set(), winner: null, deck: shuffle(room.cats.map((_, i) => i)) });
  room.cur = 0; // player 1 goes first
  beginTurn(room);
}
function beginTurn(room) {
  room.state = 'ready'; room.cat = null; room.turn = []; room.rerolled = false; room.endsAt = 0;
  room.used = new Set(); // an answer can't score twice in one turn
  room.steal = room.settings.steal && room.round > 1 && victims(room).length && Math.random() < STEAL_ODDS
    ? { victim: null } : null;
  // Free turn: switch off any one of your letters, then the turn ends
  room.free = !room.steal && room.settings.free && Math.random() < FREE_ODDS;
  armSkip(room);
  broadcast(room);
}
function spin(room) {
  clearTimers(room);
  room.cat = drawCat(room);
  room.turnLen = turnTime(room);
  room.state = 'category';
  room.endsAt = Date.now() + CATEGORY_LEAD_MS;
  room.timer = setTimeout(() => run(room), CATEGORY_LEAD_MS);
  broadcast(room);
}
function run(room) {
  room.state = 'running';
  room.endsAt = Date.now() + room.turnLen * 1000;
  room.timer = setTimeout(() => timeUp(room), room.turnLen * 1000);
  broadcast(room);
}
function timeUp(room) {
  clearTimers(room);
  room.state = 'timeup';
  room.endsAt = Date.now() + TIMEUP_MS;
  room.timer = setTimeout(() => advance(room), TIMEUP_MS);
  broadcast(room);
}
function advance(room) {
  clearTimers(room);
  const n = room.players.length;
  if (!n) return;
  // archive the finished turn's answers
  const who = room.players[room.cur]?.name, from = victim(room)?.name || null;
  for (const a of room.turn) room.history.push({ who, text: a.text, letter: a.letter, rejected: a.rejected, from, free: !!a.free });
  room.turn = [];
  // next player who is online; if nobody is, just take the next seat
  let next = room.cur;
  for (let i = 1; i <= n; i++) {
    const j = (room.cur + i) % n;
    if (room.players[j].sockets.size) { next = j; break; }
    if (i === n) next = (room.cur + 1) % n;
  }
  if (next <= room.cur) room.round++;
  room.cur = next;
  beginTurn(room);
}
// If the player whose turn it is has dropped, move on after a grace period.
function armSkip(room) {
  clearTimeout(room.skipTimer);
  room.skipTimer = setTimeout(() => {
    const p = curPlayer(room);
    if (!p || p.sockets.size || !['ready', 'category', 'running'].includes(room.state)) return;
    if (!online(room).length) return; // everyone gone: leave the room paused
    if (room.state === 'running') timeUp(room); else advance(room);
  }, OFFLINE_SKIP_MS);
}
function win(room, p) {
  clearTimers(room);
  room.state = 'won';
  room.winner = p.id;
  room.endsAt = 0;
  broadcast(room);
}
function removePlayer(room, id) {
  const i = room.players.findIndex(p => p.id === id);
  if (i < 0) return;
  const [p] = room.players.splice(i, 1);
  for (const ws of p.sockets) { ws.player = null; send(ws, { t: 'kicked' }); }
  if (room.hostId === id) room.hostId = (online(room)[0] || room.players[0] || {}).id || null;
  if (!room.players.length) { clearTimers(room); rooms.delete(room.code); return; }
  // the target of a Steal turn left: the turn ends (or, before picking, stops being a steal)
  if (room.steal && room.steal.victim === id) {
    room.steal = null; room.turn = [];
    if (['category', 'running'].includes(room.state)) timeUp(room);
  }
  if (room.steal && !room.steal.victim && !victims(room).length) room.steal = null;
  if (room.state === 'lobby' || room.state === 'won') { room.cur = 0; return broadcast(room); }
  if (i < room.cur) { room.cur--; return broadcast(room); }
  if (i === room.cur) { room.turn = []; room.cur = (room.cur - 1 + room.players.length) % room.players.length; return advance(room); }
  broadcast(room);
}

// The answer giver takes an answer back: it disappears from the turn.
function withdraw(room, a) {
  revert(room, a);
  room.turn.splice(room.turn.indexOf(a), 1);
  room.turn.forEach((x, i) => { x.i = i; });
}

// ---------- messages ----------
function handle(ws, msg) {
  const t = msg && msg.t;
  if (t === 'create' || t === 'join') {
    const name = cleanName(msg.name);
    if (!name) return send(ws, { t: 'error', msg: 'Pick a name first.' });
    let room;
    if (t === 'create') room = createRoom();
    else {
      room = rooms.get(String(msg.code || '').toUpperCase().trim());
      if (!room) return send(ws, { t: 'error', msg: 'No room with that code.' , fatal: true });
    }
    if (ws.player) detach(ws);
    let p = msg.token && room.players.find(x => x.token === msg.token);
    if (!p) {
      if (room.players.length >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'That room is full.', fatal: true });
      let nm = name, k = 2;
      while (room.players.some(x => x.name.toLowerCase() === nm.toLowerCase())) nm = `${name.slice(0, 13)} ${k++}`;
      p = { id: rid(6), token: rid(), name: nm, on: new Set(L), sockets: new Set() };
      room.players.push(p);
    }
    if (!room.hostId) room.hostId = p.id;
    p.sockets.add(ws);
    ws.player = p; ws.room = room;
    send(ws, { t: 'joined', code: room.code, token: p.token, id: p.id, v: VERSION });
    return broadcast(room);
  }

  const room = ws.room, p = ws.player;
  if (!room || !p) return send(ws, { t: 'error', msg: 'Join a room first.' });
  const isHost = room.hostId === p.id, isCur = curPlayer(room) === p;

  switch (t) {
    case 'settings': {
      if (!isHost || room.state !== 'lobby') return;
      const s = msg.settings || {};
      if ([15, 30, 45, 60, 90].includes(+s.time)) room.settings.time = +s.time;
      if (typeof s.lightning === 'boolean') room.settings.lightning = s.lightning;
      if (typeof s.easy === 'boolean') room.settings.easy = s.easy;
      if (typeof s.steal === 'boolean') room.settings.steal = s.steal;
      if (typeof s.free === 'boolean') room.settings.free = s.free;
      if (Array.isArray(s.packs)) room.settings.packs = [...new Set(s.packs.filter(x => PACK_IDS.has(x)))];
      if (typeof s.custom === 'string') {
        const seen = new Set();
        room.settings.custom = s.custom.split('\n').map(cleanCategory).filter(x => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())).slice(0, MAX_CUSTOM);
      }
      return broadcast(room);
    }
    case 'start':
      if (!isHost || !['lobby', 'won'].includes(room.state)) return;
      return startGame(room);
    case 'lobby':
      if (!isHost || room.state !== 'won') return;
      clearTimers(room); room.state = 'lobby'; room.winner = null;
      return broadcast(room);
    case 'spin':
      if (!isCur || room.state !== 'ready' || room.free || (room.steal && !room.steal.victim)) return;
      return spin(room);
    case 'victim': {
      if (!isCur || room.state !== 'ready' || !room.steal || room.steal.victim) return;
      const v = victims(room).find(x => x.id === msg.id);
      if (!v) return;
      room.steal.victim = v.id;
      return spin(room);
    }
    case 'free': {
      if (!isCur || room.state !== 'ready' || !room.free) return;
      const letter = String(msg.letter || '').toUpperCase();
      if (!p.on.has(letter)) return;
      p.on.delete(letter);
      room.turn.push({ i: 0, text: '', letter, key: null, rejected: false, by: null, free: true });
      if (!p.on.size) return win(room, p);
      return timeUp(room);
    }
    case 'answer': {
      if (!isCur || room.state !== 'running') return;
      const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!text) return;
      const key = norm(text).replace(/[^A-Z0-9]/g, '');
      if (!key) return send(ws, { t: 'nope', msg: 'That needs letters.' });
      if (room.used.has(key)) return send(ws, { t: 'nope', msg: `“${text}” already scored this turn.` });
      const letter = claimLetter(text, pool(room), room.settings.easy);
      if (!letter) return send(ws, { t: 'nope', msg: room.steal
        ? `${victim(room)?.name || 'They'} hasn’t used any letter in “${text}”.`
        : `No unused letter in “${text}”.` });
      apply(room, letter);
      room.used.add(key);
      room.turn.push({ i: room.turn.length, text, letter, key, rejected: false, by: null });
      if (!room.steal && !p.on.size) return win(room, p);
      return broadcast(room);
    }
    case 'mark': {
      // tap a letter on the unit: the answer was said out loud, nothing typed.
      // Tapping a letter you switched off this turn switches it back on.
      if (!isCur || room.state !== 'running') return;
      const letter = String(msg.letter || '').toUpperCase();
      if (!L.includes(letter)) return;
      const a = room.turn.find(x => x.letter === letter && !x.rejected);
      if (!a && pool(room).has(letter)) {
        apply(room, letter);
        room.turn.push({ i: room.turn.length, text: '', letter, key: null, rejected: false, by: null });
        if (!room.steal && !p.on.size) return win(room, p);
        return broadcast(room);
      }
      if (!a) return;
      withdraw(room, a);
      return broadcast(room);
    }
    case 'reject': {
      // any player can challenge an answer from the current turn; the answer
      // giver can also withdraw their own
      if (!['running', 'timeup'].includes(room.state)) return;
      const a = room.turn[msg.i | 0];
      if (!a || a.rejected || a.free) return;
      if (curPlayer(room) === p) { withdraw(room, a); return broadcast(room); }
      a.rejected = true; a.by = p.name;
      revert(room, a);
      return broadcast(room);
    }
    case 'endturn':
      if (!(isCur || isHost) || room.state !== 'running') return;
      return timeUp(room);
    case 'skip':
      if (!isHost || !['ready', 'category'].includes(room.state)) return;
      return advance(room);
    case 'kick':
      if (!isHost || msg.id === p.id) return;
      return removePlayer(room, msg.id);
    case 'leave':
      return removePlayer(room, p.id);
    case 'ping':
      return send(ws, { t: 'pong', now: Date.now() });
  }
}
function detach(ws) {
  const p = ws.player, room = ws.room;
  ws.player = null; ws.room = null;
  if (!p || !room) return;
  p.sockets.delete(ws);
  if (!p.sockets.size) {
    if (room.hostId === p.id && online(room).length) room.hostId = online(room)[0].id;
    if (curPlayer(room) === p) armSkip(room);
  }
  broadcast(room);
}

// ---------- connections ----------
function connection(ws) {
  send(ws, { t: 'hello', v: VERSION });
  ws.bucket = { n: 0, at: Date.now() };
  ws.on('message', data => {
    const now = Date.now(), b = ws.bucket;
    if (now - b.at > 1000) { b.n = 0; b.at = now; }
    if (++b.n > 30) return; // rate limit: 30 messages a second
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    try { handle(ws, msg); } catch (e) { console.error(e); }
  });
  ws.on('close', () => detach(ws));
}
// drop abandoned rooms
function sweep() {
  const now = Date.now();
  for (const [code, room] of rooms) if (!online(room).length && now - room.lastActive > ROOM_TTL_MS) { clearTimers(room); clearTimeout(room.skipTimer); rooms.delete(code); }
}

module.exports = { id: 'a-to-z', connection, sweep, claimLetter, stats: () => ({ rooms: rooms.size }) };

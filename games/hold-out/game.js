'use strict';
// Hold Out: a blind auction paid in time. Each round everyone presses and
// holds; letting go during the countdown sits the round out for free. After
// that, holding drains your hidden time bank, and whoever holds longest wins
// the round's point. Nobody sees who is still holding or anyone else's bank.
// The server is authoritative and timestamps every press and release.
// Mounted by ../../server.js at /ws/hold-out.

const crypto = require('crypto');
const VERSION = (process.env.RENDER_GIT_COMMIT || String(Date.now())).slice(0, 12);

const MAX_PLAYERS = 8;
const MIN_PLAYERS = 2;
const ms = (k, d) => (process.env[k] !== undefined ? +process.env[k] : d);
const COUNTDOWN_MS = ms('HOLDOUT_COUNTDOWN_MS', 5000); // free window to let go
const READY_MS = ms('HOLDOUT_READY_MS', 15000);        // time to press before a round starts anyway
const RESULT_MS = ms('HOLDOUT_RESULT_MS', 4000);       // result on screen before the next round
const TIE_MS = 100;                                   // releases this close together are a tie
const ROOM_TTL_MS = 30 * 60 * 1000;
const ROUNDS = [9, 13, 19];
const BANKS = [2, 5, 10]; // minutes

// ---------- helpers ----------
const rooms = new Map();
const rid = (n = 16) => crypto.randomBytes(n).toString('hex');
const CODE_CHARS = 'BCDFGHJKLMNPQRSTVWXZ';
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
const bankMs = room => +process.env.HOLDOUT_BANK_MS || room.settings.bank * 60000;

function createRoom() {
  const room = {
    code: newCode(), players: [], hostId: null,
    settings: { rounds: 19, bank: 10, blind: false },
    state: 'lobby', round: 0, endsAt: 0, startAt: 0, timer: null,
    result: null, history: [], standings: null, lastActive: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}
const online = r => r.players.filter(p => p.sockets.size);
// who can take part in a round: here, in the game, with time left
const eligible = r => r.players.filter(p => p.playing && p.sockets.size && p.bank > 0);

function snapshot(room, you) {
  const me = room.players.find(p => p.id === you);
  const over = room.state === 'over';
  const blind = room.settings.blind && !over;
  return {
    t: 'state', now: Date.now(), you, v: VERSION,
    code: room.code, host: room.hostId, settings: room.settings,
    options: { rounds: ROUNDS, bank: BANKS },
    state: room.state, round: room.round, endsAt: room.endsAt, startAt: room.startAt,
    // during the ready phase everyone may see how many are set; after that, nothing
    holding: room.state === 'ready' ? eligible(room).filter(p => p.holding).length : null,
    waitingFor: room.state === 'ready' ? eligible(room).length : null,
    result: room.result,
    standings: room.standings,
    history: over ? room.history : room.history.map(h => ({ round: h.round, winner: h.winner, name: h.name, tie: h.tie, none: h.none })),
    me: me && {
      broke: me.playing && me.bank <= 0,
      bank: blind ? null : me.bank, holding: me.holding, in: me.in, out: me.out,
      bid: blind ? null : me.bid, bids: blind ? null : me.bids,
    },
    players: room.players.map(p => ({
      id: p.id, name: p.name, online: p.sockets.size > 0, tokens: p.tokens, playing: p.playing,
      bank: over ? p.bank : undefined,
    })),
  };
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players) for (const ws of p.sockets) send(ws, snapshot(room, p.id));
}
function clearTimers(room) {
  clearTimeout(room.timer); room.timer = null;
  for (const p of room.players) { clearTimeout(p.timer); p.timer = null; }
}

// ---------- game flow ----------
function startGame(room) {
  clearTimers(room);
  for (const p of room.players) Object.assign(p, { playing: true, tokens: 0, bank: bankMs(room), bids: [], holding: false, in: false, out: false, bid: null });
  Object.assign(room, { round: 0, history: [], standings: null, result: null });
  nextRound(room);
}
function nextRound(room) {
  clearTimers(room);
  if (room.round >= room.settings.rounds || !room.players.some(p => p.playing && p.bank > 0)) return endGame(room);
  room.round++;
  room.result = null;
  room.state = 'ready';
  room.endsAt = Date.now() + READY_MS;
  for (const p of room.players) Object.assign(p, { in: false, out: false, bid: null });
  room.timer = setTimeout(() => startCountdown(room), READY_MS);
  if (!maybeCountdown(room)) broadcast(room);
}
// the countdown starts as soon as everyone who can play is holding
function maybeCountdown(room) {
  const el = eligible(room);
  if (room.state === 'ready' && el.length && el.every(p => p.holding)) { startCountdown(room); return true; }
  return false;
}
function startCountdown(room) {
  clearTimers(room);
  room.state = 'countdown';
  for (const p of room.players) { p.in = p.playing && p.holding && p.bank > 0 && p.sockets.size > 0; p.out = !p.in; }
  if (!room.players.some(p => p.in)) return resolve(room);
  room.endsAt = Date.now() + COUNTDOWN_MS;
  room.timer = setTimeout(() => startAuction(room), COUNTDOWN_MS);
  broadcast(room);
}
function startAuction(room) {
  clearTimers(room);
  room.state = 'auction';
  room.startAt = Date.now();
  room.endsAt = 0;
  const bidders = room.players.filter(p => p.in && p.holding);
  for (const p of room.players) if (p.in && !p.holding) { p.in = false; p.out = true; }
  if (!bidders.length) return resolve(room);
  // nobody can bid more time than they have left
  for (const p of bidders) p.timer = setTimeout(() => release(room, p, room.startAt + p.bank), p.bank);
  broadcast(room);
}
// a release (or running out of time, or dropping) during a round
function release(room, p, at = Date.now()) {
  if (!p.holding) return;
  p.holding = false;
  if (room.state === 'ready') return broadcast(room);
  if (room.state === 'countdown') { p.in = false; p.out = true; return broadcast(room); }
  if (room.state !== 'auction' || !p.in || p.bid !== null) return;
  clearTimeout(p.timer); p.timer = null;
  p.bid = Math.min(p.bank, Math.max(0, at - room.startAt));
  p.bank -= p.bid;
  if (room.players.some(x => x.in && x.bid === null)) return send1(p, room);
  resolve(room);
}
function send1(p, room) { for (const ws of p.sockets) send(ws, snapshot(room, p.id)); }

function resolve(room) {
  clearTimers(room);
  const bids = room.players.filter(p => p.in && p.bid !== null).sort((a, b) => b.bid - a.bid);
  for (const p of room.players) p.bids.push(p.in ? p.bid : null);
  let h;
  if (!bids.length) h = { round: room.round, none: true, text: 'Nobody bid this round.' };
  else if (bids.length > 1 && bids[0].bid - bids[1].bid < TIE_MS) h = { round: room.round, tie: true, text: 'A tie at the top: nobody wins this round.' };
  else {
    bids[0].tokens++;
    h = { round: room.round, winner: bids[0].id, name: bids[0].name, text: `${bids[0].name} wins round ${room.round}.` };
  }
  // the full bids are kept for the end of the game
  h.bids = room.players.filter(p => p.in).map(p => ({ id: p.id, name: p.name, bid: p.bid }));
  room.history.push(h);
  room.result = { text: h.text, winner: h.winner || null, tie: !!h.tie, none: !!h.none };
  room.state = 'result';
  room.endsAt = Date.now() + RESULT_MS;
  for (const p of room.players) p.holding = false;
  room.timer = setTimeout(() => nextRound(room), RESULT_MS);
  broadcast(room);
}

// Most points wins; ties go to more time left. Last place is shown in red.
function endGame(room) {
  clearTimers(room);
  room.state = 'over'; room.endsAt = 0;
  const ps = room.players.filter(p => p.playing).sort((a, b) => b.tokens - a.tokens || b.bank - a.bank);
  let place = 0, prev = null;
  room.standings = ps.map((p, i) => {
    if (!prev || prev.tokens !== p.tokens || prev.bank !== p.bank) place = i + 1;
    prev = p;
    return { id: p.id, name: p.name, place, tokens: p.tokens, bank: p.bank };
  });
  broadcast(room);
}

// ---------- leaving ----------
function removePlayer(room, id) {
  const i = room.players.findIndex(p => p.id === id);
  if (i < 0) return;
  const [p] = room.players.splice(i, 1);
  clearTimeout(p.timer);
  for (const ws of p.sockets) { ws.player = null; ws.room = null; send(ws, { t: 'kicked' }); }
  if (room.hostId === id) room.hostId = (online(room)[0] || room.players[0] || {}).id || null;
  if (!room.players.length) { clearTimers(room); rooms.delete(room.code); return; }
  if (room.state === 'auction' && p.in && p.bid === null && !room.players.some(x => x.in && x.bid === null)) return resolve(room);
  if (room.state === 'ready' && maybeCountdown(room)) return;
  broadcast(room);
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
      if (!room) return send(ws, { t: 'error', msg: 'No room with that code.', fatal: true });
    }
    if (ws.player) detach(ws);
    let p = msg.token && room.players.find(x => x.token === msg.token);
    if (!p) {
      if (room.players.length >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'That room is full.', fatal: true });
      let nm = name, k = 2;
      while (room.players.some(x => x.name.toLowerCase() === nm.toLowerCase())) nm = `${name.slice(0, 13)} ${k++}`;
      // joining mid-game: watch until the next game
      const playing = ['lobby', 'over'].includes(room.state);
      p = { id: rid(6), token: rid(), name: nm, sockets: new Set(), playing, tokens: 0, bank: bankMs(room), bids: [], holding: false, in: false, out: false, bid: null, timer: null };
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
  const isHost = room.hostId === p.id;

  switch (t) {
    case 'settings': {
      if (!isHost || room.state !== 'lobby') return;
      const s = msg.settings || {};
      if (ROUNDS.includes(+s.rounds)) room.settings.rounds = +s.rounds;
      if (BANKS.includes(+s.bank)) room.settings.bank = +s.bank;
      if (typeof s.blind === 'boolean') room.settings.blind = s.blind;
      return broadcast(room);
    }
    case 'start':
      if (!isHost || !['lobby', 'over'].includes(room.state)) return;
      if (room.players.length < MIN_PLAYERS) return send(ws, { t: 'nope', msg: 'You need at least 2 players.' });
      return startGame(room);
    case 'lobby':
      if (!isHost || room.state !== 'over') return;
      for (const x of room.players) x.playing = true;
      room.state = 'lobby'; room.standings = null; room.result = null;
      return broadcast(room);
    case 'down':
      // press: counts in the ready phase only; you can't join a round late
      if (room.state !== 'ready' || !p.playing || p.bank <= 0 || p.holding) return;
      p.holding = true;
      if (!maybeCountdown(room)) broadcast(room);
      return;
    case 'up':
      return release(room, p);
    case 'end':
      if (!isHost || ['lobby', 'over'].includes(room.state)) return;
      return endGame(room);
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
    // dropping while holding counts as letting go
    if (p.holding) return release(room, p);
    if (room.state === 'ready' && maybeCountdown(room)) return;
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
    if (++b.n > 30) return;
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    try { handle(ws, msg); } catch (e) { console.error(e); }
  });
  ws.on('close', () => detach(ws));
}
function sweep() {
  const now = Date.now();
  for (const [code, room] of rooms) if (!online(room).length && now - room.lastActive > ROOM_TTL_MS) { clearTimers(room); rooms.delete(code); }
}

module.exports = { id: 'hold-out', connection, sweep, stats: () => ({ rooms: rooms.size }) };

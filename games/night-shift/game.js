'use strict';
// Night Shift: a flip-and-write game. Each round the server turns up three
// cards (a number and a power); every player picks one at the same time and
// writes it on their own skyline. The server deals, checks every move,
// awards the city goals and keeps score. Mounted by ../../server.js at /ws/night-shift.

const crypto = require('crypto');
const R = require('../../public/night-shift/rules.js');
const VERSION = (process.env.RENDER_GIT_COMMIT || String(Date.now())).slice(0, 12);

const MAX_PLAYERS = 30;
const BIG_ROOM = 8;           // above this, rooms get a round clock unless the host picks otherwise
const OFFLINE_MS = +process.env.NIGHTSHIFT_OFFLINE_MS || 20000; // an absent player's move is made for them
const TIMERS = [0, 60, 120];  // seconds per round; 0 = no clock
const ROOM_TTL_MS = 30 * 60 * 1000;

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
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
// NIGHTSHIFT_DECK ("7neon,3crane,…", top first) and NIGHTSHIFT_GOALS ("evens,neon4,ends") fix the game for tests
function newDeck() {
  if (process.env.NIGHTSHIFT_DECK) return process.env.NIGHTSHIFT_DECK.split(',').map(x => ({ n: parseInt(x, 10), p: x.replace(/^\d+/, '') })).reverse();
  return shuffle(R.newDeck());
}
function pickGoals() {
  const ids = process.env.NIGHTSHIFT_GOALS ? process.env.NIGHTSHIFT_GOALS.split(',') : shuffle(R.GOALS.map(g => g.id)).slice(0, 3);
  return ids.map(id => ({ id, claims: [] }));
}

function createRoom() {
  const room = {
    code: newCode(), players: [], hostId: null, settings: { timer: 0 },
    state: 'lobby', round: 0, deck: [], cards: [], goals: [], endsAt: 0, timer: null, offTimer: null,
    last: [], log: [], standings: null, lastActive: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}
const online = r => r.players.filter(p => p.sockets.size);
const playing = r => r.players.filter(p => p.playing);
const goalPts = (room, p) => room.goals.reduce((n, g) => n + (g.claims.find(c => c.id === p.id)?.pts || 0), 0);
function log(room, t) { room.log.push(t); if (room.log.length > 80) room.log.shift(); }

function snapshot(room, you) {
  return {
    t: 'state', now: Date.now(), you, v: VERSION,
    code: room.code, host: room.hostId, settings: room.settings, options: { timer: TIMERS, max: MAX_PLAYERS, big: BIG_ROOM }, timerSet: !!room.timerSet,
    state: room.state, round: room.round, endsAt: room.endsAt, cardsLeft: room.deck.length,
    cards: room.cards,
    goals: room.goals.map(g => ({ id: g.id, claims: g.claims })),
    standings: room.standings, why: room.why || null,
    players: room.players.map(p => ({
      id: p.id, name: p.name, online: p.sockets.size > 0, playing: p.playing,
      // sheets are public, as on a table; this round's choice is not
      sheet: p.sheet, done: !!p.turn, score: R.score(p.sheet, goalPts(room, p)),
      turn: p.id === you ? p.turn : undefined,
    })),
    log: room.log.slice(-40),
  };
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players) for (const ws of p.sockets) send(ws, snapshot(room, p.id));
}
function clearTimers(room) { clearTimeout(room.timer); clearTimeout(room.offTimer); room.timer = room.offTimer = null; }

// ---------- game flow ----------
function startGame(room) {
  clearTimers(room);
  for (const p of room.players) Object.assign(p, { playing: true, sheet: R.newSheet(), turn: null });
  Object.assign(room, { round: 0, deck: newDeck(), goals: pickGoals(), last: [], log: [], standings: null, why: null });
  log(room, `New game. City goals: ${room.goals.map(g => R.GOAL_BY_ID[g.id].text).join('; ')}.`);
  nextRound(room);
}
function nextRound(room) {
  clearTimers(room);
  if (room.deck.length < 3) return endGame(room, 'The deck ran out.');
  room.round++;
  room.cards = [room.deck.pop(), room.deck.pop(), room.deck.pop()];
  room.state = 'round';
  for (const p of room.players) p.turn = null;
  room.endsAt = room.settings.timer ? Date.now() + room.settings.timer * 1000 : 0;
  if (room.endsAt) room.timer = setTimeout(() => resolve(room), room.settings.timer * 1000);
  armOffline(room);
  broadcast(room);
}
// players who aren't here get their move made for them after a grace period
function armOffline(room) {
  clearTimeout(room.offTimer);
  if (room.state !== 'round' || !playing(room).some(p => !p.turn && !p.sockets.size)) return;
  room.offTimer = setTimeout(() => {
    for (const p of playing(room)) if (!p.turn && !p.sockets.size) p.turn = autoTurn(p.sheet, room.cards);
    maybeResolve(room);
  }, OFFLINE_MS);
}
// the move made for a player who ran out of time: the lowest legal window for the first card that fits
function autoTurn(sheet, cards) {
  for (let i = 0; i < cards.length; i++) {
    const s = R.spots(sheet, cards[i].n);
    if (s.length) return { card: i, at: s[0], extra: null, auto: true };
  }
  return { stall: true, auto: true };
}
function maybeResolve(room, actor) {
  if (room.state === 'round' && playing(room).every(p => p.turn)) return resolve(room);
  progress(room, actor);
}
// Mid-round, only who is ready changes, so everyone hears just that one
// player's change (the mover also gets their own move back) instead of every
// skyline: with 30 players a full update is about 30 sheets. Automatic moves
// for offline players send the whole ready list once.
function progress(room, who) {
  room.lastActive = Date.now();
  const msg = who ? { t: 'progress', id: who.id, done: !!who.turn } : { t: 'progress', ids: playing(room).filter(p => p.turn).map(p => p.id) };
  for (const p of room.players) for (const ws of p.sockets) send(ws, p === who ? { ...msg, turn: p.turn } : msg);
}
// until the host picks a clock, big rooms get one so nobody waits on 29 people
function autoTimer(room) {
  if (!room.timerSet) room.settings.timer = room.players.length > BIG_ROOM ? 60 : 0;
}
function resolve(room) {
  clearTimers(room);
  room.last = [];
  for (const p of playing(room)) {
    const turn = p.turn || autoTurn(p.sheet, room.cards);
    let r = R.play(p.sheet, room.cards, turn);
    if (r.err) r = R.play(p.sheet, room.cards, autoTurn(p.sheet, room.cards)); // can't happen: turns are checked on arrival
    p.sheet = r.sheet;
    const c = room.cards[turn.card | 0];
    room.last.push({ id: p.id, name: p.name, stall: !!turn.stall, n: turn.stall ? null : c.n, p: turn.stall ? null : c.p, used: !!turn.extra || (!turn.stall && c.p === 'neon'), auto: !!turn.auto });
    p.turn = null;
  }
  log(room, `Round ${room.round}: ` + room.last.map(x => x.stall ? `${x.name} stalls` : `${x.name} takes ${x.n} ${R.POWERS[x.p].name}${x.auto ? ' (auto)' : ''}`).join(', ') + '.');
  // city goals: the earliest round to meet a goal gets the bigger reward
  for (const g of room.goals) {
    const def = R.GOAL_BY_ID[g.id];
    const firstRound = g.claims.length ? g.claims[0].round : null;
    const now = playing(room).filter(p => !g.claims.some(c => c.id === p.id) && def.test(p.sheet));
    for (const p of now) {
      const pts = firstRound === null || firstRound === room.round ? def.first : def.later;
      g.claims.push({ id: p.id, name: p.name, round: room.round, pts });
      log(room, `${p.name} meets “${def.text}” for ${pts}.`);
    }
  }
  const done = playing(room).find(p => R.full(p.sheet)), stuck = playing(room).find(p => p.sheet.stalls >= R.MAX_STALLS);
  if (done) return endGame(room, `${done.name} filled their skyline.`);
  if (stuck) return endGame(room, `${stuck.name} stalled for the third time.`);
  nextRound(room);
}
function endGame(room, why) {
  clearTimers(room);
  room.state = 'over'; room.endsAt = 0; room.cards = [];
  log(room, `Game over. ${why}`);
  const ps = playing(room).map(p => ({ id: p.id, name: p.name, score: R.score(p.sheet, goalPts(room, p)), stalls: p.sheet.stalls }))
    .sort((a, b) => b.score.total - a.score.total || a.stalls - b.stalls);
  let place = 0;
  room.standings = ps.map((x, i) => {
    if (!i || x.score.total !== ps[i - 1].score.total || x.stalls !== ps[i - 1].stalls) place = i + 1;
    return { ...x, place };
  });
  room.why = why;
  broadcast(room);
}

function removePlayer(room, id) {
  const i = room.players.findIndex(p => p.id === id);
  if (i < 0) return;
  const [p] = room.players.splice(i, 1);
  for (const ws of p.sockets) { ws.player = null; ws.room = null; send(ws, { t: 'kicked' }); }
  if (room.hostId === id) room.hostId = (online(room)[0] || room.players[0] || {}).id || null;
  if (!room.players.length) { clearTimers(room); rooms.delete(room.code); return; }
  if (room.state === 'round') {
    if (!playing(room).length) return endGame(room, 'Everyone left.');
    if (playing(room).every(x => x.turn)) return resolve(room);
  }
  if (room.state === 'lobby') autoTimer(room);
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
      p = { id: rid(6), token: rid(), name: nm, sockets: new Set(), playing: ['lobby', 'over'].includes(room.state), sheet: R.newSheet(), turn: null };
      room.players.push(p);
    }
    if (!room.hostId) room.hostId = p.id;
    p.sockets.add(ws);
    ws.player = p; ws.room = room;
    send(ws, { t: 'joined', code: room.code, token: p.token, id: p.id, v: VERSION });
    if (room.state === 'lobby') autoTimer(room);
    armOffline(room);
    return broadcast(room);
  }

  const room = ws.room, p = ws.player;
  if (!room || !p) return send(ws, { t: 'error', msg: 'Join a room first.' });
  const isHost = room.hostId === p.id;
  switch (t) {
    case 'settings':
      if (!isHost || room.state !== 'lobby') return;
      if (TIMERS.includes(+(msg.settings || {}).timer)) { room.settings.timer = +msg.settings.timer; room.timerSet = true; }
      return broadcast(room);
    case 'start':
      if (!isHost || !['lobby', 'over'].includes(room.state)) return;
      return startGame(room);
    case 'lobby':
      if (!isHost || room.state !== 'over') return;
      for (const x of room.players) Object.assign(x, { playing: true, sheet: R.newSheet(), turn: null });
      room.state = 'lobby'; room.standings = null; room.goals = []; room.last = [];
      return broadcast(room);
    case 'turn': {
      if (room.state !== 'round' || !p.playing) return;
      const turn = msg.stall ? { stall: true } : { card: msg.card | 0, at: Array.isArray(msg.at) ? msg.at.map(Number) : null, extra: msg.extra || null };
      const r = R.play(p.sheet, room.cards, turn);
      if (r.err) return send(ws, { t: 'nope', msg: r.err });
      p.turn = turn;
      return maybeResolve(room, p);
    }
    case 'undo':
      // take back this round's move before everyone is done
      if (room.state !== 'round' || !p.turn) return;
      p.turn = null;
      return progress(room, p);
    case 'hurry':
      // the host can stop waiting: anyone not done gets an automatic move
      if (!isHost || room.state !== 'round') return;
      for (const x of playing(room)) if (!x.turn) x.turn = autoTurn(x.sheet, room.cards);
      return resolve(room);
    case 'end':
      if (!isHost || room.state !== 'round') return;
      return endGame(room, 'The host ended the game.');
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
  if (!p.sockets.size && room.hostId === p.id && online(room).length) room.hostId = online(room)[0].id;
  armOffline(room);
  broadcast(room);
}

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

module.exports = { id: 'night-shift', connection, sweep, stats: () => ({ rooms: rooms.size }) };

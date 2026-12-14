'use strict';
// Deadeye: a hold'em variant with no suits where, before the showdown, each
// player may call out one hand. Any hand that was called out loses. Reach the
// bank target to cash out safely; the last player still at the table loses.
// The server is authoritative: it deals, keeps the chips, runs betting and
// decides showdowns. Mounted by ../../server.js at /ws/deadeye.

const crypto = require('crypto');
const H = require('../../public/deadeye/hands.js');
const VERSION = (process.env.RENDER_GIT_COMMIT || String(Date.now())).slice(0, 12);

const MAX_PLAYERS = 6;
const MIN_PLAYERS = 2;
const SHOWDOWN_MS = +process.env.DEADEYE_SHOWDOWN_MS || 9000; // results on screen before the next hand
const OFFLINE_MS = 10000;          // an absent player's turn is played for them after this
const ROOM_TTL_MS = 30 * 60 * 1000;
const START_CHIPS = [30, 60, 100];
const BANK_AT = { 30: [40, 45, 60], 60: [75, 90, 120], 100: [125, 150, 200] };
const TURN_SECS = [20, 30, 45, 60];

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
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
// 40 cards: four each of 1–10. DEADEYE_DECK (comma-separated, top card first) fixes the order for tests.
function newDeck() {
  if (process.env.DEADEYE_DECK) return process.env.DEADEYE_DECK.split(',').map(Number).reverse();
  const d = [];
  for (let v = 1; v <= 10; v++) for (let i = 0; i < 4; i++) d.push(v);
  return shuffle(d);
}

// ---------- rooms ----------
function createRoom() {
  const room = {
    code: newCode(), players: [], hostId: null,
    settings: { start: 60, bank: 75, turn: 30 },
    state: 'lobby', hand: 0, dealer: -1, deck: [], board: [], pot: 0, cap: 0,
    street: 0, curBet: 0, streetMax: 0, toAct: -1, shots: [], shotTurn: -1, shotOrder: [],
    result: null, endsAt: 0, timer: null, log: [], nextPlace: 1, standings: null,
    lastActive: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}
const online = r => r.players.filter(p => p.sockets.size);
// seated = still playing this game (not banked, bust, left or waiting for the next game)
const seated = r => r.players.filter(p => p.status === 'in');
// in the current hand: seated, dealt in and not folded
const inHand = p => p.status === 'in' && p.dealt && !p.folded;
// seat order starting just after seat i
function after(room, i) {
  const n = room.players.length, out = [];
  for (let k = 1; k <= n; k++) out.push(room.players[(i + k) % n]);
  return out;
}
const idx = (room, p) => room.players.indexOf(p);
function log(room, text) { room.log.push(text); if (room.log.length > 60) room.log.shift(); }

function snapshot(room, you) {
  const me = room.players.find(p => p.id === you);
  const reveal = room.state === 'showdown' && room.result && room.result.showdown;
  return {
    t: 'state', now: Date.now(), you, v: VERSION,
    code: room.code, host: room.hostId, settings: room.settings,
    options: { start: START_CHIPS, bank: BANK_AT, turn: TURN_SECS },
    state: room.state, hand: room.hand, endsAt: room.endsAt,
    dealer: room.players[room.dealer]?.id || null,
    board: room.board, pot: room.pot, cap: room.cap, street: room.street,
    curBet: room.curBet, streetMax: room.streetMax,
    toAct: room.players[room.toAct]?.id || null,
    shotTurn: room.players[room.shotTurn]?.id || null,
    shots: room.shots,
    result: room.result,
    standings: room.standings,
    players: room.players.map(p => ({
      id: p.id, name: p.name, online: p.sockets.size > 0, chips: p.chips, status: p.status, place: p.place,
      dealt: p.dealt, folded: p.folded, bet: p.bet, acted: p.acted,
      hole: p === me || (reveal && inHand(p)) ? p.hole : p.dealt ? [0, 0] : [],
    })),
    log: room.log.slice(-30),
  };
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players) for (const ws of p.sockets) send(ws, snapshot(room, p.id));
}
function clearTimer(room) { clearTimeout(room.timer); room.timer = null; }
// a turn's clock: the room's turn length, or less if the player isn't here
function armTurn(room, p, onTimeout) {
  clearTimer(room);
  const ms = p.sockets.size ? room.settings.turn * 1000 : OFFLINE_MS;
  room.endsAt = Date.now() + ms;
  room.timer = setTimeout(onTimeout, ms);
}

// ---------- game flow ----------
function startGame(room) {
  clearTimer(room);
  room.players = room.players.filter(p => p.status !== 'left');
  for (const p of room.players) Object.assign(p, { chips: room.settings.start, status: 'in', place: 0, hole: [], dealt: false, folded: false, bet: 0, acted: false });
  Object.assign(room, { hand: 0, dealer: crypto.randomInt(room.players.length), log: [], nextPlace: 1, standings: null, result: null });
  log(room, `New game: everyone starts with ${room.settings.start}; bank at ${room.settings.bank}.`);
  startHand(room);
}

function startHand(room) {
  clearTimer(room);
  const live = seated(room);
  if (live.length < MIN_PLAYERS) return endGame(room);
  room.hand++;
  // button moves to the next seated player
  room.dealer = idx(room, after(room, room.dealer).find(p => p.status === 'in'));
  room.deck = newDeck();
  room.board = [room.deck.pop(), room.deck.pop()];
  room.pot = 0; room.shots = []; room.result = null; room.shotTurn = -1;
  for (const p of room.players) Object.assign(p, { hole: [], dealt: false, folded: false, bet: 0, acted: false });
  for (const p of after(room, room.dealer)) {
    if (p.status !== 'in') continue;
    p.chips -= 1; room.pot += 1; // ante
    p.hole = [room.deck.pop(), room.deck.pop()];
    p.dealt = true;
  }
  // nobody can put in more than the smallest stack, so there are never side pots
  room.cap = Math.min(...live.map(p => p.chips));
  room.committed = 0;
  log(room, `Hand ${room.hand}: everyone antes 1.`);
  startStreet(room, 1);
}

function startStreet(room, street) {
  room.street = street;
  room.state = 'betting';
  room.curBet = 0;
  room.streetMax = room.cap - room.committed;
  for (const p of room.players) { p.bet = 0; p.acted = false; }
  const first = after(room, room.dealer).find(inHand);
  if (room.streetMax <= 0 || !first) return endStreet(room); // nothing left to bet
  setActor(room, first);
}
function setActor(room, p) {
  room.toAct = idx(room, p);
  armTurn(room, p, () => {
    // out of time: check if you can, otherwise fold
    if (p.bet === room.curBet) act(room, p, { a: 'check' }); else act(room, p, { a: 'fold' });
  });
  broadcast(room);
}

// a betting action from the player whose turn it is; returns an error string or null
function act(room, p, m) {
  const need = room.curBet - p.bet;
  switch (m.a) {
    case 'check':
      if (need) return 'You need to call or fold.';
      log(room, `${p.name} checks.`);
      break;
    case 'call':
      if (!need) return 'Nothing to call: check instead.';
      p.chips -= need; p.bet += need; room.pot += need;
      log(room, `${p.name} calls ${need}.`);
      break;
    case 'raise': {
      // m.to is the new total bet for this street
      const to = Math.floor(+m.to);
      if (!(to > room.curBet)) return 'Raise above the current bet.';
      if (to > room.streetMax) return `The most anyone can bet this round is ${room.streetMax}.`;
      const add = to - p.bet;
      p.chips -= add; p.bet = to; room.pot += add;
      log(room, room.curBet ? `${p.name} raises to ${to}.` : `${p.name} bets ${to}.`);
      room.curBet = to;
      for (const o of room.players) if (o !== p) o.acted = false;
      break;
    }
    case 'fold':
      p.folded = true;
      log(room, `${p.name} folds.`);
      break;
    default: return 'Unknown move.';
  }
  p.acted = true;
  const left = room.players.filter(inHand);
  if (left.length === 1) return void winUncontested(room, left[0]);
  const next = after(room, idx(room, p)).find(o => inHand(o) && (!o.acted || o.bet < room.curBet));
  if (next) setActor(room, next); else endStreet(room);
  return null;
}

function endStreet(room) {
  room.committed += room.curBet;
  room.toAct = -1;
  if (room.street === 1) {
    room.board.push(room.deck.pop(), room.deck.pop());
    log(room, 'Two more shared cards are turned up.');
    return startStreet(room, 2);
  }
  startShots(room);
}

// ---------- the call-outs ----------
function startShots(room) {
  room.state = 'shots';
  room.shotOrder = after(room, room.dealer).filter(inHand).map(p => p.id);
  nextShooter(room);
}
function nextShooter(room) {
  const id = room.shotOrder.shift();
  const p = id && room.players.find(x => x.id === id && inHand(x));
  if (!id) return showdown(room);
  if (!p) return nextShooter(room);
  room.shotTurn = idx(room, p);
  armTurn(room, p, () => shoot(room, p, null));
  broadcast(room);
}
function shoot(room, p, shot) {
  if (shot) {
    room.shots.push({ by: p.id, name: p.name, kind: shot.kind, top: shot.top, label: H.label(shot.kind, shot.top) });
    log(room, `${p.name} calls out “${H.label(shot.kind, shot.top)}”.`);
  } else {
    room.shots.push({ by: p.id, name: p.name, pass: true });
    log(room, `${p.name} holds fire.`);
  }
  nextShooter(room);
}

// ---------- results ----------
function award(room, winners) {
  const share = Math.floor(room.pot / winners.length);
  let rest = room.pot - share * winners.length;
  // odd chips go to the first winners after the button
  for (const p of after(room, room.dealer).filter(x => winners.includes(x))) { p.chips += share + (rest > 0 ? 1 : 0); rest--; }
  return share;
}
function winUncontested(room, p) {
  clearTimer(room);
  room.toAct = -1; room.shotTurn = -1;
  const pot = room.pot;
  award(room, [p]);
  room.result = { showdown: false, winners: [p.id], pot, text: `${p.name} takes ${pot}: everyone else folded.` };
  log(room, room.result.text);
  room.pot = 0;
  finishHand(room);
}
function showdown(room) {
  clearTimer(room);
  room.shotTurn = -1;
  const live = room.players.filter(inHand);
  const hands = live.map(p => {
    const b = H.best([...p.hole, ...room.board]);
    const hit = room.shots.filter(s => !s.pass && s.kind === b.kind && s.top === b.top);
    // ties break on the higher private card, then the other one
    const hole = [...p.hole].sort((a, c) => c - a);
    return { id: p.id, name: p.name, kind: b.kind, top: b.top, label: H.label(b.kind, b.top), key: [...b.key, ...hole], hit: hit.map(s => s.name) };
  });
  const standing = hands.filter(h => !h.hit.length);
  const pot = room.pot;
  let winners;
  if (standing.length) {
    standing.sort((a, b) => H.cmpKey(b.key, a.key));
    winners = standing.filter(h => !H.cmpKey(h.key, standing[0].key));
  } else winners = hands; // every hand was called out: split the pot
  const share = award(room, live.filter(p => winners.some(w => w.id === p.id)));
  const names = winners.map(w => w.name).join(' and ');
  const text = !standing.length
    ? `Every hand was called out: the pot of ${pot} is split${share ? ` (${share} each)` : ''}.`
    : winners.length > 1 ? `${names} tie with ${winners[0].label} and split ${pot}.`
      : `${names} wins ${pot} with ${winners[0].label}.`;
  room.result = { showdown: true, winners: winners.map(w => w.id), pot, text, hands: hands.map(({ key, ...h }) => h) };
  for (const h of hands) if (h.hit.length) log(room, `${h.name}’s ${h.label} was called out by ${h.hit.join(', ')}.`);
  log(room, text);
  room.pot = 0;
  finishHand(room);
}
// bank anyone who reached the target, bust anyone at zero, then show the result
function finishHand(room) {
  room.toAct = -1;
  const order = after(room, room.dealer).filter(p => p.status === 'in');
  for (const p of [...order].sort((a, b) => b.chips - a.chips)) {
    if (p.chips >= room.settings.bank && seated(room).length > 1) {
      p.status = 'banked'; p.place = room.nextPlace++;
      log(room, `${p.name} banks ${p.chips} and is safe.`);
    }
  }
  for (const p of order) if (p.status === 'in' && p.chips <= 0) { p.status = 'bust'; p.outAt = Date.now(); log(room, `${p.name} is out of chips.`); }
  room.state = 'showdown';
  room.endsAt = Date.now() + SHOWDOWN_MS;
  clearTimer(room);
  room.timer = setTimeout(() => startHand(room), SHOWDOWN_MS);
  broadcast(room);
}

// Final places: banked players in the order they banked, then whoever was
// still at the table, then busted and departed players (latest first).
function endGame(room) {
  clearTimer(room);
  room.state = 'over'; room.endsAt = 0; room.toAct = -1; room.shotTurn = -1;
  for (const p of room.players) if (p.status === 'in') { p.place = room.nextPlace++; }
  const out = room.players.filter(p => !p.place && ['bust', 'left'].includes(p.status)).sort((a, b) => b.outAt - a.outAt);
  for (const p of out) p.place = room.nextPlace++;
  room.standings = room.players.filter(p => p.place).sort((a, b) => a.place - b.place)
    .map(p => ({ id: p.id, name: p.name, place: p.place, chips: p.chips, status: p.status }));
  const last = room.standings[room.standings.length - 1];
  if (last) log(room, `Game over. ${last.name} is the last one at the table.`);
  broadcast(room);
}

// ---------- leaving ----------
function removePlayer(room, id) {
  const i = room.players.findIndex(p => p.id === id);
  if (i < 0) return;
  const p = room.players[i];
  for (const ws of p.sockets) { ws.player = null; ws.room = null; send(ws, { t: 'kicked' }); }
  p.sockets.clear();
  if (room.hostId === id) room.hostId = (online(room)[0] || room.players.find(x => x !== p) || {}).id || null;
  if (['lobby', 'over'].includes(room.state)) {
    room.players.splice(i, 1);
  } else {
    // mid-game the seat stays (turn order holds) and any hand is folded
    const wasIn = p.status === 'in';
    const wasActing = room.toAct === i || room.shotTurn === i;
    p.status = 'left'; p.outAt = Date.now(); p.folded = true;
    log(room, `${p.name} left the game.`);
    if (wasIn && room.state !== 'showdown') {
      const left = room.players.filter(inHand);
      if (left.length === 1) return winUncontested(room, left[0]);
      if (wasActing && room.state === 'betting') {
        const next = after(room, i).find(o => inHand(o) && (!o.acted || o.bet < room.curBet));
        if (next) setActor(room, next); else endStreet(room);
      } else if (wasActing) nextShooter(room);
    }
  }
  if (!room.players.some(x => x.status !== 'left')) { clearTimer(room); rooms.delete(room.code); return; }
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
    let p = msg.token && room.players.find(x => x.token === msg.token && x.status !== 'left');
    if (!p) {
      if (room.players.filter(x => x.status !== 'left').length >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'That room is full.', fatal: true });
      let nm = name, k = 2;
      while (room.players.some(x => x.name.toLowerCase() === nm.toLowerCase())) nm = `${name.slice(0, 13)} ${k++}`;
      // joining mid-game: watch until the next game
      const status = ['lobby', 'over'].includes(room.state) ? 'in' : 'waiting';
      p = { id: rid(6), token: rid(), name: nm, sockets: new Set(), chips: room.settings.start, status, place: 0, hole: [], dealt: false, folded: false, bet: 0, acted: false };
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
      if (START_CHIPS.includes(+s.start)) {
        room.settings.start = +s.start;
        if (!BANK_AT[+s.start].includes(room.settings.bank)) room.settings.bank = BANK_AT[+s.start][0];
      }
      if (BANK_AT[room.settings.start].includes(+s.bank)) room.settings.bank = +s.bank;
      if (TURN_SECS.includes(+s.turn)) room.settings.turn = +s.turn;
      return broadcast(room);
    }
    case 'start':
      if (!isHost || !['lobby', 'over'].includes(room.state)) return;
      if (room.players.filter(x => x.status !== 'left').length < MIN_PLAYERS) return send(ws, { t: 'nope', msg: 'You need at least 2 players.' });
      return startGame(room);
    case 'lobby':
      if (!isHost || room.state !== 'over') return;
      room.players = room.players.filter(x => x.status !== 'left');
      for (const x of room.players) Object.assign(x, { status: 'in', place: 0, hole: [], dealt: false, folded: false, bet: 0 });
      room.state = 'lobby'; room.standings = null; room.result = null; room.board = []; room.pot = 0;
      return broadcast(room);
    case 'act': {
      if (room.state !== 'betting' || room.players[room.toAct] !== p) return;
      const err = act(room, p, msg);
      if (err) send(ws, { t: 'nope', msg: err });
      return;
    }
    case 'shoot': {
      if (room.state !== 'shots' || room.players[room.shotTurn] !== p) return;
      if (msg.pass) return shoot(room, p, null);
      const top = Math.floor(+msg.top);
      if (!H.validShot(msg.kind, top)) return send(ws, { t: 'nope', msg: 'That isn’t a hand anyone can hold.' });
      return shoot(room, p, { kind: msg.kind, top });
    }
    case 'next':
      // the host can skip the wait after a showdown
      if (!isHost || room.state !== 'showdown') return;
      return startHand(room);
    case 'end':
      if (!isHost || !['betting', 'shots', 'showdown'].includes(room.state)) return;
      log(room, 'The host ended the game.');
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
    // shorten the clock of a player who just dropped on their turn
    const i = idx(room, p);
    if (room.state === 'betting' && room.toAct === i) setActor(room, p);
    else if (room.state === 'shots' && room.shotTurn === i) { room.shotOrder.unshift(p.id); nextShooter(room); }
    else broadcast(room);
    return;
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
  for (const [code, room] of rooms) if (!online(room).length && now - room.lastActive > ROOM_TTL_MS) { clearTimer(room); rooms.delete(code); }
}

module.exports = { id: 'deadeye', connection, sweep, stats: () => ({ rooms: rooms.size }) };

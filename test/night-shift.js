'use strict';
// Night Shift tests: the rules, a scripted two-player game over raw
// WebSockets with a stacked deck, and a browser smoke test.
// Needs Playwright with Chromium installed (`npx playwright install chromium`).
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const WebSocket = require('ws');
const { chromium } = require('playwright');
const R = require('../public/night-shift/rules.js');

// ---------- rules ----------
{
  let s = R.newSheet();
  const cards = [{ n: 5, p: 'neon' }, { n: 9, p: 'crane' }, { n: 2, p: 'echo' }];
  let r = R.play(s, cards, { card: 0, at: [0, 2] });
  assert.ok(r.sheet && r.sheet.towers[0].cells[2] === 5 && r.sheet.neon === 1, 'neon always applies');
  s = r.sheet;
  assert.ok(R.play(s, cards, { card: 2, at: [0, 3] }).err, '2 can’t sit above 5');
  assert.ok(!R.play(s, cards, { card: 2, at: [0, 1] }).err, '2 can sit below 5');
  assert.ok(R.play(s, cards, { card: 0, at: [0, 4] }).err, 'no repeats in a tower');
  r = R.play(s, cards, { card: 1, at: [0, 5], extra: { tower: 0 } });
  assert.strictEqual(r.sheet.towers[0].cells.length, 7, 'crane adds a floor');
  s = r.sheet; s = R.play(s, cards, { card: 1, at: [1, 0], extra: { tower: 0 } }).sheet;
  assert.ok(R.play(s, cards, { card: 2, at: [2, 0], extra: null }).sheet, 'skip a power');
  assert.ok(R.play(s, [{ n: 3, p: 'crane' }], { card: 0, at: [2, 0], extra: { tower: 0 } }).err, 'two cranes per tower at most');
  r = R.play(s, cards, { card: 2, at: [1, 1], extra: { at: [1, 2] } });
  assert.ok(r.err, 'echo must use a different tower');
  r = R.play(s, cards, { card: 2, at: [2, 0], extra: { at: [1, 0] } });
  assert.ok(r.err, 'echo must fit');
  r = R.play(R.newSheet(), [{ n: 4, p: 'echo' }], { card: 0, at: [0, 0], extra: { at: [2, 3] } });
  assert.deepStrictEqual([r.sheet.towers[0].cells[0], r.sheet.towers[2].cells[3]], [4, 4]);
  r = R.play(R.newSheet(), [{ n: 4, p: 'blackout' }], { card: 0, at: [0, 0], extra: { at: [0, 0] } });
  assert.ok(r.err, 'black out an empty window');
  r = R.play(R.newSheet(), [{ n: 4, p: 'blackout' }], { card: 0, at: [0, 0], extra: { at: [1, 3] } });
  assert.strictEqual(r.sheet.towers[1].cells[3], 'X');
  // swap: 3 (tower A) <-> 10 (tower B), both towers must still rise
  let w = R.newSheet();
  w.towers[0].cells = [3, 6, null, null, null, null];
  w.towers[1].cells = [1, 10, null, null, null, null, null, null];
  r = R.play(w, [{ n: 12, p: 'swap' }], { card: 0, at: [1, 2], extra: { a: [0, 0], b: [1, 1] } });
  assert.ok(r.err, '10 below 6 would break tower A');
  r = R.play(w, [{ n: 12, p: 'swap' }], { card: 0, at: [1, 2], extra: { a: [0, 1], b: [1, 1] } });
  assert.deepStrictEqual([r.sheet.towers[0].cells[1], r.sheet.towers[1].cells[1]], [10, 6]);
  // stalls only when nothing fits
  // every tower is [empty, 1, blacked out…]: a 15 can't go below the 1
  const tight = R.newSheet();
  tight.towers.forEach(t => { t.cells = t.cells.map((_, f) => (f === 0 ? null : f === 1 ? 1 : 'X')); });
  assert.ok(R.stuck(tight, [{ n: 15, p: 'neon' }]));
  assert.ok(R.play(R.newSheet(), cards, { stall: true }).err, 'can’t stall when a card fits');
  r = R.play(tight, [{ n: 15, p: 'neon' }], { stall: true });
  assert.strictEqual(r.sheet.stalls, 1);
  // scoring: a finished tower pays 3 per number, an unfinished one 1
  const sc = R.newSheet();
  sc.towers[0].cells = [1, 2, 3, 'X', 5, 6];
  sc.towers[1].cells[0] = 7;
  sc.neon = 3; sc.stalls = 2;
  assert.deepStrictEqual(R.score(sc, 6), { towers: 16, neon: 6, goals: 6, stalls: -5, total: 23 });
  assert.ok(R.GOAL_BY_ID['run4'].test({ towers: [{ cells: [5, 6, 7, 8, null, null] }, { cells: [] }, { cells: [] }], neon: 0 }));
  assert.ok(!R.GOAL_BY_ID['run4'].test({ towers: [{ cells: [5, 6, 'X', 8, 9, null] }, { cells: [] }, { cells: [] }], neon: 0 }));
}

// ---------- a scripted game ----------
// Stacked deck, top first: three cards a round.
const DECK = ['1neon', '2neon', '3neon', '15crane', '4neon', '9swap', '6blackout', '15neon', '8neon'];
const PORT = 3000 + Math.floor(Math.random() * 2000);
const BASE = `http://localhost:${PORT}`;
function client(name) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws/night-shift`);
  const c = { ws, name, state: null, msgs: [], waiters: [] };
  ws.on('message', d => {
    let m = JSON.parse(d);
    c.msgs.push(m);
    if (m.t === 'progress' && c.state) {
      for (const p of c.state.players) {
        if (m.ids) p.done = m.ids.includes(p.id); else if (p.id === m.id) p.done = m.done;
        if ('turn' in m && p.id === c.state.you) p.turn = m.turn;
      }
      m = c.state;
    }
    else if (m.t !== 'state') return;
    c.state = m;
    for (const w of [...c.waiters]) if (w.pred(m)) { c.waiters.splice(c.waiters.indexOf(w), 1); w.res(m); }
  });
  c.send = m => ws.send(JSON.stringify(m));
  c.until = (pred, label = 'condition') => new Promise((res, rej) => {
    if (c.state && pred(c.state)) return res(c.state);
    const t = setTimeout(() => rej(new Error(`${name}: timed out waiting for ${label}`)), 5000);
    c.waiters.push({ pred, res: m => { clearTimeout(t); res(m); } });
  });
  c.open = new Promise(r => ws.once('open', r));
  c.me = () => c.state.players.find(p => p.id === c.state.you);
  return c;
}
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, NIGHTSHIFT_DECK: DECK.join(','), NIGHTSHIFT_GOALS: 'ends,neon4,one-tower' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise(r => srv.stdout.once('data', r));
  let browser;
  try {
    const a = client('Ana'), b = client('Ben');
    await Promise.all([a.open, b.open]);
    a.send({ t: 'create', name: 'Ana' });
    const code = (await a.until(s => s.code)).code;
    b.send({ t: 'join', code, name: 'Ben' });
    await a.until(s => s.players.length === 2);
    a.send({ t: 'start' });
    let s = await b.until(s => s.state === 'round' && s.round === 1, 'round 1');
    assert.deepStrictEqual(s.cards.map(c => c.n), [1, 2, 3]);
    assert.deepStrictEqual(s.goals.map(g => g.id), ['ends', 'neon4', 'one-tower']);

    // round 1: both take the 1. Ben locks in, changes his mind, locks in again.
    b.send({ t: 'turn', stall: true });
    await wait(80);
    assert.ok(b.msgs.some(m => m.t === 'nope' && /still write/.test(m.msg)), 'no stalling when a card fits');
    b.send({ t: 'turn', card: 0, at: [2, 0] });
    s = await a.until(s => s.players.find(p => p.name === 'Ben').done, 'Ben done');
    assert.strictEqual(s.players.find(p => p.name === 'Ben').turn, undefined, 'other players’ moves stay hidden');
    assert.strictEqual(s.round, 1, 'the round waits for everyone');
    b.send({ t: 'undo' });
    await a.until(s => !s.players.find(p => p.name === 'Ben').done, 'Ben undid');
    b.send({ t: 'turn', card: 0, at: [1, 0] });
    a.send({ t: 'turn', card: 0, at: [0, 0] });
    s = await a.until(s => s.round === 2, 'round 2');
    assert.strictEqual(a.me().sheet.neon, 1);
    assert.strictEqual(s.players.find(p => p.name === 'Ben').sheet.towers[1].cells[0], 1, 'sheets are public after the round');

    // round 2: Ana writes 15 on top of tower A and cranes tower C: she has 1 and 15 first
    a.send({ t: 'turn', card: 0, at: [0, 5], extra: { tower: 2 } });
    b.send({ t: 'turn', card: 1, at: [1, 1] });
    s = await a.until(s => s.round === 3, 'round 3');
    assert.strictEqual(a.me().sheet.towers[2].cells.length, 11);
    const ends = () => a.state.goals.find(g => g.id === 'ends').claims;
    assert.deepStrictEqual(ends().map(c => [c.name, c.pts]), [['Ana', 6]]);

    // round 3: Ben gets his 15 later (3 points). Ana dawdles; the host stops waiting.
    b.send({ t: 'turn', card: 1, at: [1, 7] });
    await a.until(s => s.players.find(p => p.name === 'Ben').done);
    a.send({ t: 'hurry' });
    s = await a.until(s => s.state === 'over', 'deck runs out');
    assert.strictEqual(s.why, 'The deck ran out.');
    assert.deepStrictEqual(ends().map(c => [c.name, c.pts]), [['Ana', 6], ['Ben', 3]]);
    assert.strictEqual(a.me().sheet.towers[0].cells[1], 6, 'the automatic move takes the lowest window that fits');
    assert.deepStrictEqual(s.standings.map(x => [x.name, x.score.total]), [['Ben', 12], ['Ana', 10]]);
    a.ws.close(); b.ws.close();

    // ---------- a 30-player room ----------
    const host = client('P0');
    await host.open;
    host.send({ t: 'create', name: 'P0' });
    const big = (await host.until(s => s.code)).code;
    const crowd = [host];
    for (let i = 1; i < 30; i++) { const c = client('P' + i); crowd.push(c); await c.open; c.send({ t: 'join', code: big, name: 'P' + i }); }
    s = await host.until(s => s.players.length === 30, '30 players');
    assert.strictEqual(s.settings.timer, 60, 'big rooms get a round clock');
    const extra = client('P30'); await extra.open; extra.send({ t: 'join', code: big, name: 'P30' });
    await wait(150);
    assert.ok(extra.msgs.some(m => m.t === 'error' && /full/.test(m.msg)), 'the 31st player is turned away');
    extra.ws.close();
    host.send({ t: 'start' });
    await Promise.all(crowd.map(c => c.until(s => s.state === 'round' && s.round === 1)));
    const bytes = () => crowd.reduce((n, c) => n + c.bytes, 0);
    for (const c of crowd) { c.bytes = 0; c.ws.on('message', d => { c.bytes += d.length; }); }
    crowd.forEach((c, i) => c.send({ t: 'turn', card: 0, at: [i % 3, 0] }));
    await Promise.all(crowd.map(c => c.until(s => s.round === 2, 'round 2 for everyone')));
    const perRound = bytes();
    // one full update each at the end of the round, plus small "who's ready" lists
    assert.ok(perRound < 30 * 15000, `a 30-player round sent ${perRound} bytes`);
    assert.ok(crowd[5].msgs.some(m => m.t === 'progress' && m.done), 'ready news goes out mid-round');
    assert.strictEqual(crowd[7].me().sheet.towers[1].cells[0], 1);
    console.log(`30 players: one round sent ${(perRound / 1024).toFixed(0)} KB in all`);
    for (const c of crowd) c.ws.close();

    // ---------- browser: a solo game, two rounds ----------
    browser = await chromium.launch();
    const errors = [];
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(BASE + '/');
    await page.click('a.play[href="night-shift/"]');
    await page.fill('#nameIn', 'Xi');
    await page.click('#createBtn');
    await page.waitForSelector('#vLobby:not([hidden])');
    await page.click('#startBtn');
    await page.waitForSelector('#vGame:not([hidden])');
    await page.click('.dc[data-card="1"]');
    assert.strictEqual(await page.$$eval('.w.can', e => e.length), 24, 'every window takes the first number');
    await page.click('[data-w="1:2"]');
    await page.waitForSelector('[data-act="go"]');
    await page.click('[data-act="go"]');
    await page.waitForFunction(() => document.querySelector('#roundTxt').textContent === 'Round 2');
    assert.strictEqual(await page.textContent('[data-w="1:2"]'), '2');
    // a crane: 15 at the top of tower A, plus a floor
    await page.click('.dc[data-card="0"]');
    await page.click('[data-w="0:5"]');
    await page.click('[data-act="crane:0"]');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/night-shift.png`, fullPage: true });
    await page.click('[data-act="go"]');
    await page.waitForFunction(() => document.querySelector('#roundTxt').textContent === 'Round 3');
    assert.strictEqual(await page.$$eval('[data-w^="0:"]', e => e.length), 7, 'tower A got a crane floor');
    assert.deepStrictEqual(errors, []);
    console.log('night-shift: ok');
  } finally {
    if (browser) await browser.close();
    srv.kill();
  }
})().catch(e => { console.error(e); process.exit(1); });

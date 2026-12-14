'use strict';
// Hold Out tests: scripted rounds over raw WebSockets with short timers,
// then a browser smoke test that presses and releases the real button.
// Needs Playwright with Chromium installed (`npx playwright install chromium`).
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const WebSocket = require('ws');
const { chromium } = require('playwright');

const PORT = 3000 + Math.floor(Math.random() * 2000);
const BASE = `http://localhost:${PORT}`;
const wait = ms => new Promise(r => setTimeout(r, ms));

function client(name) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws/hold-out`);
  const c = { ws, name, state: null, waiters: [] };
  ws.on('message', d => {
    const m = JSON.parse(d);
    if (m.t !== 'state') return;
    c.state = m;
    for (const w of [...c.waiters]) if (w.pred(m)) { c.waiters.splice(c.waiters.indexOf(w), 1); w.res(m); }
  });
  c.send = m => ws.send(JSON.stringify(m));
  c.until = (pred, label = 'condition') => new Promise((res, rej) => {
    if (c.state && pred(c.state)) return res(c.state);
    const t = setTimeout(() => rej(new Error(`${name}: timed out waiting for ${label}`)), 6000);
    c.waiters.push({ pred, res: m => { clearTimeout(t); res(m); } });
  });
  c.open = new Promise(r => ws.once('open', r));
  return c;
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, HOLDOUT_COUNTDOWN_MS: '400', HOLDOUT_READY_MS: '1200', HOLDOUT_RESULT_MS: '400', HOLDOUT_BANK_MS: '3000' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise(r => srv.stdout.once('data', r));
  let browser;
  try {
    const a = client('Ana'), b = client('Ben'), c = client('Cy');
    await Promise.all([a.open, b.open, c.open]);
    a.send({ t: 'create', name: 'Ana' });
    const code = (await a.until(s => s.code)).code;
    b.send({ t: 'join', code, name: 'Ben' });
    c.send({ t: 'join', code, name: 'Cy' });
    await a.until(s => s.players.length === 3, 'three players');
    a.send({ t: 'settings', settings: { rounds: 9, blind: false } });
    a.send({ t: 'start' });
    await c.until(s => s.state === 'ready' && s.round === 1, 'round 1');

    // round 1: everyone holds, Cy lets go in the countdown, Ben outlasts Ana
    for (const x of [a, b, c]) x.send({ t: 'down' });
    await c.until(s => s.state === 'countdown', 'countdown starts once all hold');
    c.send({ t: 'up' });
    await c.until(s => s.state === 'countdown' && s.me.out, 'Cy sits out');
    let s = await a.until(s => s.state === 'auction', 'auction');
    c.send({ t: 'down' }); // too late to get back in
    await wait(200);
    a.send({ t: 'up' });
    s = await a.until(s => s.me.bid !== null, 'Ana bid');
    assert.ok(s.me.bid >= 150 && s.me.bid < 600, `Ana held ~200 ms, got ${s.me.bid}`);
    assert.strictEqual(s.state, 'auction');
    // nothing about the others leaks while the round runs
    assert.ok(s.players.every(p => p.bank === undefined && p.holding === undefined));
    assert.ok(!('bids' in (s.history[0] || {})));
    await wait(300);
    b.send({ t: 'up' });
    s = await c.until(s => s.state === 'result' && s.round === 1, 'result 1');
    assert.strictEqual(s.result.winner, b.state.you, s.result.text);
    assert.strictEqual(s.me.bank, 3000, 'sitting out is free');
    assert.strictEqual(s.players.find(p => p.name === 'Ben').tokens, 1);
    assert.strictEqual(s.history[0].bids, undefined, 'bids stay secret');

    // round 2: Cy never presses; the round starts anyway, and a near-simultaneous release ties
    await a.until(s => s.state === 'ready' && s.round === 2, 'round 2');
    a.send({ t: 'down' }); b.send({ t: 'down' });
    s = await a.until(s => s.state === 'ready' && s.holding === 2 && s.waitingFor === 3, 'two of three holding');
    await a.until(s => s.state === 'auction', 'auction 2 after the ready timeout');
    await wait(150);
    a.send({ t: 'up' }); b.send({ t: 'up' });
    s = await a.until(s => s.state === 'result' && s.round === 2, 'result 2');
    assert.ok(s.result.tie, s.result.text);

    // round 3: Ana holds until her bank runs out and wins; she can't bid after that
    await a.until(s => s.state === 'ready' && s.round === 3, 'round 3');
    const anaBank = a.state.me.bank;
    a.send({ t: 'down' }); b.send({ t: 'down' }); c.send({ t: 'down' });
    await b.until(s => s.state === 'auction', 'auction 3');
    await wait(100);
    b.send({ t: 'up' }); c.send({ t: 'up' });
    s = await a.until(s => s.state === 'result' && s.round === 3, 'result 3');
    assert.strictEqual(s.result.winner, a.state.you);
    assert.strictEqual(s.me.bank, 0, `Ana ran out (had ${anaBank})`);
    assert.ok(s.me.broke);
    await a.until(s => s.state === 'ready' && s.round === 4, 'round 4');
    a.send({ t: 'down' });
    await wait(100);
    assert.ok(!a.state.me.holding, 'an empty bank cannot bid');

    // host ends early: Ana and Ben both have 1 point, Ben has more time left
    a.send({ t: 'end' });
    s = await b.until(s => s.state === 'over', 'game over');
    assert.deepStrictEqual(s.standings.map(x => x.name), ['Ben', 'Ana', 'Cy']);
    assert.ok(s.history[0].bids.length === 2, 'bids revealed at the end');
    assert.ok(s.players.every(p => typeof p.bank === 'number'), 'banks revealed at the end');
    for (const x of [a, b, c]) x.ws.close();

    // ---------- browser ----------
    browser = await chromium.launch();
    const errors = [];
    const open = async () => {
      const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
      page.on('pageerror', e => errors.push(e.message));
      return page;
    };
    const x = await open();
    await x.goto(BASE + '/');
    await x.click('a.play[href="hold-out/"]');
    await x.fill('#nameIn', 'Xi');
    await x.click('#createBtn');
    await x.waitForSelector('#vLobby:not([hidden])');
    const room = (await x.textContent('#lobCode')).trim();
    const y = await open();
    await y.goto(`${BASE}/hold-out/#${room}`);
    await y.fill('#nameIn', 'Yu');
    await y.click('#joinBtn');
    await x.waitForFunction(() => document.querySelectorAll('#lobPlayers .lp').length === 2);
    await x.click('#startBtn');
    await x.waitForSelector('#vGame:not([hidden])');
    // Xi holds with the mouse, Yu with the space bar
    const box = await x.locator('#holdBtn').boundingBox();
    await x.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await x.mouse.down();
    await y.waitForSelector('#vGame:not([hidden])');
    await y.keyboard.down('Space');
    await x.waitForFunction(() => document.querySelector('#msg').textContent.includes('Let go now'));
    await x.waitForFunction(() => document.querySelector('#msg').textContent.includes('Your time is running'));
    await x.waitForTimeout(300);
    if (process.env.SHOTS) await x.screenshot({ path: `${process.env.SHOTS}/hold-out.png`, fullPage: true });
    await y.keyboard.up('Space');
    await y.waitForFunction(() => document.querySelector('#msg').textContent.includes('You let go at'));
    await x.waitForTimeout(300);
    await x.mouse.up();
    await x.waitForFunction(() => document.querySelector('#msg').textContent.includes('Xi wins round 1'));
    assert.strictEqual(await x.textContent('#score .sc.me .n'), '1');
    if (process.env.SHOTS) await y.screenshot({ path: `${process.env.SHOTS}/hold-out-result.png`, fullPage: true });
    assert.deepStrictEqual(errors, []);
    console.log('hold-out: ok');
  } finally {
    if (browser) await browser.close();
    srv.kill();
  }
})().catch(e => { console.error(e); process.exit(1); });

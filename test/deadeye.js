'use strict';
// Deadeye tests: hand scoring, a scripted game over raw WebSockets with a
// stacked deck, and a browser smoke test of the page.
// Needs Playwright with Chromium installed (`npx playwright install chromium`).
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const WebSocket = require('ws');
const { chromium } = require('playwright');
const H = require('../public/deadeye/hands.js');

// ---------- hand scoring ----------
const best = c => { const b = H.best(c); return H.label(b.kind, b.top); };
assert.strictEqual(best([5, 6, 3, 4, 7, 8]), 'Straight to 8');
assert.strictEqual(best([1, 2, 3, 4, 5, 5]), 'Straight to 5');
assert.strictEqual(best([10, 10, 3, 4, 7, 8]), 'Pair of 10s');
assert.strictEqual(best([7, 7, 7, 2, 2, 9]), 'Full house, 7s full');
assert.strictEqual(best([7, 7, 7, 7, 2, 9]), 'Four 7s');
assert.strictEqual(best([9, 9, 4, 4, 2, 2]), 'Two pair, 9s up');
assert.strictEqual(best([1, 2, 3, 4, 6, 9]), '9 high');
assert.strictEqual(best([6, 6, 6, 5, 4, 3]), 'Three 6s', 'trips beat a non-straight');
assert.ok(H.cmpKey(H.best([4, 5, 6, 7, 8, 1]).key, H.best([9, 9, 9, 1, 2, 3]).key) > 0, 'straight beats three of a kind');
assert.ok(H.cmpKey(H.best([9, 9, 2, 3, 5, 6]).key, H.best([9, 9, 2, 3, 5, 4]).key) > 0, 'kickers break ties');
assert.ok(H.validShot('straight', 5) && !H.validShot('straight', 4) && !H.validShot('nope', 3) && !H.validShot('pair', 11));

// Stacked deck, top card first: 2 shared cards, then 2 private cards for each
// player starting left of the dealer, then 2 more shared cards.
// Board 3 4 | first player 5 6 (straight to 8) | second player 10 10 (pair of 10s) | board 7 8
const DECK = [3, 4, 5, 6, 10, 10, 7, 8, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 8, 9, 9, 9, 9, 10, 10];
const PORT = 3000 + Math.floor(Math.random() * 2000);
const BASE = `http://localhost:${PORT}`;

function client(name) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws/deadeye`);
  const c = { ws, name, state: null, msgs: [], waiters: [] };
  ws.on('message', d => {
    const m = JSON.parse(d);
    if (m.t === 'state') c.state = m;
    c.msgs.push(m);
    for (const w of [...c.waiters]) if (w.pred(m, c)) { c.waiters.splice(c.waiters.indexOf(w), 1); w.res(m); }
  });
  c.send = m => ws.send(JSON.stringify(m));
  c.until = (pred, label = 'condition') => new Promise((res, rej) => {
    if (c.state && pred(c.state, c)) return res(c.state);
    const t = setTimeout(() => rej(new Error(`${name}: timed out waiting for ${label}`)), 5000);
    c.waiters.push({ pred: (m, cc) => m.t === 'state' && pred(m, cc), res: m => { clearTimeout(t); res(m); } });
  });
  c.open = new Promise(r => ws.once('open', r));
  return c;
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, DEADEYE_DECK: DECK.join(','), DEADEYE_SHOWDOWN_MS: '1500' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise(r => srv.stdout.once('data', r));
  let browser;
  try {
    // ---------- protocol: one full hand with a call-out ----------
    const a = client('Ana'), b = client('Ben');
    await Promise.all([a.open, b.open]);
    a.send({ t: 'create', name: 'Ana' });
    const code = (await a.until(s => s.code)).code;
    b.send({ t: 'join', code, name: 'Ben' });
    await a.until(s => s.players.length === 2, 'Ben in lobby');
    b.send({ t: 'start' }); // not the host: ignored
    a.send({ t: 'settings', settings: { start: 30, bank: 40 } });
    await b.until(s => s.settings.start === 30 && s.settings.bank === 40, 'settings');
    a.send({ t: 'start' });
    let s = await a.until(s => s.state === 'betting', 'betting');
    assert.strictEqual(s.pot, 2, 'both ante 1');
    assert.deepStrictEqual(s.board, [3, 4]);
    const first = s.toAct === s.you ? a : b, second = first === a ? b : a;
    const fs = await first.until(s => s.state === 'betting');
    const ss = await second.until(s => s.state === 'betting');
    assert.deepStrictEqual(fs.players.find(p => p.id === fs.you).hole, [5, 6]);
    assert.deepStrictEqual(ss.players.find(p => p.id === ss.you).hole, [10, 10]);
    assert.deepStrictEqual(fs.players.find(p => p.id === ss.you).hole, [0, 0], 'opponent cards hidden');
    assert.strictEqual(s.cap, 29);

    // street 1: bet 5, raise to 10, call
    second.send({ t: 'act', a: 'check' }); // not their turn: ignored
    first.send({ t: 'act', a: 'raise', to: 99 });
    await new Promise(r => setTimeout(r, 100));
    assert.ok(first.msgs.some(m => m.t === 'nope' && /most anyone can bet/.test(m.msg)), 'bet over the cap refused');
    first.send({ t: 'act', a: 'raise', to: 5 });
    await second.until(s => s.toAct === s.you && s.curBet === 5, 'Ben to act on 5');
    second.send({ t: 'act', a: 'raise', to: 10 });
    await first.until(s => s.toAct === s.you && s.curBet === 10, 'raise to 10');
    first.send({ t: 'act', a: 'call' });
    s = await first.until(s => s.street === 2, 'second street');
    assert.deepStrictEqual(s.board, [3, 4, 7, 8]);
    assert.strictEqual(s.pot, 22);
    assert.strictEqual(s.streetMax, 19, 'cap shrinks by what is already in');
    first.send({ t: 'act', a: 'check' });
    await second.until(s => s.toAct === s.you, 'second checks');
    second.send({ t: 'act', a: 'check' });

    // call-outs: each player calls out the other's hand, so the pot is split
    await first.until(s => s.state === 'shots' && s.shotTurn === s.you, 'first shooter');
    first.send({ t: 'shoot', kind: 'pair', top: 10 }); // calls out Ben's hand
    await second.until(s => s.state === 'shots' && s.shotTurn === s.you, 'second shooter');
    second.send({ t: 'shoot', kind: 'straight', top: 4 });
    await new Promise(r => setTimeout(r, 100));
    assert.ok(second.msgs.some(m => m.t === 'nope'), 'impossible call refused');
    second.send({ t: 'shoot', kind: 'straight', top: 8 }); // calls out the first player's hand
    s = await first.until(s => s.state === 'showdown', 'showdown');
    assert.ok(/Every hand was called out/.test(s.result.text), s.result.text);
    assert.strictEqual(s.result.hands.length, 2);
    assert.ok(s.result.hands.every(h => h.hit.length === 1));
    assert.notDeepStrictEqual(s.players.find(p => p.id !== s.you).hole, [0, 0], 'hands revealed at the showdown');
    assert.deepStrictEqual(s.players.map(p => p.chips).sort(), [30, 30], 'split pot');

    // hand 2: same deck, the button moved so the roles swap. Fold to end it.
    s = await a.until(s => s.state === 'betting' && s.hand === 2, 'hand 2');
    const actor = s.toAct === a.state.you ? a : b, other = actor === a ? b : a;
    assert.strictEqual(actor, second, 'button moved');
    actor.send({ t: 'act', a: 'fold' });
    s = await other.until(s => s.state === 'showdown' && s.hand === 2, 'fold win');
    assert.ok(/everyone else folded/.test(s.result.text));
    assert.deepStrictEqual(s.players.find(p => p.id !== s.you).hole, [0, 0], 'folded hands stay hidden');

    // hand 3: the straight is called out, so the pair of 10s wins and banks out
    s = await a.until(s => s.state === 'betting' && s.hand === 3, 'hand 3');
    const p1 = s.toAct === a.state.you ? a : b, p2 = p1 === a ? b : a; // p1 holds 5 6, p2 holds 10 10
    const tens = (await p2.until(s => s.hand === 3)).you;
    p1.send({ t: 'act', a: 'raise', to: 20 });
    await p2.until(s => s.toAct === s.you && s.curBet === 20);
    p2.send({ t: 'act', a: 'call' });
    await p1.until(s => s.street === 2 && s.toAct === s.you);
    assert.strictEqual(p1.state.streetMax, 8);
    p1.send({ t: 'act', a: 'check' });
    await p2.until(s => s.street === 2 && s.toAct === s.you);
    p2.send({ t: 'act', a: 'check' });
    await p1.until(s => s.shotTurn === s.you);
    p1.send({ t: 'shoot', kind: 'pair', top: 9 });
    await p2.until(s => s.shotTurn === s.you);
    p2.send({ t: 'shoot', kind: 'straight', top: 8 });
    s = await a.until(s => s.state === 'over', 'game over');
    assert.strictEqual(s.standings[0].id, tens, 'the bank-out comes first');
    assert.strictEqual(s.standings[0].status, 'banked');
    assert.strictEqual(s.standings.length, 2);
    a.ws.close(); b.ws.close();

    // ---------- browser: lobby, a hand, the call-out panel ----------
    browser = await chromium.launch();
    const errors = [];
    const open = async () => {
      const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
      page.on('pageerror', e => errors.push(e.message));
      return page;
    };
    const x = await open();
    await x.goto(BASE + '/');
    await x.waitForSelector('.game h2');
    assert.ok((await x.$$eval('.game h2', els => els.map(e => e.textContent))).includes('Deadeye'));
    await x.click('a.play[href="deadeye/"]');
    await x.fill('#nameIn', 'Xi');
    await x.click('#createBtn');
    await x.waitForSelector('#vLobby:not([hidden])');
    const room = (await x.textContent('#lobCode')).trim();
    const y = await open();
    await y.goto(`${BASE}/deadeye/#${room}`);
    await y.fill('#nameIn', 'Yu');
    await y.click('#joinBtn');
    await x.waitForFunction(() => document.querySelectorAll('#lobPlayers .lp').length === 2);
    await x.click('#startBtn');
    await x.waitForSelector('#vGame:not([hidden])');
    await y.waitForSelector('#vGame:not([hidden])');
    assert.strictEqual(await x.$$eval('#board .pc:not(.slot)', e => e.length), 2);
    assert.strictEqual(await x.$$eval('#myHand .pc', e => e.length), 2);
    // both betting rounds: whoever has the betting panel checks
    for (let i = 0; i < 4; i++) {
      const pg = await Promise.race([x, y].map(p => p.waitForSelector('#betBox:not([hidden]), #shotBox:not([hidden])').then(() => p)));
      if (await pg.isVisible('#shotBox')) break;
      assert.strictEqual(await pg.textContent('#checkBtn'), 'Check');
      await pg.click('#checkBtn');
      await pg.waitForTimeout(300);
    }
    const shooter = await Promise.race([x, y].map(p => p.waitForSelector('#shotBox:not([hidden])').then(() => p)));
    await shooter.click('#kindSeg button[data-kind="straight"]');
    assert.strictEqual(await shooter.$$eval('#topSeg button', e => e.length), 6, 'straights run to 5–10');
    await shooter.click('#topSeg button[data-top="8"]');
    assert.ok((await shooter.textContent('#shootBtn')).includes('Straight to 8'));
    if (process.env.SHOTS) await shooter.screenshot({ path: `${process.env.SHOTS}/deadeye.png`, fullPage: true });
    await shooter.click('#shootBtn');
    const other2 = shooter === x ? y : x;
    await other2.waitForSelector('#shotBox:not([hidden])');
    await other2.waitForFunction(() => document.querySelector('#shots').textContent.includes('Straight to 8'));
    await other2.click('#passBtn');
    await x.waitForFunction(() => /wins|split|called out/.test(document.querySelector('#result').textContent));
    if (process.env.SHOTS) await x.screenshot({ path: `${process.env.SHOTS}/deadeye-showdown.png`, fullPage: true });
    assert.deepStrictEqual(errors, []);
    console.log('deadeye: ok');
  } finally {
    if (browser) await browser.close();
    srv.kill();
  }
})().catch(e => { console.error(e); process.exit(1); });

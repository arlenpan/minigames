'use strict';
// End-to-end test: starts the server, opens three browsers, and plays.
// Needs Playwright with Chromium installed (`npx playwright install chromium`).
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const PORT = 3000 + Math.floor(Math.random() * 2000);
const BASE = `http://localhost:${PORT}`;
const WORDS = 'Apple Banana Cherry Date Elderberry Fig Grape Huckleberry Imbe Jackfruit Kiwi Lemon Mango Nectarine Orange Papaya Quince Raspberry Strawberry Tangerine Ugli Vanilla Watermelon Xigua Yam Zucchini'.split(' ');
const shots = process.env.SHOTS;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, A2Z_STEAL_ODDS: '0', A2Z_FREE_ODDS: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => srv.stdout.once('data', r));
  const browser = await chromium.launch();
  const errors = [];
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    return page;
  };
  try {
    // landing page lists the game
    const home = await open();
    await home.goto(BASE + '/');
    await home.waitForSelector('.game h2');
    assert.strictEqual(await home.textContent('.game h2'), 'A to Z');
    if (shots) await home.screenshot({ path: `${shots}/landing.png` });
    await home.click('.game .play');
    await home.waitForSelector('#nameIn');
    assert.ok(home.url().endsWith('/a-to-z/'), 'Play goes to the game');

    // Ana creates a room
    const a = home;
    await a.fill('#nameIn', 'Ana');
    await a.click('#createBtn');
    await a.waitForSelector('#vLobby:not([hidden])');
    const code = (await a.textContent('#lobCode')).trim();
    assert.match(code, /^[A-Z]{4}$/);

    // Ben joins with the invite link; Cy joins with the code
    const b = await open();
    await b.goto(`${BASE}/a-to-z/#${code}`);
    await b.fill('#nameIn', 'Ben');
    await b.click('#joinBtn');
    const c = await open();
    await c.goto(`${BASE}/a-to-z/`);
    await c.fill('#nameIn', 'Cy');
    await c.fill('#codeIn', code.toLowerCase());
    await c.click('#joinBtn');
    await a.waitForFunction(() => document.querySelectorAll('#lobPlayers .lp').length === 3);

    // host sets a 90 s timer; everyone sees it
    await a.click('#timeSeg button[data-t="90"]');
    await c.waitForSelector('#timeSeg button[data-t="90"][aria-pressed="true"]');
    assert.ok(await b.isDisabled('#startBtn') || await b.isHidden('#startBtn'), 'only host can start');
    // category packs: swap Classic for Silly and add a custom category
    await a.click('[data-pack="classic"]');
    await a.click('[data-pack="silly"]');
    await a.fill('#customIn', 'Things our dog has eaten\nThings our dog has eaten\nPlaces we have lived');
    await a.click('#lobCode'); // blur saves it
    await c.waitForSelector('[data-pack="silly"][aria-pressed="true"]');
    await c.waitForFunction(() => document.getElementById('customIn').value.split('\n').length === 2);
    assert.ok(await c.isDisabled('[data-pack="food"]'), 'only the host picks packs');
    if (shots) await a.screenshot({ path: `${shots}/lobby.png`, fullPage: true });
    await a.click('#startBtn');

    const pages = { Ana: a, Ben: b, Cy: c };
    await a.waitForSelector('#vGame:not([hidden])');
    const curName = async () => a.evaluate(() => document.querySelector('.p.now b').firstChild.textContent.trim());
    let who = await curName(), p = pages[who];
    const other = Object.values(pages).find(x => x !== p);

    // spin, wait for the clock, answer
    await p.click('#goBtn');
    await p.waitForSelector('#ansForm:not([hidden])', { timeout: 6000 });
    assert.match(await p.textContent('#catNo'), /\u00b7 (Silly|Custom)$/, 'category comes from the chosen packs');
    await p.fill('#ansIn', 'Taylor Swift'); await p.press('#ansIn', 'Enter');
    await p.fill('#ansIn', 'The Beatles'); await p.press('#ansIn', 'Enter');
    await p.fill('#ansIn', 'Tom Thumb'); await p.press('#ansIn', 'Enter'); // T already gone
    await p.waitForFunction(() => document.getElementById('nope').textContent.includes('No unused letter'));
    await p.fill('#ansIn', 'taylor swift'); await p.press('#ansIn', 'Enter'); // same answer twice in one turn
    await p.waitForFunction(() => document.getElementById('nope').textContent.includes('already scored this turn'));
    await other.waitForFunction(() => document.querySelectorAll('#feed li').length === 2);
    const letters = await other.$$eval('#feed .l', els => els.map(e => e.textContent));
    assert.deepStrictEqual(letters, ['T', 'B']);
    assert.ok(!(await other.getAttribute('.k[data-l="T"]', 'class')).includes('on'), 'T is off for watchers');
    if (shots) await other.screenshot({ path: `${shots}/game-watcher.png` });

    // challenge relights B
    await other.click('#feed [data-rej="1"]');
    await p.waitForSelector('.k.on[data-l="B"]');
    await p.waitForSelector('#feed li.x');
    if (shots) await p.screenshot({ path: `${shots}/game-player.png` });

    // tap-to-mark: said out loud, no typing
    assert.ok(await other.isDisabled('.k[data-l="K"]'), 'watchers cannot tap letters');
    await p.click('.k[data-l="K"]');
    await other.waitForFunction(() => [...document.querySelectorAll('#feed li')].some(li => li.textContent.includes('Said out loud') && li.querySelector('.l').textContent === 'K'));
    await other.waitForSelector('.k[data-l="K"]:not(.on)');
    await p.click('.k[data-l="K"]');               // tap again: undo, entry disappears
    await other.waitForSelector('.k.on[data-l="K"]');
    await other.waitForFunction(() => document.querySelectorAll('#feed li').length === 2);
    await p.click('.k[data-l="K"]');               // and mark it for real
    await other.waitForSelector('.k[data-l="K"]:not(.on)');
    if (shots) await p.screenshot({ path: `${shots}/tap.png` });

    // reconnect: reloading keeps the seat
    await other.reload();
    await other.waitForSelector('#vGame:not([hidden])');
    assert.strictEqual(await a.$$eval('.p', e => e.length), 3);

    // end turn, next player gets it
    await p.click('#endBtn');
    await a.waitForFunction(w => document.querySelector('.p.now b').firstChild.textContent.trim() !== w, who, { timeout: 8000 });
    who = await curName(); p = pages[who];
    assert.ok(p, `unexpected current player ${JSON.stringify(who)}`);

    // the next player clears the whole alphabet and wins
    await p.click('#goBtn');
    await p.waitForSelector('#ansForm:not([hidden])', { timeout: 6000 });
    for (const w of WORDS) { await p.fill('#ansIn', w); await p.press('#ansIn', 'Enter'); }
    for (const x of Object.values(pages)) await x.waitForSelector('#winDlg[open]');
    assert.strictEqual(await a.textContent('#winName'), who);
    if (shots) await a.screenshot({ path: `${shots}/win.png` });

    assert.deepStrictEqual(errors, []);
    console.log(`PASS: room ${code}, ${who} won`);
  } catch (e) {
    console.error('FAIL', e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();

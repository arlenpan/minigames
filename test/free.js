'use strict';
// Free turn test: every turn is a Free turn (A2Z_FREE_ODDS=1). The player
// taps one letter, it goes dark and the turn passes on.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const PORT = 7000 + Math.floor(Math.random() * 2000);
const BASE = `http://localhost:${PORT}`;
const shots = process.env.SHOTS;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, A2Z_STEAL_ODDS: '0', A2Z_FREE_ODDS: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => srv.stdout.once('data', r));
  const browser = await chromium.launch();
  const errors = [];
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${BASE}/a-to-z/`);
    return page;
  };
  try {
    const a = await open(), b = await open();
    await a.fill('#nameIn', 'Ana'); await a.click('#createBtn');
    await a.waitForSelector('#vLobby:not([hidden])');
    const code = (await a.textContent('#lobCode')).trim();
    await b.fill('#nameIn', 'Ben'); await b.fill('#codeIn', code); await b.click('#joinBtn');
    await a.waitForFunction(() => document.querySelectorAll('#lobPlayers .lp').length === 2);
    assert.ok(await a.isChecked('#free') && !(await a.isChecked('#lightning')), 'official defaults');
    await a.click('#startBtn');
    // player 1 (Ana, first to join) goes first, and gets a Free turn
    await a.waitForSelector('.p.now');
    assert.strictEqual(await a.evaluate(() => document.querySelector('.p.now b').firstChild.textContent.trim()), 'Ana');
    await a.waitForSelector('.unit.free');
    assert.ok(await a.isDisabled('#goBtn'), 'no spinning on a Free turn');
    assert.ok(await b.isDisabled('.k[data-l="Q"]'), 'only the current player picks');
    if (shots) await a.screenshot({ path: `${shots}/free.png` });
    await a.click('.k[data-l="Q"]');
    await b.waitForSelector('.k[data-l="Q"]:not(.on)');
    await b.waitForFunction(() => document.getElementById('catName').textContent.includes('switched off Q'));
    // then it's Ben's turn
    await a.waitForFunction(() => document.querySelector('.p.now b').firstChild.textContent.trim() === 'Ben', null, { timeout: 8000 });
    assert.strictEqual(await a.$eval('.p .n', e => e.textContent), '25');
    assert.deepStrictEqual(errors, []);
    console.log('PASS: free turn');
  } catch (e) {
    console.error('FAIL', e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();

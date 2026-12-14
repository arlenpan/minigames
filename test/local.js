'use strict';
// Pass-and-play test: one browser, two players. Math.random is scripted so
// the game deals a normal turn, then a Steal turn, then a Free turn.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const PORT = 9000 + Math.floor(Math.random() * 500);
const shots = process.env.SHOTS;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => srv.stdout.once('data', r));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const p = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    p.on('pageerror', e => errors.push(e.message));
    // scripted randomness: values queued in window.__rq, 0.99 otherwise
    await p.addInitScript(() => { window.__rq = []; Math.random = () => (window.__rq.length ? window.__rq.shift() : 0.99); });
    await p.goto(`http://localhost:${PORT}/a-to-z/local.html`);
    const rq = (...v) => p.evaluate(v => window.__rq.push(...v), v);

    // setup: two named players, Silly pack only plus one custom category
    await p.click('#setupBtn');
    await p.click('#countSeg [data-n="2"]');
    await p.fill('#nm0', 'Ana'); await p.fill('#nm1', 'Ben');
    assert.ok(await p.isChecked('#steal') && await p.isChecked('#free') && !(await p.isChecked('#lightning')), 'official defaults');
    await p.click('[data-pack="classic"]'); await p.click('[data-pack="silly"]');
    await p.fill('#customIn', 'Things our dog has eaten');
    if (shots) await p.screenshot({ path: `${shots}/local-setup.png` });
    await p.click('#startGame');

    // turn 1, Ana: normal; the category is from Silly or Custom
    await p.click('#goBtn');                                   // Start (spin)
    await p.waitForFunction(() => document.getElementById('goBtn').textContent === 'Go');
    assert.match(await p.textContent('#catNo'), /(Silly|Custom)$/);
    assert.ok(!(await p.isVisible('#rerollBtn')), 'no re-roll');
    assert.strictEqual(await p.textContent('#lcdSub'), '30 SECONDS');
    await p.click('#goBtn');                                   // Go
    await p.click('.k[data-l="A"]'); await p.click('.k[data-l="B"]');
    await p.click('#endBtn');
    await p.click('#goBtn');                                   // Next player -> Ben, round 1

    // turn 2, Ben: normal
    await p.click('#goBtn');
    await p.waitForFunction(() => document.getElementById('goBtn').textContent === 'Go');
    await p.click('#goBtn');
    await p.click('.k[data-l="Z"]');
    await p.click('#endBtn');

    // turn 3, Ana, round 2: Steal (first random draw < 0.2)
    await rq(0.01);
    await p.click('#goBtn');                                   // Next player
    await p.waitForSelector('.unit.steal');
    await p.click('#picks [data-v="1"]');                      // rob Ben
    await p.waitForFunction(() => document.getElementById('goBtn').textContent === 'Go');
    assert.strictEqual(await p.textContent('#lcdSub'), '15 SECONDS');
    await p.click('#goBtn');
    assert.ok(!(await p.isVisible('#picks')), 'victim list hides once picked');
    assert.ok(await p.isDisabled('.k[data-l="A"]'), 'lit letters cannot be pressed when stealing');
    await p.click('.k[data-l="Z"]');                           // relight Ben's Z
    await p.waitForSelector('.k.on[data-l="Z"]');
    if (shots) await p.screenshot({ path: `${shots}/local-steal.png` });
    await p.click('#endBtn');
    assert.ok(await p.evaluate(() => [...document.querySelectorAll('.p')][1].querySelector('.left').textContent.includes('Z')), 'Ben has Z back');

    // turn 4, Ben: no steal (0.5), then Free (0.05)
    await rq(0.5, 0.05);
    await p.click('#goBtn');
    await p.waitForSelector('.unit.free');
    assert.ok(await p.isDisabled('#goBtn'));
    await p.click('.k[data-l="Q"]');
    await p.waitForFunction(() => document.getElementById('catName').textContent.includes('switched off Q'));
    assert.strictEqual(await p.evaluate(() => [...document.querySelectorAll('.p .n')][1].textContent), '25');

    assert.deepStrictEqual(errors, []);
    console.log('PASS: pass-and-play');
  } catch (e) {
    console.error('FAIL', e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();

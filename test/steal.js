'use strict';
// Steal turn test: forces every eligible turn to be a Steal turn
// (A2Z_STEAL_ODDS=1) and checks that answers relight the victim's letters.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const PORT = 5000 + Math.floor(Math.random() * 2000);
const BASE = `http://localhost:${PORT}`;
const shots = process.env.SHOTS;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, A2Z_STEAL_ODDS: '1', A2Z_FREE_ODDS: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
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
    assert.ok(await a.isChecked('#steal'), 'steal turns on by default');
    await a.click('#startBtn');
    await a.waitForSelector('.p.now');
    const pages = { Ana: a, Ben: b };
    const cur = () => a.evaluate(() => document.querySelector('.p.now b').firstChild.textContent.trim());
    const words = ['Apple', 'Apricot', 'Anchovy', 'Almond'];
    let stole = false;
    for (let turn = 0; turn < 4 && !stole; turn++) {
      const who = await cur(), p = pages[who], other = p === a ? b : a, otherName = p === a ? 'Ben' : 'Ana';
      await p.waitForSelector('#vGame:not([hidden])');
      if (await p.isVisible('#picks')) {
        // Steal turn: pick the opponent, then relight their A
        assert.ok(await other.isVisible('.unit.steal'), 'everyone sees the red Steal unit');
        if (shots) await p.screenshot({ path: `${shots}/steal-pick.png` });
        await p.click(`#picks [data-victim]`);
        await p.waitForSelector('#ansForm:not([hidden])', { timeout: 6000 });
        assert.match(await p.textContent('#ringInfo'), new RegExp(`Stealing from ${otherName}`));
        await p.fill('#ansIn', 'Banana'); await p.press('#ansIn', 'Enter');   // victim hasn't used B
        await p.waitForFunction(() => document.getElementById('nope').textContent.includes('hasn’t used'));
        await p.fill('#ansIn', 'Antelope'); await p.press('#ansIn', 'Enter');
        await other.waitForSelector('.k.on[data-l="A"]');                      // victim's A is back on
        if (shots) await other.screenshot({ path: `${shots}/steal-victim.png` });
        await other.click('#feed [data-rej="0"]');                             // victim challenges
        await p.waitForSelector('.k[data-l="A"]:not(.on)');
        await p.click('.k[data-l="A"]');                                       // tap to relight instead
        await other.waitForSelector('.k.on[data-l="A"]');
        stole = true;
      } else {
        await p.click('#goBtn');
        await p.waitForSelector('#ansForm:not([hidden])', { timeout: 6000 });
        await p.fill('#ansIn', words[turn]); await p.press('#ansIn', 'Enter');
        await p.waitForSelector('.k[data-l="A"]:not(.on)');
        await p.click('#endBtn');
        await a.waitForFunction(w => document.querySelector('.p.now b').firstChild.textContent.trim() !== w, who, { timeout: 8000 });
      }
    }
    assert.ok(stole, 'a Steal turn happened once a player had letters to steal');
    assert.deepStrictEqual(errors, []);
    console.log('PASS: steal turn');
  } catch (e) {
    console.error('FAIL', e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();

// Night Shift rules, shared by the server (require) and the browser (window.NightShift).
// A sheet is three towers of windows. A window holds null (empty), a number,
// or 'X' (blacked out). Numbers must rise from the bottom of a tower to the top.
(function (root) {
  'use strict';
  const BASE = [6, 8, 10];          // floors in each tower before cranes
  const MAX_CRANES = 2;             // extra floors a tower can get
  const NAMES = ['Tower A', 'Tower B', 'Tower C'];
  const MAX_NEON = 8;
  const NEON_SCORE = [0, 1, 3, 6, 10, 15, 21, 28, 36];
  const STALL_SCORE = [0, -2, -5, -9];
  const MAX_STALLS = 3;

  const POWERS = {
    neon: { name: 'Neon', help: 'Hang a neon sign: worth more the more you have.' },
    crane: { name: 'Crane', help: 'Add a floor to the top of a tower (up to 2 per tower).' },
    blackout: { name: 'Blackout', help: 'Black out an empty window. It counts as filled but scores nothing.' },
    echo: { name: 'Echo', help: 'Write the same number again in a different tower.' },
    swap: { name: 'Swap', help: 'Swap two numbers in different towers, if both towers still rise.' },
  };
  const POWER_IDS = Object.keys(POWERS);

  // Shared city goals: three are drawn each game. `first` goes to whoever meets
  // a goal in the earliest round; everyone who meets it later gets `later`.
  const num = c => typeof c === 'number';
  const filled = c => c !== null;
  const complete = t => t.cells.every(filled);
  const GOALS = [
    { id: 'one-tower', text: 'Finish any tower', first: 6, later: 3, test: s => s.towers.some(complete) },
    { id: 'two-towers', text: 'Finish two towers', first: 12, later: 6, test: s => s.towers.filter(complete).length >= 2 },
    { id: 'evens', text: 'Write 5 even numbers in one tower', first: 8, later: 4, test: s => s.towers.some(t => t.cells.filter(c => num(c) && c % 2 === 0).length >= 5) },
    { id: 'neon4', text: 'Hang 4 neon signs', first: 7, later: 3, test: s => s.neon >= 4 },
    { id: 'run4', text: 'Four numbers in a row, one above the other, like 5 6 7 8', first: 9, later: 4, test: s => s.towers.some(t => {
      for (let i = 0; i + 3 < t.cells.length; i++) if ([0, 1, 2, 3].every(k => num(t.cells[i + k]) && t.cells[i + k] === t.cells[i] + k)) return true;
      return false;
    }) },
    { id: 'ends', text: 'Have both a 1 and a 15 on your skyline', first: 6, later: 3, test: s => { const all = s.towers.flatMap(t => t.cells); return all.includes(1) && all.includes(15); } },
    { id: 'cranes', text: 'Build a crane floor on two towers', first: 7, later: 3, test: s => s.towers.filter((t, i) => t.cells.length > BASE[i]).length >= 2 },
    { id: 'tops', text: 'Number the top window of every tower', first: 8, later: 4, test: s => s.towers.every(t => num(t.cells[t.cells.length - 1])) },
    { id: 'no-black', text: 'Finish a tower with no blackouts', first: 9, later: 4, test: s => s.towers.some(t => t.cells.every(num)) },
  ];
  const GOAL_BY_ID = Object.fromEntries(GOALS.map(g => [g.id, g]));

  function newSheet() {
    return { towers: BASE.map(h => ({ cells: Array(h).fill(null) })), neon: 0, stalls: 0 };
  }
  const clone = s => JSON.parse(JSON.stringify(s));
  // 75 cards: every number 1–15 once with each power
  function newDeck() {
    const d = [];
    for (let n = 1; n <= 15; n++) for (const p of POWER_IDS) d.push({ n, p });
    return d;
  }

  // a tower's numbers must strictly rise from the bottom up (blanks and blackouts are skipped)
  function rises(cells) {
    let last = -Infinity;
    for (const c of cells) if (num(c)) { if (c <= last) return false; last = c; }
    return true;
  }
  function canPlace(sheet, t, f, n) {
    const cells = sheet.towers[t] && sheet.towers[t].cells;
    if (!cells || f < 0 || f >= cells.length || cells[f] !== null) return false;
    for (let i = 0; i < f; i++) if (num(cells[i]) && cells[i] >= n) return false;
    for (let i = f + 1; i < cells.length; i++) if (num(cells[i]) && cells[i] <= n) return false;
    return true;
  }
  function spots(sheet, n) {
    const out = [];
    sheet.towers.forEach((tw, t) => tw.cells.forEach((_, f) => { if (canPlace(sheet, t, f, n)) out.push([t, f]); }));
    return out;
  }
  const stuck = (sheet, cards) => cards.every(c => !spots(sheet, c.n).length);
  const full = sheet => sheet.towers.every(complete);

  // Apply one player's turn. turn = { card, at: [t, f], extra } or { stall: true }.
  // extra depends on the power: crane {tower}, blackout {at}, echo {at}, swap {a, b}; null skips it.
  // Returns { sheet } or { err }.
  function play(sheet, cards, turn) {
    const s = clone(sheet);
    if (turn.stall) {
      if (!stuck(s, cards)) return { err: 'You can still write a number somewhere.' };
      s.stalls++;
      return { sheet: s };
    }
    const card = cards[turn.card | 0];
    if (!card) return { err: 'Pick a card.' };
    const [t, f] = turn.at || [];
    if (!canPlace(s, t, f, card.n)) return { err: 'That number doesn’t fit there.' };
    s.towers[t].cells[f] = card.n;
    const x = turn.extra;
    if (!x) return { sheet: s };
    switch (card.p) {
      case 'neon': break;
      case 'crane': {
        const tw = s.towers[x.tower];
        if (!tw || tw.cells.length >= BASE[x.tower] + MAX_CRANES) return { err: 'That tower can’t take another floor.' };
        tw.cells.push(null);
        break;
      }
      case 'blackout': {
        const [bt, bf] = x.at || [];
        if (!s.towers[bt] || s.towers[bt].cells[bf] !== null) return { err: 'Black out an empty window.' };
        s.towers[bt].cells[bf] = 'X';
        break;
      }
      case 'echo': {
        const [et, ef] = x.at || [];
        if (et === t) return { err: 'Echo goes in a different tower.' };
        if (!canPlace(s, et, ef, card.n)) return { err: 'The echo doesn’t fit there.' };
        s.towers[et].cells[ef] = card.n;
        break;
      }
      case 'swap': {
        const [at, af] = x.a || [], [bt, bf] = x.b || [];
        if (at === bt || !s.towers[at] || !s.towers[bt]) return { err: 'Swap numbers in two different towers.' };
        const A = s.towers[at].cells, B = s.towers[bt].cells;
        if (!num(A[af]) || !num(B[bf])) return { err: 'Swap two written numbers.' };
        [A[af], B[bf]] = [B[bf], A[af]];
        if (!rises(A) || !rises(B)) return { err: 'After that swap a tower wouldn’t rise any more.' };
        break;
      }
    }
    return { sheet: s };
  }
  // neon is the one power with no choice to make, so it always applies
  function playWithNeon(sheet, cards, turn) {
    const r = play(sheet, cards, turn);
    if (r.sheet && !turn.stall && cards[turn.card | 0].p === 'neon') r.sheet.neon = Math.min(MAX_NEON, r.sheet.neon + 1);
    return r;
  }

  // Score: finished towers pay 3 per numbered window, unfinished ones 1;
  // then neon, goals and stalls. `goalPts` is what the server awarded.
  function score(sheet, goalPts = 0) {
    let towers = 0;
    for (const t of sheet.towers) towers += t.cells.filter(num).length * (complete(t) ? 3 : 1);
    const neon = NEON_SCORE[sheet.neon];
    const stalls = STALL_SCORE[Math.min(sheet.stalls, MAX_STALLS)];
    return { towers, neon, goals: goalPts, stalls, total: towers + neon + goalPts + stalls };
  }

  const api = { BASE, MAX_CRANES, NAMES, MAX_NEON, NEON_SCORE, STALL_SCORE, MAX_STALLS, POWERS, POWER_IDS, GOALS, GOAL_BY_ID,
    newSheet, newDeck, canPlace, spots, stuck, full, rises, play: playWithNeon, score };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NightShift = api;
})(typeof self !== 'undefined' ? self : this);

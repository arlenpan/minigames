// Deadeye hand logic, shared by the server (require) and the browser (window.Hands).
// Cards are numbers 1–10 with no suits, so there are no flushes. A hand is
// the best 5 of a player's 2 private cards and the 4 shared cards.
(function (root) {
  'use strict';
  // strongest first; `cat` is the rank used for comparing (higher wins)
  const KINDS = [
    { id: 'four', name: 'Four of a kind', cat: 6, tops: [1, 10] },
    { id: 'full', name: 'Full house', cat: 5, tops: [1, 10] },
    { id: 'straight', name: 'Straight', cat: 4, tops: [5, 10] },
    { id: 'trips', name: 'Three of a kind', cat: 3, tops: [1, 10] },
    { id: 'twopair', name: 'Two pair', cat: 2, tops: [2, 10] },
    { id: 'pair', name: 'Pair', cat: 1, tops: [1, 10] },
    { id: 'high', name: 'High card', cat: 0, tops: [6, 10] },
  ];
  const BY_ID = Object.fromEntries(KINDS.map(k => [k.id, k]));
  const BY_CAT = Object.fromEntries(KINDS.map(k => [k.cat, k]));

  // A shot names a kind and its "top" number: the four, the three in a full
  // house, the high card of a straight, the higher pair, and so on.
  function label(kind, top) {
    const s = top + 's';
    switch (kind) {
      case 'four': return `Four ${s}`;
      case 'full': return `Full house, ${s} full`;
      case 'straight': return `Straight to ${top}`;
      case 'trips': return `Three ${s}`;
      case 'twopair': return `Two pair, ${s} up`;
      case 'pair': return `Pair of ${s}`;
      case 'high': return `${top} high`;
    }
    return '?';
  }
  function validShot(kind, top) {
    const k = BY_ID[kind];
    return !!k && Number.isInteger(top) && top >= k.tops[0] && top <= k.tops[1];
  }

  // Score exactly five cards: { kind, top, key } where key compares
  // lexicographically (category, then the values that break ties).
  function score5(cards) {
    const count = new Map();
    for (const c of cards) count.set(c, (count.get(c) || 0) + 1);
    // groups: bigger groups first, then higher values
    const groups = [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    const [a = 0, b = 0] = groups.map(g => g[1]);
    const vals = groups.map(g => g[0]);
    let cat;
    if (a === 4) cat = 6;
    else if (a === 3 && b === 2) cat = 5;
    else if (vals.length === 5 && vals[0] - vals[4] === 4) cat = 4;
    else if (a === 3) cat = 3;
    else if (a === 2 && b === 2) cat = 2;
    else if (a === 2) cat = 1;
    else cat = 0;
    return { kind: BY_CAT[cat].id, top: vals[0], key: [cat, ...vals] };
  }
  function cmpKey(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d) return d;
    }
    return 0;
  }
  // Best five of any number of cards (6 in play; 2–5 while the board fills).
  // With fewer than five cards (early in a hand) it scores what there is, so a
  // straight needs all five and the hint never overstates a hand.
  function best(cards) {
    if (cards.length <= 5) return score5(cards);
    let top = null;
    (function pick(start, chosen) {
      if (chosen.length === 5) {
        const s = score5(chosen);
        if (!top || cmpKey(s.key, top.key) > 0) top = s;
        return;
      }
      for (let i = start; i <= cards.length - (5 - chosen.length); i++) pick(i + 1, [...chosen, cards[i]]);
    })(0, []);
    return top;
  }

  const api = { KINDS, BY_ID, label, validShot, score5, best, cmpKey };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Hands = api;
})(typeof self !== 'undefined' ? self : this);

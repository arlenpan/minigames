'use strict';
// Minigames hub: serves public/ over HTTP and routes WebSocket connections
// to each game's module by path, e.g. /ws/a-to-z.
// Adding a game: put its server logic in games/<id>/game.js (exporting
// { id, connection(ws), sweep() }), its page in public/<id>/, and list it
// in public/games.json.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const GAMES = new Map([require('./games/a-to-z/game'), require('./games/deadeye/game'), require('./games/hold-out/game'), require('./games/night-shift/game')].map(g => [g.id, g]));

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
  // /a-to-z -> /a-to-z/ so relative links on the game page resolve
  if (!path.extname(p) && !p.endsWith('/')) { res.writeHead(301, { location: p + '/' + url.search }); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 16384 });
server.on('upgrade', (req, socket, head) => {
  const m = /^\/ws\/([a-z0-9-]+)$/.exec(new URL(req.url, 'http://x').pathname);
  const game = m && GAMES.get(m[1]);
  if (!game) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    game.connection(ws);
  });
});

// heartbeat: drop dead connections; let games clean up idle rooms
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
  for (const g of GAMES.values()) g.sweep && g.sweep();
}, 20000).unref();

server.listen(PORT, () => console.log(`Minigames on http://localhost:${PORT}`));
module.exports = server;

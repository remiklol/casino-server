// Lobby relay for Casino Heist. Rooms live in memory.
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 9080;
const MAX_PLAYERS = 4, MAX_LOBBIES = 200;
const lobbies = new Map(); // key -> {name, pass, players: Map<id, ws>}
let nextId = 1;

const server = http.createServer((req, res) => res.end('Casino lobby server is running'));
const wss = new WebSocketServer({ server, maxPayload: 4096 });

const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
const num = (v, lo, hi) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0;
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const others = (ws, msg) => { for (const p of ws.lobby.players.values()) if (p !== ws) send(p, msg); };

function cleanLook(look) {
  const out = {};
  for (const [k, v] of Object.entries(look && typeof look === 'object' ? look : {}).slice(0, 30)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[text(k, 16)] = v;
    else if (typeof v === 'string' && /^([0-9a-f]{6})?$/i.test(v)) out[text(k, 16)] = v;
  }
  return out;
}
const info = p => ({ id: p.id, name: p.nick, look: p.look, chips: p.chips });

function leave(ws) {
  const lobby = ws.lobby;
  if (!lobby) return;
  lobby.players.delete(ws.id);
  others(ws, { t: 'left', id: ws.id });
  if (lobby.players.size === 0) lobbies.delete(lobby.key);
  ws.lobby = null;
}

function enter(ws, msg, create) {
  leave(ws);
  const name = text(msg.lobby, 20), pass = text(msg.pass, 20), key = name.toLowerCase();
  if (!name) return send(ws, { t: 'error', msg: 'Enter a lobby name' });
  let lobby = lobbies.get(key);
  if (create) {
    if (lobby) return send(ws, { t: 'error', msg: 'This lobby name is taken' });
    if (lobbies.size >= MAX_LOBBIES) return send(ws, { t: 'error', msg: 'Server is full' });
    lobby = { key, name, pass, players: new Map() };
    lobbies.set(key, lobby);
  } else {
    if (!lobby) return send(ws, { t: 'error', msg: 'Lobby not found' });
    if (lobby.pass !== pass) return send(ws, { t: 'error', msg: 'Wrong password' });
    if (lobby.players.size >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'Lobby is full' });
  }
  ws.nick = text(msg.name, 16) || 'Player';
  ws.look = cleanLook(msg.look);
  ws.chips = num(msg.chips, 0, 1e9);
  ws.lobby = lobby;
  lobby.players.set(ws.id, ws);
  send(ws, { t: 'joined', id: ws.id, lobby: lobby.name, players: [...lobby.players.values()].filter(p => p !== ws).map(info) });
  others(ws, { t: 'peer', ...info(ws) });
}

wss.on('connection', ws => {
  ws.id = nextId++;
  ws.alive = true;
  let count = 0, since = Date.now();
  ws.on('pong', () => ws.alive = true);
  ws.on('error', () => {});
  ws.on('close', () => leave(ws));
  ws.on('message', data => {
    if (Date.now() - since > 1000) { since = Date.now(); count = 0; }
    if (++count > 40) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'create' || m.t === 'join') return enter(ws, m, m.t === 'create');
    if (!ws.lobby) return;
    if (m.t === 'leave') leave(ws);
    else if (m.t === 'state') {
      ws.chips = num(m.chips, 0, 1e9);
      const p = Array.isArray(m.p) ? m.p : [];
      others(ws, { t: 'state', id: ws.id, p: [num(p[0], -999, 999), num(p[1], -999, 999), num(p[2], -999, 999)],
        y: num(m.y, -10, 10), h: num(m.h, -1.5, 1.5), a: text(m.a, 8), c: !!m.c, chips: ws.chips });
    } else if (m.t === 'result') {
      others(ws, { t: 'result', id: ws.id, game: text(m.game, 16), diff: num(m.diff, -1e9, 1e9) });
    } else if (m.t === 'look') {
      ws.look = cleanLook(m.look);
      others(ws, { t: 'peer', ...info(ws) });
    }
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log('Lobby server on port ' + PORT));

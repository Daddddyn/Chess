'use strict';
/* Tempo server — static files + REST + WebSocket multiplayer. Only dependency: ws. */
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const C = require('./shared/chess.js'), OP = require('./shared/openings.js');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUB = path.join(__dirname, 'public');
const TRUST_PROXY = !!process.env.TRUST_PROXY;
const CLASSES = ['bullet', 'blitz', 'rapid', 'classical'];

/* ------------------------------------------------------------------ storage */
fs.mkdirSync(DATA_DIR, { recursive: true });
const DBF = path.join(DATA_DIR, 'db.json');
let db = { users: {}, tokens: {}, games: [], total: 0 };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DBF, 'utf8'))); } catch (e) { /* first run */ }
let dirty = false;
const save = () => { dirty = true; };
function flush() {
  if (!dirty) return; dirty = false;
  const tmp = DBF + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, DBF); } catch (e) { console.error('save failed', e.message); dirty = true; }
}
setInterval(flush, 5000).unref();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { flush(); process.exit(0); });

const byName = {}; for (const id in db.users) byName[db.users[id].name.toLowerCase()] = id;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rnd = (n = 16) => crypto.randomBytes(n).toString('hex');
const shortId = () => crypto.randomBytes(5).toString('base64url').replace(/[-_]/g, 'x').slice(0, 7).toLowerCase();

/* opening explorer: position -> san -> [w,d,l] */
const EXP = new Map();
function expAdd(sans, res) {
  let st = C.fromFen(C.START);
  for (let i = 0; i < Math.min(sans.length, 24); i++) {
    const k = C.key(st), m = C.fromSan(st, sans[i]); if (!m) return;
    let e = EXP.get(k); if (!e) EXP.set(k, e = {});
    const a = e[sans[i]] || (e[sans[i]] = [0, 0, 0]); a[res === '1-0' ? 0 : res === '0-1' ? 2 : 1]++;
    st = C.apply(st, m);
  }
}
for (const g of db.games) expAdd(g.sans, g.res);

/* ------------------------------------------------------------------ users */
const validName = n => /^[A-Za-z0-9_-]{3,20}$/.test(n || '');
function classOf(base, inc) { const t = base + 40 * inc; return t < 180 ? 'bullet' : t < 480 ? 'blitz' : t < 1500 ? 'rapid' : 'classical'; }
function newUser(name, guest) {
  const id = rnd(6); const u = { id, name, guest: !!guest, created: Date.now(), ratings: {}, w: 0, l: 0, d: 0 };
  for (const c of CLASSES) u.ratings[c] = { r: 1200, n: 0 };
  db.users[id] = u; byName[name.toLowerCase()] = id; save(); return u;
}
function guestName() { let n; do { n = 'Guest' + Math.floor(1000 + Math.random() * 9000); } while (byName[n.toLowerCase()]); return n; }
function issueToken(uid) { const t = rnd(24); db.tokens[sha(t)] = uid; save(); return t; }
const userFromToken = t => { const id = t && db.tokens[sha(String(t))]; return id ? db.users[id] : null; };
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 32).toString('hex'); }
const pub = u => ({ id: u.id, name: u.name, guest: u.guest, ratings: u.ratings, w: u.w, l: u.l, d: u.d, created: u.created });

/* ------------------------------------------------------------------ http helpers */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const GZ = new Set(['.html', '.js', '.css', '.json', '.svg', '.wasm', '.txt', '.webmanifest']);
const fileCache = new Map();
function loadFile(fp) {
  const st = fs.statSync(fp), hit = fileCache.get(fp);
  if (hit && hit.mtime === st.mtimeMs) return hit;
  const raw = fs.readFileSync(fp), ext = path.extname(fp);
  const ent = { mtime: st.mtimeMs, raw, gz: GZ.has(ext) && raw.length > 512 ? zlib.gzipSync(raw, { level: 9 }) : null, etag: '"' + sha(raw).slice(0, 20) + '"', ext };
  fileCache.set(fp, ent); return ent;
}
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
function sendFile(req, res, fp) {
  let ent; try { ent = loadFile(fp); } catch { return false; }
  const long = /\/(engine|pieces|fonts)\//.test(fp);
  const h = { ...SEC, 'Content-Type': MIME[ent.ext] || 'application/octet-stream', ETag: ent.etag, 'Cache-Control': long ? 'public, max-age=2592000' : 'no-cache', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === ent.etag) { res.writeHead(304, h); res.end(); return true; }
  const gz = ent.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (gz) h['Content-Encoding'] = 'gzip';
  const body = gz ? ent.gz : ent.raw; h['Content-Length'] = body.length;
  res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body); return true;
}
function json(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(b) }); res.end(b); }
function readBody(req) { return new Promise((ok, no) => { let s = ''; req.on('data', d => { s += d; if (s.length > 20000) { no(new Error('too big')); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch (e) { no(e); } }); }); }
const ipOf = req => TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress : req.socket.remoteAddress;
const hits = new Map();
function limited(key, max, win) { const n = Date.now(), a = (hits.get(key) || []).filter(t => n - t < win); a.push(n); hits.set(key, a); return a.length > max; }
setInterval(() => { const n = Date.now(); for (const [k, a] of hits) if (!a.length || n - a[a.length - 1] > 3600e3) hits.delete(k); }, 600e3).unref();
const bearer = req => (req.headers.authorization || '').replace(/^Bearer /, '');

/* ------------------------------------------------------------------ REST */
async function api(req, res, url) {
  const p = url.pathname, ip = ipOf(req);
  try {
    if (p === '/api/health') return json(res, 200, { ok: true, users: Object.keys(db.users).length, games: db.total });
    if (p === '/api/guest' && req.method === 'POST') {
      if (limited('g' + ip, 20, 3600e3)) return json(res, 429, { error: 'Too many new guests from this network. Try later.' });
      const u = newUser(guestName(), true); return json(res, 200, { token: issueToken(u.id), user: pub(u) });
    }
    if ((p === '/api/register' || p === '/api/login') && req.method === 'POST') {
      if (limited('a' + ip, 15, 600e3)) return json(res, 429, { error: 'Too many attempts. Wait a few minutes.' });
      const b = await readBody(req), name = String(b.username || '').trim(), pw = String(b.password || '');
      if (p === '/api/register') {
        if (!validName(name)) return json(res, 400, { error: 'Username: 3–20 letters, numbers, _ or -.' });
        if (pw.length < 8 || pw.length > 100) return json(res, 400, { error: 'Password must be 8–100 characters.' });
        const cur = userFromToken(bearer(req));
        const taken = byName[name.toLowerCase()];
        if (taken && !(cur && cur.id === taken)) return json(res, 409, { error: 'That username is taken.' });
        let u = cur && cur.guest ? cur : null;                 // upgrade current guest in place → keeps rating & games
        if (u) { delete byName[u.name.toLowerCase()]; u.name = name; byName[name.toLowerCase()] = u.id; u.guest = false; } else u = newUser(name, false);
        u.salt = rnd(16); u.hash = hashPw(pw, u.salt); save();
        return json(res, 200, { token: bearer(req) && cur ? bearer(req) : issueToken(u.id), user: pub(u) });
      }
      const id = byName[name.toLowerCase()], u = id && db.users[id];
      if (!u || !u.hash || !crypto.timingSafeEqual(Buffer.from(hashPw(pw, u.salt), 'hex'), Buffer.from(u.hash, 'hex'))) return json(res, 401, { error: 'Wrong username or password.' });
      return json(res, 200, { token: issueToken(u.id), user: pub(u) });
    }
    if (p === '/api/me') { const u = userFromToken(bearer(req)); return u ? json(res, 200, { user: pub(u) }) : json(res, 401, { error: 'unauth' }); }
    if (p === '/api/leaderboard') {
      const c = CLASSES.includes(url.searchParams.get('c')) ? url.searchParams.get('c') : 'blitz';
      const rows = Object.values(db.users).filter(u => !u.guest && u.ratings[c].n >= 5).sort((a, b) => b.ratings[c].r - a.ratings[c].r).slice(0, 50).map(u => ({ name: u.name, r: u.ratings[c].r, n: u.ratings[c].n }));
      return json(res, 200, { c, rows, note: 'Only registered players with 5+ rated games in this category.' });
    }
    if (p.startsWith('/api/user/')) {
      const id = byName[decodeURIComponent(p.slice(10)).toLowerCase()], u = id && db.users[id]; if (!u) return json(res, 404, { error: 'No such player.' });
      const recent = []; for (let i = db.games.length - 1; i >= 0 && recent.length < 30; i--) { const g = db.games[i]; if (g.w.id === u.id || g.b.id === u.id) recent.push(g); }
      return json(res, 200, { user: pub(u), online: online(u.id), recent });
    }
    if (p.startsWith('/api/game/')) {
      const id = p.slice(10), g = db.games.find(x => x.id === id); if (!g) return json(res, 404, { error: 'Game not found (it may have been trimmed).' });
      return json(res, 200, { game: g, pgn: gamePgn(g) });
    }
    if (p === '/api/live') return json(res, 200, { games: liveList() });
    if (p === '/api/stats') return json(res, 200, { online: sockets.size, playing: [...games.values()].filter(g => g.status === 'playing').length, seeking: queue.length, games: db.total, players: Object.keys(db.users).length });
    if (p === '/api/explorer') {
      let st; try { st = C.fromFen(url.searchParams.get('fen') || C.START); } catch { return json(res, 400, { error: 'bad fen' }); }
      const e = EXP.get(C.key(st)) || {}; const moves = Object.entries(e).map(([san, a]) => ({ san, w: a[0], d: a[1], l: a[2], n: a[0] + a[1] + a[2] })).sort((a, b) => b.n - a.n).slice(0, 12);
      return json(res, 200, { moves, total: moves.reduce((s, m) => s + m.n, 0), source: 'Games finished on this server only.' });
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) { return json(res, 400, { error: 'Bad request' }); }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) return api(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let rel = decodeURIComponent(url.pathname); if (rel.endsWith('/')) rel += 'index.html';
  const base = rel.startsWith('/shared/') ? __dirname : PUB;
  const fp = path.normalize(path.join(base, rel));
  if (!fp.startsWith(base)) { res.writeHead(403); return res.end(); }
  if (path.extname(fp) && sendFile(req, res, fp)) return;
  if (path.extname(fp)) { res.writeHead(404); return res.end('Not found'); }
  if (!sendFile(req, res, path.join(PUB, 'index.html'))) { res.writeHead(500); res.end('index.html missing'); }   // SPA fallback (/g/abc123 links)
});

/* ------------------------------------------------------------------ games */
const games = new Map();      // id -> Game
const sockets = new Set();    // authenticated sockets
const queue = [];             // matchmaking entries
const byUser = new Map();     // userId -> Set<ws>
const online = id => byUser.has(id) && byUser.get(id).size > 0;
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
const gSocks = g => { const s = new Set(); for (const c of ['w', 'b']) { const p = g[c]; if (p && byUser.has(p.id)) for (const w of byUser.get(p.id)) s.add(w); } for (const w of g.watchers) s.add(w); return s; };
const cast = (g, o) => { for (const w of gSocks(g)) send(w, o); };
const ABORT_MS = 30000;

function makeGame(a, b, tc, rated, extra) {
  const white = a, black = b, id = (extra && extra.id) || shortId();
  const g = {
    id, w: white && { id: white.id, name: white.name }, b: black && { id: black.id, name: black.name }, tc, rated: !!rated,
    cls: classOf(tc.base, tc.inc), st: C.fromFen(C.START), keys: [C.key(C.fromFen(C.START))], moves: [], clock: { w: tc.base * 1000, b: tc.base * 1000 },
    status: white && black ? 'playing' : 'waiting', res: null, why: null, turnAt: Date.now(), timer: null, offer: null, tb: null, chat: [], watchers: new Set(), created: Date.now(),
    wantColor: extra && extra.color, owner: extra && extra.owner, rematch: null, deltas: null,
  };
  g.pre = {}; if (white) g.pre.w = white.ratings[g.cls].r; if (black) g.pre.b = black.ratings[g.cls].r;
  games.set(id, g); if (g.status === 'playing') arm(g); return g;
}
function startWaiting(g, joiner) {
  const o = db.users[g.owner]; let ownerWhite = g.wantColor === 'w' ? true : g.wantColor === 'b' ? false : Math.random() < .5;
  const W = ownerWhite ? o : joiner, B = ownerWhite ? joiner : o;
  g.w = { id: W.id, name: W.name }; g.b = { id: B.id, name: B.name }; g.pre = { w: W.ratings[g.cls].r, b: B.ratings[g.cls].r };
  g.status = 'playing'; g.turnAt = Date.now(); arm(g);
}
function snap(g, uid) {
  const col = g.w && g.w.id === uid ? 'w' : g.b && g.b.id === uid ? 'b' : null;
  const pl = c => g[c] && { id: g[c].id, name: g[c].name, r: g.pre[c], guest: !!(db.users[g[c].id] || {}).guest, online: online(g[c].id) };
  return { t: 'game', id: g.id, w: pl('w'), b: pl('b'), tc: g.tc, rated: g.rated, cls: g.cls, status: g.status, res: g.res, why: g.why, deltas: g.deltas,
    sans: g.moves.map(m => m.san), ucis: g.moves.map(m => m.uci), times: g.moves.map(m => m.ms), fen: C.toFen(g.st), clock: liveClock(g), turn: g.st.t, color: col, spectators: g.watchers.size,
    offer: g.offer, tb: g.tb, chat: g.chat.slice(-40), now: Date.now(), abortIn: g.status === 'playing' && g.moves.length < 2 ? Math.max(0, ABORT_MS - (Date.now() - g.turnAt)) : null, rematch: g.rematch && g.rematch.id || null };
}
function liveClock(g) {
  const c = { w: g.clock.w, b: g.clock.b };
  if (g.status === 'playing' && g.moves.length >= 2) c[g.st.t] -= Date.now() - g.turnAt;
  c.w = Math.max(0, Math.round(c.w)); c.b = Math.max(0, Math.round(c.b)); return c;
}
function arm(g) {
  clearTimeout(g.timer); if (g.status !== 'playing') return;
  const delay = g.moves.length < 2 ? ABORT_MS - (Date.now() - g.turnAt) : g.clock[g.st.t] - (Date.now() - g.turnAt);
  g.timer = setTimeout(() => {
    if (g.status !== 'playing') return;
    if (g.moves.length < 2) return end(g, '*', 'aborted (no first move)');
    const loser = g.st.t; g.clock[loser] = 0;
    const winner = loser === 'w' ? 'b' : 'w';
    end(g, C.hasMaterial(g.st, winner === 'w') ? (winner === 'w' ? '1-0' : '0-1') : '1/2-1/2', C.hasMaterial(g.st, winner === 'w') ? (loser === 'w' ? 'White' : 'Black') + ' ran out of time' : 'timeout vs insufficient material');
  }, Math.max(0, delay) + 40);
}
function kFactor(r) { return r.n < 20 ? 40 : r.r < 2400 ? 20 : 10; }
function end(g, res, why) {
  if (g.status === 'ended') return; clearTimeout(g.timer); g.status = 'ended'; g.res = res; g.why = why; g.clock = liveClockFinal(g);
  const counts = g.moves.length >= 2 && res !== '*';
  const W = db.users[g.w.id], B = db.users[g.b.id];
  if (counts) {
    const sw = res === '1-0' ? 1 : res === '0-1' ? 0 : .5, rw = W.ratings[g.cls], rb = B.ratings[g.cls];
    if (g.rated) {
      const ew = 1 / (1 + Math.pow(10, (rb.r - rw.r) / 400)), dw = Math.round(kFactor(rw) * (sw - ew)), db_ = Math.round(kFactor(rb) * ((1 - sw) - (1 - ew)));
      rw.r += dw; rb.r += db_; g.deltas = { w: dw, b: db_ };
    }
    rw.n++; rb.n++; if (sw === 1) { W.w++; B.l++; } else if (sw === 0) { W.l++; B.w++; } else { W.d++; B.d++; }
    const rec = { id: g.id, w: { id: W.id, n: W.name, r: g.pre.w }, b: { id: B.id, n: B.name, r: g.pre.b }, tc: g.tc, cls: g.cls, rated: g.rated, res, why, sans: g.moves.map(m => m.san), ts: Date.now(), dl: g.deltas };
    db.games.push(rec); if (db.games.length > 20000) db.games.splice(0, db.games.length - 20000); db.total++; expAdd(rec.sans, res); save();
  }
  cast(g, { t: 'end', id: g.id, res, why, deltas: g.deltas, clock: g.clock, ratings: counts && g.rated ? { w: W.ratings[g.cls].r, b: B.ratings[g.cls].r } : null });
  setTimeout(() => { if (g.status === 'ended' && !g.watchers.size) games.delete(g.id); }, 30 * 60e3).unref();
}
function liveClockFinal(g) { const c = liveClock(g); return c; }
function playMove(g, ws, uci) {
  if (g.status !== 'playing') return 'Game is not in progress.';
  const col = g.st.t, p = g[col]; if (!p || p.id !== ws.user.id) return 'Not your turn.';
  const m = C.fromUci(g.st, String(uci)); if (!m) return 'Illegal move.';
  const now = Date.now(), el = now - g.turnAt;
  if (g.moves.length >= 2) {
    if (el > g.clock[col]) { g.clock[col] = 0; const win = col === 'w' ? 'b' : 'w'; return end(g, C.hasMaterial(g.st, win === 'w') ? (win === 'w' ? '1-0' : '0-1') : '1/2-1/2', (col === 'w' ? 'White' : 'Black') + ' ran out of time'), null; }
    g.clock[col] = Math.max(1, g.clock[col] - el);
  }
  if (g.moves.length >= 2) g.clock[col] += g.tc.inc * 1000;
  const sn = C.san(g.st, m); g.moves.push({ san: sn, uci: C.uci(m), ms: el }); g.st = C.apply(g.st, m); g.keys.push(C.key(g.st)); g.turnAt = now; g.offer = null; g.tb = null;
  cast(g, { t: 'move', id: g.id, san: sn, uci: C.uci(m), fen: C.toFen(g.st), clock: { w: Math.round(g.clock.w), b: Math.round(g.clock.b) }, turn: g.st.t, ply: g.moves.length, now, check: C.inCheck(g.st) });
  const s = C.status(g.st, g.keys); if (s.over) return end(g, s.res, s.why), null;
  arm(g); return null;
}
function userGame(ws) { for (const g of games.values()) if (g.status === 'playing' && ((g.w && g.w.id === ws.user.id) || (g.b && g.b.id === ws.user.id))) return g; return null; }
function liveList() {
  return [...games.values()].filter(g => g.status === 'playing' && g.moves.length >= 2).sort((a, b) => (b.pre.w + b.pre.b) - (a.pre.w + a.pre.b)).slice(0, 12)
    .map(g => ({ id: g.id, w: g.w.name, b: g.b.name, rw: g.pre.w, rb: g.pre.b, tc: g.tc, cls: g.cls, fen: C.toFen(g.st), plies: g.moves.length, rated: g.rated }));
}

/* ---------------------------------------------------------------- matchmaking */
function seekKey(s) { return s.base + '+' + s.inc + (s.rated ? 'r' : 'c'); }
setInterval(() => {
  const now = Date.now();
  for (let i = 0; i < queue.length; i++) {
    const a = queue[i]; if (!a) continue;
    for (let j = i + 1; j < queue.length; j++) {
      const b = queue[j]; if (!b || a.key !== b.key || a.ws.user.id === b.ws.user.id) continue;
      const ra = a.ws.user.ratings[a.cls].r, rb = b.ws.user.ratings[a.cls].r;
      const range = Math.min(a.range + Math.floor((now - a.since) / 1500) * 25, b.range + Math.floor((now - b.since) / 1500) * 25);
      if (Math.abs(ra - rb) <= Math.max(range, 100)) {
        queue.splice(j, 1); queue.splice(i, 1); i--;
        const white = Math.random() < .5 ? a.ws.user : b.ws.user, black = white === a.ws.user ? b.ws.user : a.ws.user;
        const g = makeGame(white, black, { base: a.base, inc: a.inc }, a.rated);
        for (const e of [a, b]) { send(e.ws, { t: 'matched', id: g.id }); } break;
      }
    }
  }
  for (const e of queue) send(e.ws, { t: 'queue', waited: Math.round((now - e.since) / 1000), range: e.range + Math.floor((now - e.since) / 1500) * 25 });
}, 1000).unref();
const unqueue = ws => { for (let i = queue.length - 1; i >= 0; i--) if (queue[i].ws === ws) queue.splice(i, 1); };

/* ---------------------------------------------------------------- websocket */
const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });
server.on('upgrade', (req, sock, head) => {
  const url = new URL(req.url, 'http://x'); if (url.pathname !== '/ws') return sock.destroy();
  const o = req.headers.origin; if (o) { try { if (new URL(o).host !== req.headers.host && !(process.env.ALLOWED_ORIGINS || '').split(',').includes(o)) return sock.destroy(); } catch { return sock.destroy(); } }
  wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req));
});
const bucket = ws => { const n = Date.now(); ws.tok = Math.min(30, (ws.tok ?? 30) + (n - (ws.tokT || n)) / 1000 * 15); ws.tokT = n; if (ws.tok < 1) return false; ws.tok--; return true; };
const broadcastOnline = () => { const m = JSON.stringify({ t: 'online', n: sockets.size }); for (const w of sockets) if (w.readyState === 1) w.send(m); };
function sanitize(t) { return String(t || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 200); }

wss.on('connection', (ws, req) => {
  ws.alive = true; ws.on('pong', () => ws.alive = true);
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string' || !bucket(ws)) return;
    if (m.t === 'hello') {
      const u = userFromToken(m.token); if (!u) return send(ws, { t: 'unauth' });
      ws.user = u; sockets.add(ws); if (!byUser.has(u.id)) byUser.set(u.id, new Set()); byUser.get(u.id).add(ws);
      send(ws, { t: 'welcome', user: pub(u), online: sockets.size });
      const g = userGame(ws); if (g) { send(ws, { t: 'resume', id: g.id }); cast(g, { t: 'presence', id: g.id, w: online(g.w.id), b: online(g.b.id) }); }
      return broadcastOnline();
    }
    if (!ws.user) return send(ws, { t: 'unauth' });
    const u = ws.user;
    const G = () => games.get(String(m.id));
    switch (m.t) {
      case 'seek': {
        const base = Math.round(+m.base), inc = Math.round(+m.inc);
        if (!(base >= 15 && base <= 10800 && inc >= 0 && inc <= 180)) return send(ws, { t: 'error', msg: 'Invalid time control.' });
        if (userGame(ws)) return send(ws, { t: 'error', msg: 'Finish your current game first.' });
        unqueue(ws); const s = { base, inc, rated: !!m.rated }; queue.push({ ws, base, inc, rated: s.rated, key: seekKey(s), cls: classOf(base, inc), since: Date.now(), range: 75 });
        return send(ws, { t: 'queue', waited: 0, range: 75 });
      }
      case 'unseek': unqueue(ws); return send(ws, { t: 'queue_off' });
      case 'challenge': {
        const base = Math.round(+m.base), inc = Math.round(+m.inc);
        if (!(base >= 15 && base <= 10800 && inc >= 0 && inc <= 180)) return send(ws, { t: 'error', msg: 'Invalid time control.' });
        if (userGame(ws)) return send(ws, { t: 'error', msg: 'Finish your current game first.' });
        for (const g of games.values()) if (g.status === 'waiting' && g.owner === u.id) games.delete(g.id);
        const g = makeGame(null, null, { base, inc }, !!m.rated, { owner: u.id, color: ['w', 'b'].includes(m.color) ? m.color : 'r' });
        g.pre = {}; g.cls = classOf(base, inc); return send(ws, { t: 'challenge', id: g.id });
      }
      case 'join': {
        const g = G(); if (!g) return send(ws, { t: 'error', msg: 'That game does not exist or has expired.', fatal: 1, id: m.id });
        if (g.status === 'waiting') {
          if (g.owner === u.id) { g.watchers.add(ws); return send(ws, { t: 'waiting', id: g.id, tc: g.tc, rated: g.rated }); }
          if (userGame(ws)) return send(ws, { t: 'error', msg: 'Finish your current game first.' });
          startWaiting(g, u); for (const w of gSocks(g)) { w.gid = g.id; send(w, snap(g, w.user.id)); } return;
        }
        g.watchers.delete(ws); if (g.w && g.b && g.w.id !== u.id && g.b.id !== u.id) { g.watchers.add(ws); ws.gid = g.id; }
        send(ws, snap(g, u.id)); if (g.watchers.size) cast(g, { t: 'spectators', id: g.id, n: g.watchers.size }); return;
      }
      case 'leave': { const g = G(); if (g) { g.watchers.delete(ws); if (g.status === 'waiting' && g.owner === u.id) games.delete(g.id); else cast(g, { t: 'spectators', id: g.id, n: g.watchers.size }); } return; }
      case 'move': { const g = G(); if (!g) return; const e = playMove(g, ws, m.uci); if (e) send(ws, { t: 'rejected', id: g.id, msg: e, sans: g.moves.length }); return; }
      case 'resign': { const g = G(); if (!g || g.status !== 'playing') return; const c = g.w.id === u.id ? 'w' : g.b.id === u.id ? 'b' : null; if (!c) return;
        if (g.moves.length < 2) return end(g, '*', 'aborted'); return end(g, c === 'w' ? '0-1' : '1-0', (c === 'w' ? 'White' : 'Black') + ' resigned'); }
      case 'abort': { const g = G(); if (g && g.status === 'playing' && g.moves.length < 2 && (g.w.id === u.id || g.b.id === u.id)) end(g, '*', 'aborted'); return; }
      case 'draw': case 'takeback': {
        const g = G(); if (!g || g.status !== 'playing') return; const c = g.w.id === u.id ? 'w' : g.b.id === u.id ? 'b' : null; if (!c) return;
        const f = m.t === 'draw' ? 'offer' : 'tb', o = c === 'w' ? 'b' : 'w';
        if (m.a === 'offer') { if (g[f] === o) return; if (m.t === 'takeback' && (g.rated || !g.moves.length)) return send(ws, { t: 'error', msg: 'Takebacks are only for casual games with moves played.' }); g[f] = c; return cast(g, { t: 'offer', id: g.id, kind: m.t, from: c }); }
        if (g[f] !== o) return;
        if (m.a === 'accept') {
          if (m.t === 'draw') { g.offer = null; return end(g, '1/2-1/2', 'draw agreed'); }
          // takeback: undo last move made by the requester (if it's the opponent's turn) else last two plies
          const n = g.st.t === c ? 2 : 1; for (let i = 0; i < n && g.moves.length; i++) { g.moves.pop(); g.keys.pop(); }
          let st = C.fromFen(C.START); for (const mv of g.moves) st = C.apply(st, C.fromUci(st, mv.uci)); g.st = st; g.tb = null; g.turnAt = Date.now(); arm(g);
          for (const w of gSocks(g)) send(w, snap(g, w.user.id)); return;
        }
        g[f] = null; return cast(g, { t: 'offer', id: g.id, kind: m.t, from: null, declined: true });
      }
      case 'rematch': {
        const g = G(); if (!g || g.status !== 'ended') return; const c = g.w.id === u.id ? 'w' : g.b.id === u.id ? 'b' : null; if (!c) return;
        if (g.rematch && g.rematch.from !== c) { const n = makeGame(db.users[g.b.id], db.users[g.w.id], g.tc, g.rated); g.rematch.id = n.id; cast(g, { t: 'rematch', id: g.id, to: n.id }); return; }
        g.rematch = { from: c }; return cast(g, { t: 'rematch_offer', id: g.id, from: c });
      }
      case 'chat': {
        const g = G(); if (!g) return; const text = sanitize(m.text); if (!text) return; const n = Date.now(); if (n - (ws.lastChat || 0) < 700) return; ws.lastChat = n;
        const c = g.w && g.w.id === u.id ? 'w' : g.b && g.b.id === u.id ? 'b' : 's'; const line = { n: u.name, c, text, ts: n }; g.chat.push(line); if (g.chat.length > 100) g.chat.shift();
        return cast(g, { t: 'chat', id: g.id, ...line });
      }
      case 'live': return send(ws, { t: 'live', games: liveList() });
      case 'ping': return send(ws, { t: 'pong', ts: m.ts, now: Date.now() });
    }
  });
  ws.on('close', () => {
    unqueue(ws); if (!ws.user) return; sockets.delete(ws); const set = byUser.get(ws.user.id); if (set) { set.delete(ws); if (!set.size) byUser.delete(ws.user.id); }
    for (const g of games.values()) { g.watchers.delete(ws); if (g.status === 'waiting' && g.owner === ws.user.id && !online(ws.user.id)) games.delete(g.id);
      else if (g.w && g.b && (g.w.id === ws.user.id || g.b.id === ws.user.id) && g.status === 'playing') cast(g, { t: 'presence', id: g.id, w: online(g.w.id), b: online(g.b.id) }); }
    broadcastOnline();
  });
  ws.on('error', () => {});
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch { } } }, 30000).unref();

function gamePgn(g) {
  const d = new Date(g.ts), tags = { Event: (g.rated ? 'Rated ' : 'Casual ') + g.cls + ' game', Site: 'Tempo', Date: `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${String(d.getUTCDate()).padStart(2, '0')}`, White: g.w.n, Black: g.b.n, Result: g.res, WhiteElo: g.w.r, BlackElo: g.b.r, TimeControl: g.tc.base + '+' + g.tc.inc, Termination: g.why };
  const o = OP.nameFor(g.sans); if (o) tags.Opening = o; return C.makePgn(tags, g.sans, g.res);
}

if (require.main === module) server.listen(PORT, () => console.log(`Tempo listening on :${PORT}  (data: ${DATA_DIR})`));
module.exports = { server, db, C };

# Tempo — free chess you host yourself

Live multiplayer (random pairing by rating, friend links, spectating, chat, draws, takebacks, rematches), Stockfish 19 in the browser
(8 strength levels + hints + analysis), full-game review with accuracy, an opening explorer, a Stockfish-generated puzzle set,
accounts, per-category ratings and leaderboards. One Node process, one dependency (`ws`), no database server, no build step.

## Run it
```bash
npm install
npm start            # http://localhost:3000
npm test             # multiplayer smoke test (two clients, mate, rating change, PGN)
npm run puzzles      # (re)generate puzzles with Stockfish; PUZZLE_SECONDS=900 for more/harder ones
```
Env: `PORT`, `DATA_DIR` (where `db.json` lives), `TRUST_PROXY=1` (behind nginx/Caddy/Cloudflare so rate limits see real IPs),
`ALLOWED_ORIGINS` (extra WebSocket origins, comma-separated; same-host is always allowed).

## Put it online (cheapest first)
You need somewhere that runs a **long-lived Node process with WebSockets**. Static hosts (GitHub Pages, Netlify, Vercel static) cannot do multiplayer.
1. **Oracle Cloud "Always Free" VM** or any $4–5 VPS — the only option here that is both free-ish and keeps your data.
   `git clone`, `npm ci --omit=dev`, run with `pm2 start server.js`, put Caddy in front (`yourdomain.com { reverse_proxy localhost:3000 }`) for HTTPS, set `TRUST_PROXY=1`.
2. **Your own PC / Raspberry Pi + Cloudflare Tunnel** — free, HTTPS included: `cloudflared tunnel --url http://localhost:3000`.
3. **Render / Railway / Fly.io / any Docker host** — a `Dockerfile` and `render.yaml` are included. Free tiers change often: on most, the disk is wiped on each deploy/restart
   (accounts, ratings and games vanish) and the app sleeps when idle. Attach a persistent volume and point `DATA_DIR` at it, or accept a reset.
Always serve over HTTPS in production (the site then uses `wss://` automatically).

## What is real, and what is not
* **Ratings** are Elo-style (K 40 → 20 → 10), per category (bullet/blitz/rapid/classical, Lichess time thresholds), computed on *your* server. They are not comparable to Lichess/Chess.com/FIDE.
* **Leaderboard / profiles / live counts / opening explorer** show only data from your server. A fresh install is empty until people play. Nothing is invented.
* **Computer levels** use Stockfish's `UCI_Elo` limiter (≈1320–2700 on Stockfish's own scale) — approximate, not a promise about human ratings.
* **Review accuracy** uses the published Lichess win-chance and accuracy formulas with a simple average at depth 14, so numbers differ from Lichess's.
* **Puzzles**: the bundled set is small (generated in a few minutes on one core). Run `npm run puzzles` with a bigger `PUZZLE_SECONDS` on a multi-core machine for more and harder ones.
  Difficulty = engine depth needed to find the move, not a rating.
* **Clocks** are server-authoritative (no lag compensation yet). A player who disconnects simply runs out of time.
* **Not included:** tournaments, variants/Chess960, email/password reset, moderation tools, push notifications, mobile apps. There is no cheat detection.
* Accounts are username + password (scrypt). There is **no password reset**. Guests are real accounts with a token in `localStorage` and can claim a name later without losing games.
* Data is one JSON file written atomically every 5 s. Fine for hundreds of players; move to SQLite/Postgres if you grow beyond that.

## Layout
```
server.js            HTTP + REST + WebSocket game server (authoritative rules, clocks, ratings, matchmaking)
shared/chess.js      rules engine used by BOTH server and browser (perft-tested), SAN/PGN
shared/openings.js   opening names (89 hand-written lines, each verified legal)
public/              the site: ES modules, no bundler
  js/views/*         lobby, game, computer, analysis, puzzles, openings, watch/players/profile/settings
  engine/            Stockfish 19 lite (WASM) — GPLv3
  pieces/            cburnett, merida (GPLv2+), chessnut (Apache-2.0), spatial (MIT) — from the Lichess repo
scripts/             make-puzzles.js, selftest.js
```
## Licence
Because it bundles Stockfish (GPLv3) and GPL piece sets, distribute the whole thing under **GPL-3.0-or-later**: if you publish a modified copy, publish its source too. Font: Schibsted Grotesk (SIL OFL). See `THIRD-PARTY.md`.

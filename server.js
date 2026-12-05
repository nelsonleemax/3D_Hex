// server.js  —  3D Hex multiplayer server with lobby
// Run with:  node server.js
// Requires:  npm install express socket.io
//
// Many games can run at once.  Each game lives in its own "room" with its own
// shared state and exactly two seats.  Players get into a room in one of three ways:
//   * "Play with a stranger"  — the server pairs two waiting players.
//   * "Create private game"   — the server makes a room and a code like HEX-4827;
//                               the creator gives the code (or a link) to a friend.
//   * "Join private game"     — the friend enters the code (or opens the link).
// Each client keeps its own display/camera settings; only game state is shared.

const express = require('express');
const http    = require('http');
const { Server } = require('socket.io');
const path    = require('path');
const fs      = require('fs');
const Rules   = require('./hex_rules');
const BotAI   = require('./hex_ai');
let BotNative = null;
try { BotNative = require('./hex_ai_native'); } catch (e) { console.log('native bot module not loaded:', e.message); }

// ── CSV statistics ────────────────────────────────────────────────────────────
// Written to disk (persists within a Render session; lost on redeploy unless
// a persistent disk is mounted at /data). Also served at GET /statistics.csv.
// Fields: first_player, red_turns_per_move, random_sites, actual_levels, winner, date (mm/dd/yyyy)
// One file for all rooms: every completed game from every room is one row.
const CSV_PATH = process.env.CSV_PATH || path.join(__dirname, 'statistics_with_date.csv');
const CSV_HEADER = 'first_player,red_turns_per_move,random_sites,actual_levels,winner,date\n';

let csvData = '';
try {
  csvData = fs.readFileSync(CSV_PATH, 'utf8');
  if (!csvData.startsWith('first_player')) {
    csvData = CSV_HEADER + csvData;
  } else if (!/^[^\n]*,date\s*\n/.test(csvData)) {
    // header from an older version of the file: add the extra column heading
    csvData = csvData.replace(/^[^\n]*\n/, CSV_HEADER);
  }
} catch (e) {
  csvData = CSV_HEADER;
  try { fs.writeFileSync(CSV_PATH, csvData); } catch (e2) {}
}

// ── Who won: two numbering systems ───────────────────────────────────────────
// INSIDE the game (state.winning_player, the 'win' and 'win_declared' messages, and
// the client's own win test) the numbering is:  1 = GREEN won,  2 = RED won.
// The STATISTICS FILE uses the numbering you specified:  1 = red won,  2 = green won.
// Convert only here, when writing the file.
const GREEN_WON = 1, RED_WON = 2;
function csvWinnerCode(winningPlayer) { return winningPlayer === RED_WON ? 1 : 2; }

// Today's date as mm/dd/yyyy, in Pacific time (the server itself runs on UTC).
function csvDate() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const get = t => parts.find(p => p.type === t).value;
  return get('month') + '/' + get('day') + '/' + get('year');
}

function appendGameResult(state, winningPlayer) {
  const row = [
    state.saved_first_player,          // 1 = red moved first, 2 = green moved first
    state.redturns.toFixed(5),
    state.random_sites,
    state.actual_levels,
    csvWinnerCode(winningPlayer),      // 1 = red won, 2 = green won
    csvDate()                          // mm/dd/yyyy
  ].join(',') + '\n';
  csvData += row;
  try { fs.writeFileSync(CSV_PATH, csvData); } catch (e) {}
  console.log('Game result recorded:', row.trim());
}

const app    = express();
const server = http.createServer(app);
const STARTED_AT = new Date();
const io     = new Server(server, {
  cors: { origin: '*' },
  // Background browser tabs are throttled and answer pings late; be patient before
  // deciding that a player has gone.
  pingInterval: 25000,
  pingTimeout: 60000
});

// Log anything that would otherwise kill the process silently.
process.on('uncaughtException',  (err) => console.error(new Date().toISOString(), 'uncaughtException', err));
process.on('unhandledRejection', (err) => console.error(new Date().toISOString(), 'unhandledRejection', err));
process.on('SIGTERM', () => console.log(new Date().toISOString(), 'SIGTERM received: Render is stopping this server'));

// Serve game files from the same directory as server.js
app.use(express.static(__dirname));

// Serve the game when the browser requests just '/'  (also with ?room=HEX-1234)
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '3D_Hex_multiplayer.html'));
});

// Download statistics
function sendStats(req, res) {
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="statistics_with_date.csv"');
  res.send(csvData);
}
// Quick health check: open /status to see how long the server has been up.  If the
// uptime is much shorter than you expect, the server restarted and lost its games.
// Read-only game status for programs that cannot watch the screen.
//   /status                      server uptime and number of rooms
//   /status?room=HEX-1234        the state of one game (JSON)
//   ...&text=1                   the same, as plain text
//   ...&since=17&wait=25         wait up to 25 s for something to change after version 17
function futureRedMovesServer(state, n) {
  const out = []; let r = state.red_moves;
  if (state.player === 1) { do { r -= 1; } while (r > 0); r += state.redturns; }
  for (let i = 0; i < n; ++i) {
    let c = 0; do { r -= 1; ++c; } while (r > 0);
    out.push(c); r += state.redturns;
  }
  return out;
}
function roomStatus(room) {
  const st = room.state;
  const red = [], green = [];
  for (let i = 0; i < st.sphere_colors.length; ++i) {
    const lk = [Math.floor(i / 19), i % 19];
    if (st.sphere_colors[i] === 1) red.push(lk); else if (st.sphere_colors[i] === 2) green.push(lk);
  }
  const last = room.move_log.length ? room.move_log[room.move_log.length - 1] : null;
  return {
    room: room.code, version: room.version, time: new Date().toISOString(),
    game_over: st.winning_player > 0,
    winner: st.winning_player === GREEN_WON ? 'green' : st.winning_player === RED_WON ? 'red' : null,
    to_move: st.player === 1 ? 'red' : 'green',
    red_placements_left_this_turn: st.player === 1 ? Math.ceil(st.red_moves) : 0,
    future_red_moves: futureRedMovesServer(st, 16),
    moves_made: st.moves,
    last_move: last,
    moves: room.move_log,
    red_stones: red, green_stones: green,
    score: { red_wins: st.red_wins, green_wins: st.green_wins },
    first_player: st.saved_first_player === 1 ? 'red' : 'green',
    redturns: st.redturns, layers: st.actual_levels,
    seats_filled: { red: !!room.seats[1], green: !!room.seats[2] },
    seats_waiting_for_player_to_return: { red: !!(room.seats[1] && graceTimers.has(room.seats[1])),
                                          green: !!(room.seats[2] && graceTimers.has(room.seats[2])) }
  };
}
function statusText(s) {
  const L = [];
  L.push('room ' + s.room + '  version ' + s.version + '  ' + s.time);
  L.push(s.game_over ? 'GAME OVER: ' + s.winner + ' wins' : 'to move: ' + s.to_move +
         (s.to_move === 'red' ? ', red placements left this turn: ' + s.red_placements_left_this_turn : ''));
  L.push('moves made: ' + s.moves_made + '   score: red ' + s.score.red_wins + ', green ' + s.score.green_wins);
  L.push('future red moves: ' + s.future_red_moves.join(' '));
  L.push('last move: ' + (s.last_move ? '#' + s.last_move.n + ' ' + s.last_move.by + ' level ' + s.last_move.level + ', k ' + s.last_move.k + ' at ' + s.last_move.at : 'none'));
  L.push('moves (oldest first): ' + s.moves.map(m => m.by[0].toUpperCase() + ' ' + m.level + ',' + m.k).join(' | '));
  L.push('red stones (level,k): ' + s.red_stones.map(p => p.join(',')).join(' | '));
  L.push('green stones (level,k): ' + s.green_stones.map(p => p.join(',')).join(' | '));
  return L.join('\n') + '\n';
}
app.get('/status', (req, res) => {
  const code = req.query.room ? String(req.query.room).toUpperCase() : null;
  if (!code) {
    res.json({ started: STARTED_AT.toISOString(), uptime_seconds: Math.round(process.uptime()),
               rooms: rooms.size, connections: io.sockets.sockets.size });
    return;
  }
  const send = () => {
    const room = rooms.get(code);
    if (!room) { res.status(404).type('text/plain').send('No such game: ' + code + '\n'); return; }
    const s = roomStatus(room);
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.text) res.type('text/plain').send(statusText(s)); else res.json(s);
  };
  const since = req.query.since !== undefined ? parseInt(req.query.since, 10) : NaN;
  const wait  = Math.min(55, Math.max(0, parseInt(req.query.wait, 10) || 0));
  const room0 = rooms.get(code);
  if (!room0 || isNaN(since) || wait === 0 || room0.version !== since) { send(); return; }
  // long poll: answer as soon as the game changes, or after `wait` seconds
  const t0 = Date.now();
  const iv = setInterval(() => {
    const r = rooms.get(code);
    if (!r || r.version !== since || Date.now() - t0 >= wait * 1000) { clearInterval(iv); send(); }
  }, 300);
  req.on('close', () => clearInterval(iv));
});
app.get('/statistics_with_date.csv', sendStats);
app.get('/statistics.csv', sendStats);   // old address still works

// ── Game state (one per room) ────────────────────────────────────────────────
// This mirrors the variables in the client that both players must agree on.

const DEFAULT_LEVELS   = 9;
const DEFAULT_REDTURNS = 2.1875;   // average red placements per turn at the start of a game
const MAX_LEVELS       = 20;
const MAX_SITES        = 19 * MAX_LEVELS;
const MAX_CYLINDERS    = 7 * 19 * MAX_LEVELS;

function makeDefaultState() {
  return {
    // game setup (may be changed before first move)
    actual_levels      : DEFAULT_LEVELS,
    redturns           : DEFAULT_REDTURNS,
    saved_first_player : 1,
    red_wins           : 0,      // running score for this room; survives restarts and reloads
    green_wins         : 0,

    // in-progress state
    player             : 1,
    red_moves          : Math.floor(DEFAULT_REDTURNS),   // first red turn = floor(redturns)
    red_moves_incremented : false,
    moves              : 0,
    random_sites       : 0,
    winning_player     : 0,

    // board arrays — sent as plain arrays (JSON-serialisable)
    sphere_colors      : new Array(MAX_SITES).fill(0),
    cylinder_colors    : new Array(MAX_CYLINDERS).fill(0),

    // last move info (needed so either player can undo)
    move_active_level  : 0,
    move_active_k      : 0,
    undo_calls         : 0,
    undo_seat          : 0,      // 1=red 2=green 0=nobody
    red_bidder         : null,   // seat of player who bid for red, null if not yet bid
    pending_random     : null,   // { seat, level, k } when one player pressed space awaiting confirmation
    require_space      : 0,      // when 1, both players must press space to add a random site
  };
}

// ── Rooms ────────────────────────────────────────────────────────────────────
// room = { code, isPrivate, state, seats: {1: socketId|null, 2: socketId|null},
//          entered: { socketId: true } }   // entered = has been sent 'welcome'

const rooms      = new Map();   // code -> room
const socketRoom = new Map();   // socket.id -> room code
let   waitingStranger = null;   // socket.id of the one player waiting for a stranger
const GRACE_MS    = 12 * 60 * 60 * 1000;   // how long a dropped player's seat is held for them
const graceTimers = new Map();   // old socket.id -> { timer, token, code }

function makeRoom(isPrivate) {
  let code;
  do {
    code = 'HEX-' + (1000 + Math.floor(Math.random() * 9000));
  } while (rooms.has(code));
  const room = {
    code, isPrivate,
    state: makeDefaultState(),
    seats: { 1: null, 2: null },
    spectators: new Set(),     // socket ids of people only watching
    move_log: [],              // { n, by, level, k, at } for /status
    version: 0,                // bumped on every change, for /status long-polling
    entered: {}
  };
  rooms.set(code, room);
  console.log(`room ${code} created (${isPrivate ? 'private' : 'stranger'}); rooms now ${rooms.size}`);
  return room;
}

function roomOf(socket) {
  const code = socketRoom.get(socket.id);
  return code ? rooms.get(code) : null;
}

function seatOf(room, socketId) {
  if (room.seats[1] === socketId) return 1;
  if (room.seats[2] === socketId) return 2;
  return null;
}

function joinRoom(socket, room, seat) {
  room.seats[seat] = socket.id;
  socketRoom.set(socket.id, room.code);
  socket.join(room.code);
}

function broadcastState(room) {
  room.version += 1;
  io.to(room.code).emit('state_update', room.state);
  scheduleBot(room);
}

// ── Computer player ──────────────────────────────────────────────────────────
// A bot room has room.bot = { seat, level, id }.  The bot occupies a seat with a fake
// socket id, so the rest of the server treats it like any other player.  The server also
// does what the browsers normally do for a human game in a bot room: it keeps the bond
// colours (cylinder_colors) up to date and it detects the win.
// Place one stone for `seat` (all checks already done) and advance the turn schedule.
function applyMove(room, seat, level, k) {
  const state = room.state, i = 19 * level + k;
  state.move_active_level = level;
  state.move_active_k     = k;
  state.undo_calls        = 0;
  state.sphere_colors[i] = state.player;
  room.move_log.push({ n: state.moves + 1, by: state.player === 1 ? 'red' : 'green', level, k, at: new Date().toISOString() });
  if (state.player === 1) {
    state.red_moves -= 1;
    if (state.red_moves <= 0) {
      state.red_moves          += state.redturns;
      state.red_moves_incremented = true;
      state.player              = 2;
    } else {
      state.red_moves_incremented = false;
    }
  } else {
    state.player              = 1;
    state.red_moves_incremented = false;
  }
  state.moves += 1;
  state.undo_seat = seat;
}

function isBotId(id) { return typeof id === 'string' && id.startsWith('BOT:'); }

function declareWin(room, winning, extra) {
  const state = room.state;
  if (state.winning_player > 0) return;
  state.winning_player = winning;
  if (winning === GREEN_WON) state.green_wins += 1; else state.red_wins += 1;
  room.version += 1;
  appendGameResult(state, winning);
  io.to(room.code).emit('win_declared', Object.assign({ winning_player: winning }, extra || {}));
}

function checkBotRoomWin(room) {
  const state = room.state, L = state.actual_levels;
  const colors = Int8Array.from(state.sphere_colors.slice(0, 19 * L));
  if (room.bot)   // in a game against the computer the server also keeps the bond colours
    state.cylinder_colors = Rules.bondColors(colors, L, state.cylinder_colors.length ? new Array(state.cylinder_colors.length) : null);
  if (Rules.greenWon(colors, L)) return GREEN_WON;
  if (Rules.redWon(colors, L)) return RED_WON;
  return 0;
}

function scheduleBot(room) {
  if (!room.bot || room.botTimer) return;
  const state = room.state;
  if (state.winning_player > 0 || state.player !== room.bot.seat) return;
  const humanSeat = 3 - room.bot.seat;
  if (!room.seats[humanSeat]) return;                     // nobody to play against
  // Before the first move the bot waits until the human dismisses the "change settings"
  // popup (the page then sends 'bot_start'), so there is time to adjust the settings.
  if (state.moves === 0 && !room.botReady) return;
  const delay = 500;
  room.botTimer = setTimeout(async () => {
    room.botTimer = null;
    if (!rooms.has(room.code) || !room.bot || room.botBusy) return;
    const st = room.state;
    if (st.winning_player > 0 || st.player !== room.bot.seat) return;
    const seat = room.bot.seat, moves0 = st.moves, t0 = Date.now();
    room.botBusy = true;
    let mv = null;
    try {
      // the fast native engine runs in its own process; the JavaScript bot is the fallback
      mv = BotNative ? await BotNative.chooseMoveAsync(st, room.bot.level) : BotAI.chooseMove(st, room.bot.level);
    } catch (e) { console.error('bot error in', room.code, e && e.stack || e); }
    room.botBusy = false;
    // the game may have been reset, left or changed while the bot was thinking
    if (!mv || !rooms.has(room.code) || !room.bot || room.state !== st || st.moves !== moves0 ||
        st.winning_player > 0 || st.player !== seat) return;
    console.log(room.code, 'bot level', room.bot.level, 'seat', seat, 'moves', mv.level + '/' + mv.k, (Date.now() - t0) + ' ms',
                BotNative && BotNative.isNative() ? '(native)' : '(js)');
    applyMove(room, seat, mv.level, mv.k);
    const won = checkBotRoomWin(room);
    broadcastState(room);
    if (won) declareWin(room, won);
  }, delay);
}

function emitPlayerList(room) {
  io.to(room.code).emit('player_list', [1, 2].filter(s => room.seats[s]));
}

// Send 'welcome' to every seated player who has not yet entered the game.
// Players who were already in the game are told that an opponent has (re)joined.
function enterGame(room) {
  for (const seat of [1, 2]) {
    const id = room.seats[seat];
    if (!id) continue;
    if (!room.entered[id]) {
      io.to(id).emit('welcome', {
        seat,
        state: room.state,
        code: room.isPrivate ? room.code : null
      });
      room.entered[id] = true;
    } else {
      io.to(id).emit('opponent_joined');
    }
  }
  emitPlayerList(room);
}

// Remove a socket from its room (disconnect, or cancelling a private game).
function leaveRoom(socket) {
  const room = roomOf(socket);
  socketRoom.delete(socket.id);
  if (waitingStranger === socket.id) waitingStranger = null;
  if (!room) return;
  socket.leave(room.code);
  if (room.spectators.delete(socket.id)) return;   // a spectator leaving changes nothing for the players
  const seat = seatOf(room, socket.id);
  if (seat) room.seats[seat] = null;
  delete room.entered[socket.id];
  if (room.bot && !room.seats[3 - room.bot.seat]) {
    clearTimeout(room.botTimer); room.seats[room.bot.seat] = null; room.bot = null;
  }
  if (!room.seats[1] && !room.seats[2]) {
    for (const sid of room.spectators) {
      socketRoom.delete(sid);
      io.to(sid).emit('spectate_ended');
    }
    rooms.delete(room.code);
    console.log(`room ${room.code} closed; rooms now ${rooms.size}`);
  } else {
    io.to(room.code).emit('opponent_left', { seat });
    emitPlayerList(room);
  }
}

// "HEX-4827", "hex 4827", "4827" -> "HEX-4827";  anything else -> null
function normalizeCode(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length === 4 ? 'HEX-' + digits : null;
}

function isInt(x, lo, hi) {
  return Number.isInteger(x) && x >= lo && x <= hi;
}

// ── Connection handling ──────────────────────────────────────────────────────

io.on('connection', (socket) => {
  console.log('connect', socket.id);
  let skipNextDelta = false;

  // A malformed message from any client must never crash the server for everyone.
  function on(eventName, handler) {
    socket.on(eventName, (...args) => {
      try { handler(...args); }
      catch (err) { console.error('error in', eventName, err); }
    });
  }

  // ── Reconnection ─────────────────────────────────────────────────────────
  // Each browser tab has a private token.  If its connection drops (network blip,
  // throttled background tab, ...) the tab reconnects with a NEW socket id and sends
  // 'rejoin' with the same token; it is put back in its seat in the same game.
  on('rejoin', (data) => {
    const token = data && data.token;
    if (typeof token !== 'string' || token.length < 8 || token.length > 64) return;
    socket.hexToken = token;
    if (roomOf(socket)) return;                       // already in a game
    let found = null;                                 // { room, seat, oldId }
    for (const [oldId, g] of graceTimers) {           // old connection already gone
      if (g.token !== token) continue;
      const room = rooms.get(g.code);
      const seat = room ? seatOf(room, oldId) : null;
      clearTimeout(g.timer); graceTimers.delete(oldId);
      if (seat) found = { room, seat, oldId };
      break;
    }
    if (!found) {                                     // old connection not yet noticed as dead
      for (const room of rooms.values()) for (const seat of [1, 2]) {
        const oldId = room.seats[seat], old = oldId && io.sockets.sockets.get(oldId);
        if (old && old.hexToken === token && oldId !== socket.id) found = { room, seat, oldId };
      }
    }
    if (!found) { socket.emit('rejoin_failed'); return; }
    const { room, seat, oldId } = found;
    room.seats[seat] = socket.id;
    socketRoom.delete(oldId);
    socketRoom.set(socket.id, room.code);
    delete room.entered[oldId];
    room.entered[socket.id] = true;
    socket.join(room.code);
    socket.emit('welcome', { seat, state: room.state, code: room.isPrivate ? room.code : null });
    socket.to(room.code).emit('opponent_joined');
    emitPlayerList(room);
    console.log(new Date().toISOString(), 'rejoined', room.code, 'seat', seat, 'old', oldId, 'new', socket.id);
  });

  // ── Lobby ───────────────────────────────────────────────────────────────

  on('find_match', () => {
    if (roomOf(socket)) return;
    // Drop a stale waiter (disconnected, or already placed in a room).
    if (waitingStranger &&
        (!io.sockets.sockets.get(waitingStranger) || socketRoom.has(waitingStranger))) {
      waitingStranger = null;
    }
    if (waitingStranger && waitingStranger !== socket.id) {
      const waiter = io.sockets.sockets.get(waitingStranger);
      waitingStranger = null;
      const room = makeRoom(false);
      joinRoom(waiter, room, 1);
      joinRoom(socket, room, 2);
      enterGame(room);
    } else {
      waitingStranger = socket.id;
      socket.emit('lobby_waiting', { kind: 'stranger' });
    }
  });

  // Play against the computer.  { level: 1-6, color: 'red' | 'green' | 'random' }
  on('play_bot', (opts = {}) => {
    if (roomOf(socket)) return;
    if (waitingStranger === socket.id) waitingStranger = null;
    const level = Math.max(1, Math.min(6, parseInt(opts.level, 10) || 3));
    let human = opts.color === 'red' ? 1 : opts.color === 'green' ? 2 : (Math.random() < 0.5 ? 1 : 2);
    const room = makeRoom(false);
    const botSeat = 3 - human, botId = 'BOT:' + room.code;
    room.bot = { seat: botSeat, level, id: botId };
    room.state.vs_bot = { seat: botSeat, level, name: BotAI.LEVELS[level].name, code: room.code };
    room.botReady = false;
    joinRoom(socket, room, human);
    room.seats[botSeat] = botId;
    room.entered[botId] = true;
    enterGame(room);
    console.log(room.code, 'game against the computer, level', level, 'human is', human === 1 ? 'red' : 'green');
    scheduleBot(room);
  });

  // The human has dismissed the "change settings first" popup: the bot may now open.
  on('bot_start', () => {
    const room = roomOf(socket); if (!room || !room.bot) return;
    if (seatOf(room, socket.id) === null) return;
    room.botReady = true;
    scheduleBot(room);
  });

  on('create_private', () => {
    const existing = roomOf(socket);
    if (existing) {
      // Already created one and still waiting: just show the code again.
      if (!existing.entered[socket.id])
        socket.emit('lobby_waiting', { kind: 'private', code: existing.code });
      return;
    }
    if (waitingStranger === socket.id) waitingStranger = null;
    const room = makeRoom(true);
    joinRoom(socket, room, 1);
    socket.emit('lobby_waiting', { kind: 'private', code: room.code });
  });

  on('join_private', ({ code, seat: wantSeat } = {}) => {
    if (roomOf(socket)) return;
    const normalized = normalizeCode(code);
    const room = normalized ? rooms.get(normalized) : null;
    if (!room || !room.isPrivate) {
      socket.emit('join_failed', {
        message: 'No private game was found with that code. ' +
                 'Check the code, and ask your opponent to confirm that they are still waiting.'
      });
      return;
    }
    const seat = !room.seats[1] ? 1 : (!room.seats[2] ? 2 : null);
    if (seat === null) {
      // Both seats are filled.  If a player's connection is gone and the seat is only
      // being held for them (their browser tab may be lost), whoever joins with the
      // code takes that seat over and carries on the game.  `wantSeat` (1 = red,
      // 2 = green) picks which when both are held.
      const held = [1, 2].filter(x => room.seats[x] && graceTimers.has(room.seats[x]));
      const take = held.length === 0 ? null
                 : (wantSeat === 1 || wantSeat === 2) ? (held.includes(wantSeat) ? wantSeat : null)
                 : held[0];
      if (take) {
        const oldId = room.seats[take], g = graceTimers.get(oldId);
        clearTimeout(g.timer); graceTimers.delete(oldId);
        room.seats[take] = socket.id;
        socketRoom.delete(oldId);
        socketRoom.set(socket.id, room.code);
        delete room.entered[oldId];
        room.entered[socket.id] = true;
        if (waitingStranger === socket.id) waitingStranger = null;
        socket.join(room.code);
        socket.emit('welcome', { seat: take, state: room.state, code: room.code });
        socket.to(room.code).emit('opponent_joined');
        emitPlayerList(room);
        console.log(new Date().toISOString(), 'took over held seat', take, 'of', room.code, 'old', oldId, 'new', socket.id);
        return;
      }
      // Otherwise join as a spectator (can watch, cannot play or chat).
      if (waitingStranger === socket.id) waitingStranger = null;
      room.spectators.add(socket.id);
      socketRoom.set(socket.id, room.code);
      socket.join(room.code);
      socket.emit('welcome', { seat: null, state: room.state, code: room.code });
      socket.emit('player_list', [1, 2].filter(x => room.seats[x]));
      console.log(`spectator joined ${room.code}; spectators now ${room.spectators.size}`);
      return;
    }
    if (waitingStranger === socket.id) waitingStranger = null;
    joinRoom(socket, room, seat);
    enterGame(room);
  });

  on('cancel_wait', () => {
    if (waitingStranger === socket.id) waitingStranger = null;
    const room = roomOf(socket);
    // Only a private-game creator who is still alone may cancel; players already
    // in a game cannot leave through this event.
    if (room && !room.entered[socket.id]) leaveRoom(socket);
    socket.emit('lobby_cancelled');
  });

  // ── Move ────────────────────────────────────────────────────────────────
  // Payload: { level, k }
  on('move', ({ level, k } = {}) => {
    // Every refusal is reported to the sender (with the true state, so the sender's
    // screen can drop the stone it drew optimistically).  The client always sends a
    // cylinder_delta right after a move; skip that one too, or it would overwrite the
    // server's bond colours with colours for a move that never happened.
    const room = roomOf(socket);
    function reject(reason) {
      if (room) skipNextDelta = true;
      socket.emit('move_rejected', { reason, level, k, state: room ? room.state : null });
    }
    if (!room) { reject('Your move was not accepted: you are not in a game (the server may have restarted). Reload the page.'); return; }
    const state = room.state;
    const seat = seatOf(room, socket.id);
    if (seat === null) { reject('Spectators cannot make moves.'); return; }
    if (state.winning_player > 0) { reject('Your move was not accepted: the game is over. Press Enter to start a new game.'); return; }
    if (!isInt(level, 0, state.actual_levels - 1) || !isInt(k, 0, 18)) { reject('Your move was not accepted: invalid position.'); return; }
    if (seat !== state.player) { reject('Your move was not accepted: it is not your turn.'); return; }

    const i = 19 * level + k;
    if (state.sphere_colors[i] !== 0) { reject('Your move was not accepted: level ' + level + ', k ' + k + ' is already occupied.'); return; }

    applyMove(room, seat, level, k);
    const won = checkBotRoomWin(room);   // the server judges every game, not the browsers
    broadcastState(room);
    if (won) declareWin(room, won);
  });

  // ── Cylinder colours delta ───────────────────────────────────────────────
  // After a move the client that made it sends back the updated cylinder_colors
  // (it already ran set_bond_colors locally).  We store it and relay to the other.
  on('cylinder_delta', (cylinder_colors) => {
    if (skipNextDelta) { skipNextDelta = false; return; }   // follows a rejected move
    const room = roomOf(socket); if (!room) return;
    if (seatOf(room, socket.id) === null) return;   // spectators may not change the board
    if (room.bot) return;                           // the server keeps the bond colours itself
    if (!Array.isArray(cylinder_colors) || cylinder_colors.length > MAX_CYLINDERS) return;
    room.state.cylinder_colors = cylinder_colors;
    socket.to(room.code).emit('cylinder_delta', cylinder_colors);
  });

  // ── Win report ───────────────────────────────────────────────────────────
  on('win', ({ winning_player } = {}) => {
    const room = roomOf(socket); if (!room) return;
    const state = room.state;
    if (seatOf(room, socket.id) === null) return;
    if (winning_player !== 1 && winning_player !== 2) return;
    if (room.bot) return;                  // the server judges games against the computer
    // Never take a browser's word for it: check the claim against the server's own board.
    // (A page that missed a reset, or is out of date after a reconnect, can claim a win
    // that does not exist on the real board.)
    const L = state.actual_levels;
    const colors = Int8Array.from(state.sphere_colors.slice(0, 19 * L));
    const real = Rules.greenWon(colors, L) ? GREEN_WON : (Rules.redWon(colors, L) ? RED_WON : 0);
    if (real !== winning_player) {
      console.log(new Date().toISOString(), 'IGNORED false win claim in', room.code, 'claimed', winning_player,
                  'real', real, 'moves', state.moves, 'from seat', seatOf(room, socket.id));
      socket.emit('state_update', state);     // put the claimant's screen right
      return;
    }
    declareWin(room, winning_player);
  });

  // ── Concede ───────────────────────────────────────────────────────────────
  // A player presses Delete to concede; the other player wins.
  on('concede', () => {
    const room = roomOf(socket); if (!room) return;
    const state = room.state;
    const seat = seatOf(room, socket.id);
    if (seat === null || state.winning_player > 0 || state.moves === 0) return;
    // Seat 1 is red and seat 2 is green.  The player who concedes loses, so the
    // OTHER side wins.  (In the game's numbering: red conceding means GREEN_WON.)
    const winning = (seat === 1) ? GREEN_WON : RED_WON;
    state.winning_player = winning;
    if (winning === GREEN_WON) state.green_wins += 1; else state.red_wins += 1;
    room.version += 1;
    appendGameResult(state, winning);
    io.to(room.code).emit('win_declared',
      { winning_player: winning, conceded: true, conceding_seat: seat });
  });

  // ── Undo ────────────────────────────────────────────────────────────────
  // Payload: { expected_moves, target_level, target_k, undoing_seat }
  // If expected_moves doesn't match state.moves, the other player has moved in the
  // meantime (race condition) and the undo is rejected with 'undo_rejected'.
  on('undo', ({ expected_moves, target_level, target_k, undoing_seat } = {}) => {
    const room = roomOf(socket); if (!room) return;
    const state = room.state;
    const seat = seatOf(room, socket.id);
    if (seat === null) return;
    if (room.bot) {   // no take-backs against the computer: put the sender's screen right
      socket.emit('state_update', state);
      return;
    }

    // Allow undo if:
    //  - undo_calls is 0 (first undo in a sequence), OR
    //  - undo_seat matches this player (continuing a multi-step undo)
    if (state.undo_calls !== 0 && state.undo_seat !== seat) return;

    // Race condition check
    if (expected_moves !== undefined && expected_moves !== state.moves) {
      socket.emit('undo_rejected', {
        message: 'Too late to undo — the other player has already moved.'
      });
      return;
    }

    // Use the target from the client's move_history stack if provided,
    // otherwise fall back to move_active_level/k
    const ul = (target_level !== undefined) ? target_level : state.move_active_level;
    const uk = (target_k    !== undefined) ? target_k    : state.move_active_k;
    if (!isInt(ul, 0, state.actual_levels - 1) || !isInt(uk, 0, 18)) return;
    state.sphere_colors[19 * ul + uk] = 0;
    room.move_log.pop();

    // Determine who made this move: use undoing_seat from client if provided.
    // This avoids the bug where (3 - state.player) gives the wrong mover
    // during red sub-moves when state.player hasn't switched yet.
    const mover = undoing_seat || seat;
    if (mover === 1) {
      // Undoing a red sub-move: restore one red placement
      if (state.red_moves_incremented) {
        state.red_moves -= state.redturns;
        state.red_moves_incremented = false;
        state.player = 1; // was green's turn, now back to red
      }
      state.red_moves += 1;
      state.player = 1;
    } else {
      // Undoing a green move
      state.player = 2;
    }
    state.undo_calls  = 1;
    state.undo_seat   = seat; // undo stays with undoing player
    state.moves       = Math.max(0, state.moves - 1);
    broadcastState(room);
  });

  // ── Reset (new game) ─────────────────────────────────────────────────────
  // A fresh game state, but the initial SETTINGS carry over: number of layers,
  // red placements per turn, and the two-player space-bar requirement.
  on('reset', ({ saved_first_player } = {}) => {
    const room = roomOf(socket); if (!room) return;
    if (seatOf(room, socket.id) === null) return;
    const prev = room.state;
    console.log(new Date().toISOString(), 'reset in', room.code, 'by seat', seatOf(room, socket.id),
                'socket', socket.id, '(moves', prev.moves + ', winner', prev.winning_player + ')');
    const next = makeDefaultState();
    next.actual_levels = prev.actual_levels;
    next.redturns      = prev.redturns;
    next.require_space = prev.require_space;
    next.red_wins      = prev.red_wins;
    next.green_wins    = prev.green_wins;
    // The server's own setting is authoritative; a page's copy may be out of date.
    const first = prev.saved_first_player;
    next.player             = first;
    next.saved_first_player = first;
    next.red_moves          = Math.floor(next.redturns);
    room.state = next;
    room.move_log = [];
    if (room.bot) { clearTimeout(room.botTimer); room.botTimer = null; room.botReady = false; next.vs_bot = prev.vs_bot; }
    broadcastState(room);
  });

  // ── Setup changes (before first move) ───────────────────────────────────
  // Payload: { actual_levels } or { redturns } or { add_random: { level, k } } ...
  on('setup', (changes = {}) => {
    const room = roomOf(socket); if (!room) return;
    const state = room.state;
    const seat = seatOf(room, socket.id);
    if (seat === null) return;
    if (state.moves > 0) {         // ignore if game started
      if (changes.first_player !== undefined)
        socket.emit('setup_refused', { reason: 'Cannot change the first player. The game has already started.' });
      return;
    }

    if (changes.actual_levels !== undefined) {
      if (isInt(changes.actual_levels, 2, MAX_LEVELS))
        state.actual_levels = changes.actual_levels;
    }
    if (changes.redturns !== undefined) {
      if (typeof changes.redturns === 'number' && isFinite(changes.redturns) &&
          changes.redturns >= 1 && changes.redturns <= 100) {
        state.redturns  = changes.redturns;
        // Start with floor(redturns) so the first red turn gives floor placements,
        // not ceil. The fractional part accumulates across turns as designed.
        state.red_moves = Math.floor(state.redturns);
      }
    }
    if (changes.add_random !== undefined) {
      const { level, k } = changes.add_random || {};
      if (isInt(level, 0, state.actual_levels - 1) && isInt(k, 0, 18) &&
          state.sphere_colors[19 * level + k] === 0) {
        state.sphere_colors[19 * level + k] = 1;   // always red, regardless of whose turn it is
        state.random_sites += 1;
        // Store level/k so the receiving client can call set_bond_colors directly
        state.move_active_level = level;
        state.move_active_k     = k;
      }
    }
    if (changes.first_player !== undefined) {
      if (changes.first_player === 1 || changes.first_player === 2) {
        state.player             = changes.first_player;
        state.saved_first_player = changes.first_player;
      }
    }
    if (changes.require_space !== undefined) {
      state.require_space = changes.require_space ? 1 : 0;
    }

    // bid_red: the first player to press 'm' becomes red (seat 1).
    // Allowed even after random sites have been added; closed by the first move.
    if (changes.bid_red !== undefined) {
      if (!state.red_bidder) {
        state.red_bidder = seat;
        // If the bidder holds seat 2, swap the two seats so the bidder becomes
        // seat 1 (red).  The clients make the same swap on 'seat_change'; the server
        // must do it too, so that it keeps agreeing with the clients about who is who.
        if (seat === 2) {
          const t = room.seats[1];
          room.seats[1] = room.seats[2];
          room.seats[2] = t;
          if (room.bot) { room.bot.seat = 3 - room.bot.seat; state.vs_bot.seat = room.bot.seat; }
        }
        io.to(room.code).emit('seat_change', { red_seat: seat });
        state.saved_first_player = 1;
        state.player = 1;
        broadcastState(room);
      } else {
        // Someone already bid — inform this client
        socket.emit('bid_rejected', { message: 'Red has already been claimed.' });
      }
      return;
    }
    broadcastState(room);
  });

  // ── Cursor position relay ────────────────────────────────────────────────
  // Relay the active player's cursor position to the other player in the room only.
  // No state stored — purely a display hint.
  on('cursor', (data) => {
    const room = roomOf(socket); if (!room) return;
    if (!data || !isInt(data.level, 0, MAX_LEVELS - 1) || !isInt(data.k, 0, 18)) return;
    // Only the player whose turn it is may move the shared cursor (drops late, stale messages).
    if (seatOf(room, socket.id) !== room.state.player) return;
    socket.to(room.code).emit('cursor', { level: data.level, k: data.k });
  });

  // ── Chat ──────────────────────────────────────────────────────────────────
  on('chat', ({ msg } = {}) => {
    const room = roomOf(socket); if (!room) return;
    const seat = seatOf(room, socket.id);
    if (seat === null) return;
    const who = seat === 1 ? 'Red' : 'Green';
    // Relay to everyone in this room (including sender so they see their own message)
    io.to(room.code).emit('chat', { who, msg: String(msg).slice(0, 300) });
  });

  // ── Space pressed (two-player random site confirmation) ─────────────────────
  on('space_pressed', () => {
    const room = roomOf(socket); if (!room) return;
    const state = room.state;
    const seat = seatOf(room, socket.id);
    if (seat === null || state.moves > 0) return;

    if (!state.pending_random) {
      // First press: pick a random unoccupied site now so both clients use the same one
      let level, k, attempts = 0;
      do {
        level = Math.floor(state.actual_levels * Math.random());
        k     = Math.floor(19 * Math.random());
        attempts++;
      } while (state.sphere_colors[19 * level + k] !== 0 && attempts < 10000);

      state.pending_random = { seat, level, k };
      // Tell both clients — the requester shows a wait message, the other a confirm prompt
      io.to(room.code).emit('pending_random', { requesting_seat: seat });

    } else if (state.pending_random.seat !== seat) {
      // Confirmation from the other player
      const { level, k } = state.pending_random;
      state.pending_random = null;
      state.sphere_colors[19 * level + k] = 1;
      state.random_sites      += 1;
      state.move_active_level  = level;
      state.move_active_k      = k;
      broadcastState(room);

    } else {
      // Same player presses again — cancel
      state.pending_random = null;
      io.to(room.code).emit('random_cancelled');
    }
  });

  // ── Disconnect ───────────────────────────────────────────────────────────
  socket.on('disconnect', (reason) => {
    const room = roomOf(socket);
    const seat = room ? seatOf(room, socket.id) : null;
    console.log(new Date().toISOString(), 'disconnect', socket.id, 'reason:', reason,
                seat ? `(seat ${seat} of ${room.code})` : '');
    if (seat && room.entered[socket.id] && socket.hexToken) {
      // A player in a running game: hold the seat so the same browser can come back.
      const stub = { id: socket.id, leave() {} };
      const timer = setTimeout(() => {
        graceTimers.delete(socket.id);
        console.log(new Date().toISOString(), 'grace period over for', socket.id, 'in', room.code);
        leaveRoom(stub);
      }, GRACE_MS);
      graceTimers.set(socket.id, { timer, token: socket.hexToken, code: room.code });
      io.to(room.code).emit('opponent_left', { seat, reconnecting: true });
      return;
    }
    leaveRoom(socket);
    if (waitingStranger === socket.id) waitingStranger = null;
  });
});

// ── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`3D Hex server listening on http://localhost:${PORT}`);
  console.log('Open that URL in two browser windows; use the lobby to start or join a game.');
});

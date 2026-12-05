'use strict';
// hex_ai_native.js -- runs the fast C++ engine (hexai_linux_x64) as a separate process and falls back
// to the JavaScript bot (hex_ai.js) if the engine is missing or fails.
//   chooseMoveAsync(state, level) -> Promise<{level, k}>
// The engine runs in its own process, so a long search never blocks the web server.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const JS = require('./hex_ai');
const BIN = process.env.HEXAI_BIN || path.join(__dirname, 'hexai_linux_x64');
// level -> engine request (same names and meaning as hex_ai.js levels; 5 and 6 search deeper in the same time)
const MODE = { 1: ['lvl', 1], 2: ['lvl', 2], 3: ['lvl', 3], 4: ['lvl', 4], 5: ['id', 100], 6: ['id', 400] };
const LEVELS = JS.LEVELS;

let child = null, pending = [], buf = '', broken = false, started = 0;
function ensure() {
  if (child || broken) return !broken;
  try { fs.chmodSync(BIN, 0o755); } catch (e) { /* maybe not allowed; try anyway */ }
  try { fs.accessSync(BIN, fs.constants.X_OK); } catch (e) { broken = true; console.log('native engine not available, using JavaScript bot:', e.code); return false; }
  try {
    child = spawn(BIN, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  } catch (e) { broken = true; console.log('native engine failed to start:', e.message); return false; }
  const me = child; started++;
  child.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); const p = pending.shift(); if (p) p.res(line); }
  });
  const fail = (why) => {
    if (child === me) child = null;
    const ps = pending; pending = []; buf = '';
    for (const p of ps) p.rej(new Error(why));
    if (started >= 5) { broken = true; console.log('native engine keeps failing, using JavaScript bot'); }
  };
  child.on('error', e => { console.log('native engine error:', e.message); broken = true; fail('engine error'); });
  child.on('exit', (c, s) => { console.log('native engine exited', c, s); fail('engine exited'); });
  child.stdin.on('error', () => {});
  return true;
}
function request(line) {
  return new Promise((res, rej) => {
    if (!ensure()) return rej(new Error('no engine'));
    pending.push({ res, rej }); child.stdin.write(line + '\n');
  });
}

async function chooseMoveAsync(state, level) {
  const lv = Math.max(1, Math.min(6, level | 0)), L = state.actual_levels, N = 19 * L;
  try {
    const mode = MODE[lv], colors = Array.prototype.slice.call(state.sphere_colors, 0, N).join('');
    const ans = await request(`${L} ${state.redturns} ${state.player} ${state.red_moves} ${mode[0]} ${mode[1]} ${colors}`);
    const [a, b] = ans.split(' ').map(Number);
    if (a >= 0 && b >= 0 && state.sphere_colors[19 * a + b] === 0) return { level: a, k: b };
    throw new Error('bad answer ' + ans);
  } catch (e) {
    return JS.chooseMove(state, level);
  }
}
module.exports = { chooseMoveAsync, LEVELS, isNative: () => !broken };

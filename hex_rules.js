'use strict';
// hex_rules.js -- board geometry and win tests for 3D Hex (shared by the bot and the server).
// The tables below are copied from the browser client so that bot and game agree exactly.
// Colours: 0 empty, 1 red, 2 green.  Green wins by joining level 0 to the last level.
// Red wins when no path of green + empty cells joins level 0 to the last level.

const MOVE = [
   5,  3,  4,  1,  6,  2,    0,  4,  9, 13,  7,  6,   11,  5,  0,  6, 12, 15,
  10, 14,  8,  4,  0,  5,    3,  8, 18,  9,  1,  0,   16, 10,  3,  0,  2, 11,
   2,  0,  1,  7, 17, 12,    6,  1, 13, -1, -1, 17,   14, -1, -1, 18,  4,  3,
   4, 18, -1, -1, 13,  1,   -1, -1, 14,  3,  5, 16,   -1, 16,  5,  2, 15, -1,
  15,  2,  6, 17, -1, -1,    1,  9, -1, -1, -1,  7,   -1, -1, -1,  8,  3, 10,
  -1, 11,  2, 12, -1, -1,   -1, -1, 10,  5, 11, -1,   12,  6,  7, -1, -1, -1,
   8, -1, -1, -1,  9,  4];
const MOVE_INDEX = [1, 5, 0, 0, 5, 4, 6];

const geomCache = new Map();

// Returns { L, N, nbr } where nbr[14*i + j] is the j-th neighbour of site i (or -1).
// j = 0..6 are the "forward" bonds that own cylinder_colors[7*i + j].
function geometry(L) {
  if (geomCache.has(L)) return geomCache.get(L);
  const N = 19 * L, b = new Int16Array(14 * N).fill(-1);
  for (let l = 0; l < L; ++l) for (let k = 0; k < 19; ++k) {
    const i = 19 * l + k;
    for (let j = 0; j < 7; ++j) {
      const m = 14 * i + j;
      const cut =
        ((j === 2 || j === 3) && MOVE[6*k] < 0) || ((j === 1 || j === 4) && MOVE[6*k+5] < 0) ||
        (j === 5 && MOVE[6*k+4] < 0) || (j === 0 && MOVE[6*k+1] < 0) ||
        (l === 0 && (j === 2 || j === 4) && [1,2,3,16,17,18].includes(k)) ||
        (l === 0 && j === 2 && [0,7,12,9,8].includes(k)) ||
        (l === L-1 && j === 6) ||
        (l === L-1 && j === 0 && k !== 17 && k !== 2 && k !== 1 && k !== 3) ||
        (l === L-1 && j === 1 && k !== 18 && k !== 2 && k !== 1 && k !== 3) ||
        (l === L-1 && j === 3 && [6,5,4,13].includes(k)) ||
        (l === L-1 && j === 5 && [14,4,5,6].includes(k));
      if (cut) continue;
      if (j === 6) { b[m] = 19 * (l + 1) + k; continue; }
      const kk = MOVE[6*k + MOVE_INDEX[j]];
      let ll = l;
      if ((j === 0 && k !== 17 && k !== 2 && k !== 1 && k !== 3) ||
          (j === 1 && k !== 18 && k !== 2 && k !== 1 && k !== 3) ||
          (j === 3 && [6,5,4,13].includes(k)) || (j === 5 && [14,4,5,6].includes(k))) ++ll;
      else if (((j === 2 || j === 4) && [1,2,3,16,17,18].includes(k)) ||
               (j === 2 && [0,7,12,9,8].includes(k))) --ll;
      if (kk >= 0) b[m] = 19 * ll + kk;
    }
  }
  for (let i = 0; i < N; ++i) for (let j = 0; j < 7; ++j) {
    const n = b[14*i + j];
    if (n >= 0) b[14*n + j + 7] = i;
  }
  const g = { L, N, nbr: b };
  geomCache.set(L, g);
  return g;
}

// Is there a path of cells where ok(colour) is true from level 0 to the last level?
function connected(colors, L, passEmpty) {
  const g = geometry(L), N = g.N, b = g.nbr, seen = new Uint8Array(N), st = [];
  const ok = c => c === 2 || (passEmpty && c === 0);
  for (let k = 0; k < 19; ++k) if (ok(colors[k])) st.push(k);
  while (st.length) {
    const i = st.pop();
    if (seen[i]) continue; seen[i] = 1;
    if (i >= 19 * (L - 1)) return true;
    for (let j = 0; j < 14; ++j) {
      const n = b[14*i + j];
      if (n >= 0 && !seen[n] && ok(colors[n])) st.push(n);
    }
  }
  return false;
}
const greenWon = (colors, L) => connected(colors, L, false);
const redWon   = (colors, L) => !connected(colors, L, true);

// Colours of all bonds, rebuilt from the stones (same rule as the browser's set_bond_colors).
function bondColors(colors, L, out) {
  const g = geometry(L), b = g.nbr;
  out = out || new Array(7 * 19 * 20).fill(0);
  for (let m = 0; m < out.length; ++m) out[m] = 0;
  for (let i = 0; i < g.N; ++i) {
    const c = colors[i]; if (!c) continue;
    for (let j = 0; j < 7; ++j) {
      const n = b[14*i + j];
      if (n >= 0 && colors[n] === c) out[7*i + j] = c;
    }
  }
  return out;
}

module.exports = { geometry, connected, greenWon, redWon, bondColors };

'use strict';
// hex_ai.js -- computer player for 3D Hex.   chooseMove(state, level, opts) -> {level, k}
// "state" is the server's game state (sphere_colors, actual_levels, player, red_moves, redturns).
//
// Evaluation (from green's point of view):
//   D = fewest more green stones needed to connect level 0 to the last level
//       (green cells cost 0, empty cells cost 1, red cells are blocked)
//   C = fewest more red stones needed to seal every such route (a minimum vertex cut)
//   score = C/redturns - D     -> positive means green is ahead
// Strength levels differ in search depth, candidate width and random noise.
const { geometry } = require('./hex_rules');

const INF = 1e6, BIG = 1e5;
const LEVELS = {
  1: { name: 'Beginner',  random: true },
  2: { name: 'Easy',      depth: 1, noise: 1.5, all: true },
  3: { name: 'Casual',    depth: 1, noise: 0.4, all: true },
  4: { name: 'Medium',    depth: 2, width: [12, 12], noise: 0.1 },
  5: { name: 'Strong',    depth: 3, width: [12, 10, 8], noise: 0 },
  6: { name: 'Strongest', depth: 4, width: [10, 8, 7, 6], noise: 0, ms: 4000 }
};

const flowCache = new Map();
function flowGraph(L) {
  if (flowCache.has(L)) return flowCache.get(L);
  const g = geometry(L), N = g.N, b = g.nbr, S = 2 * N, T = 2 * N + 1;
  const to = [], head = new Int32Array(2 * N + 2).fill(-1), nxt = [];
  function add(u, v) { to.push(v); nxt.push(head[u]); head[u] = to.length - 1;
                       to.push(u); nxt.push(head[v]); head[v] = to.length - 1; return to.length - 2; }
  const cellEdge = new Int32Array(N), inf = [];
  for (let i = 0; i < N; ++i) cellEdge[i] = add(2 * i, 2 * i + 1);
  const fixed = [];
  for (let i = 0; i < N; ++i) for (let j = 0; j < 14; ++j) { const n = b[14*i + j]; if (n >= 0) fixed.push(add(2*i + 1, 2*n)); }
  for (let k = 0; k < 19; ++k) fixed.push(add(S, 2 * k));
  for (let k = 0; k < 19; ++k) fixed.push(add(2 * (19 * (L - 1) + k) + 1, T));
  const F = { N, S, T, to: Int32Array.from(to), nxt: Int32Array.from(nxt), head, cellEdge, fixed: Int32Array.from(fixed),
              cap: new Int32Array(to.length), prev: new Int32Array(2 * N + 2), q: new Int32Array(2 * N + 2) };
  flowCache.set(L, F);
  return F;
}

// minimum number of red stones that would seal all green routes (vertex min cut)
function minCut(colors, L, limit) {
  const F = flowGraph(L), { N, S, T, to, nxt, head, cap, prev, q } = F;
  cap.fill(0);
  for (const e of F.fixed) cap[e] = 1000;
  for (let i = 0; i < N; ++i) cap[F.cellEdge[i]] = colors[i] === 1 ? 0 : (colors[i] === 2 ? 1000 : 1);
  let flow = 0;
  while (flow < limit) {
    prev.fill(-1); let qh = 0, qt = 0; q[qt++] = S; prev[S] = -2;
    while (qh < qt && prev[T] === -1) {
      const u = q[qh++];
      for (let e = head[u]; e >= 0; e = nxt[e]) {
        const v = to[e];
        if (cap[e] > 0 && prev[v] === -1) { prev[v] = e; q[qt++] = v; }
      }
    }
    if (prev[T] === -1) break;
    let v = T, bott = 1000;
    while (v !== S) { const e = prev[v]; if (cap[e] < bott) bott = cap[e]; v = to[e ^ 1]; }
    v = T;
    while (v !== S) { const e = prev[v]; cap[e] -= bott; cap[e ^ 1] += bott; v = to[e ^ 1]; }
    flow += bott;
  }
  return flow;
}

// 0-1 shortest distances (cost of cells on the path, both ends included) from level 0 (top)
// or from the last level (bottom).  Red cells are blocked.
function dist01(colors, L, top, out) {
  const g = geometry(L), b = g.nbr, N = g.N;
  out.fill(INF);
  let q0 = [], q1 = [];
  for (let k = 0; k < 19; ++k) {
    const s = top ? k : 19 * (L - 1) + k, c = colors[s];
    if (c === 1) continue;
    const cost = c === 2 ? 0 : 1;
    out[s] = cost; (cost === 0 ? q0 : q1).push(s);
  }
  let d = 0;
  while (q0.length || q1.length) {
    while (q0.length) {
      const u = q0.pop(); if (out[u] !== d) continue;
      for (let j = 0; j < 14; ++j) {
        const n = b[14*u + j]; if (n < 0) continue;
        const c = colors[n]; if (c === 1) continue;
        const nd = d + (c === 2 ? 0 : 1);
        if (nd < out[n]) { out[n] = nd; (nd === d ? q0 : q1).push(n); }
      }
    }
    q0 = q1; q1 = []; ++d;
  }
}

class Search {
  constructor(colors, L, redturns, deadline) {
    this.c = colors; this.L = L; this.N = 19 * L; this.r = redturns; this.deadline = deadline; this.nodes = 0; this.timeUp = false;
  }
  // distance to connect, or INF; fills dF
  D(dF) {
    dist01(this.c, this.L, true, dF);
    let D = INF; const base = 19 * (this.L - 1);
    for (let k = 0; k < 19; ++k) if (dF[base + k] < D) D = dF[base + k];
    return D;
  }
  evalLeaf(D) {
    const C = minCut(this.c, this.L, 60);
    return C / this.r - D;
  }
  // next turn state after a stone by `player` (same rules as the server)
  static turn(player, rm, r) {
    if (player === 1) { rm -= 1; if (rm <= 0) return [2, rm + r]; return [1, rm]; }
    return [1, rm];
  }
  // returns score from green's point of view; maximising when player===2
  node(depth, player, rm, alpha, beta, widths) {
    ++this.nodes;
    if ((this.nodes & 31) === 0 && Date.now() > this.deadline) this.timeUp = true;
    const dF = new Int16Array(this.N), dB = new Int16Array(this.N);
    const D = this.D(dF);
    if (D === 0) return BIG;
    if (D >= INF) return -BIG;
    if (depth === 0 || this.timeUp) return this.evalLeaf(D);
    const cand = this.candidates(dF, dB, D, widths[widths.length - depth] || 6);
    const best = player === 2 ? -Infinity : Infinity;
    let v = best;
    for (const i of cand) {
      this.c[i] = player;
      const [np, nrm] = Search.turn(player, rm, this.r);
      const s = this.node(depth - 1, np, nrm, alpha, beta, widths);
      this.c[i] = 0;
      if (player === 2) { if (s > v) v = s; if (v > alpha) alpha = v; }
      else              { if (s < v) v = s; if (v < beta) beta = v; }
      if (beta <= alpha || this.timeUp) break;
    }
    // prefer quicker wins / slower losses
    return v > BIG - 100 ? v - 1 : (v < -BIG + 100 ? v + 1 : v);
  }
  candidates(dF, dB, D, width, slack) {
    dist01(this.c, this.L, false, dB);
    slack = slack === undefined ? 1 : slack;
    const list = [];
    for (let i = 0; i < this.N; ++i) {
      if (this.c[i] !== 0) continue;
      const through = dF[i] + dB[i] - 1;
      if (through <= D + slack) list.push([through, i]);
    }
    if (list.length < 4)                      // be sure to have something to choose from
      for (let i = 0; i < this.N && list.length < 8; ++i) if (this.c[i] === 0 && !list.some(x => x[1] === i)) list.push([99, i]);
    list.sort((a, b) => a[0] - b[0] || Math.random() - 0.5);
    return list.slice(0, width).map(x => x[1]);
  }
}

function chooseMove(state, level, opts) {
  opts = opts || {};
  const L = state.actual_levels, N = 19 * L, me = state.player;
  const cfg = LEVELS[Math.max(1, Math.min(6, level | 0))];
  const colors = Int8Array.from(state.sphere_colors.slice(0, N));
  const empties = []; for (let i = 0; i < N; ++i) if (colors[i] === 0) empties.push(i);
  if (!empties.length) return null;
  const out = i => ({ level: Math.floor(i / 19), k: i % 19 });
  if (cfg.random) return out(empties[Math.floor(Math.random() * empties.length)]);

  const rm = state.red_moves, r = state.redturns;
  const deadline = Date.now() + (opts.ms || cfg.ms || 3000);
  const S = new Search(colors, L, r, deadline);
  let cands;
  const dF = new Int16Array(N), dB = new Int16Array(N), D0 = S.D(dF);
  if (cfg.all) cands = empties;
  else cands = S.candidates(dF, dB, D0, cfg.width[0] + 6, 2);
  if (D0 === 0 || D0 >= INF) cands = cands.length ? cands : empties;

  const maximize = me === 2;
  let bestI = cands[0], bestV = -Infinity;
  const scored = [];
  for (const i of cands) {
    colors[i] = me;
    const [np, nrm] = Search.turn(me, rm, r);
    let s = S.node((cfg.depth || 1) - 1, np, nrm, -Infinity, Infinity, cfg.width || []);
    colors[i] = 0;
    if (cfg.noise) s += (Math.random() - 0.5) * 2 * cfg.noise;
    const v = maximize ? s : -s;
    if (v > bestV) { bestV = v; bestI = i; }
    if (S.timeUp && scored.length) break;
    scored.push(i);
  }
  return out(bestI);
}

module.exports = { chooseMove, LEVELS, minCut, dist01 };

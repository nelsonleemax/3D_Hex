// hexai.cpp -- fast computer player for 3D Hex (same evaluation as hex_ai.js version 3, much faster search).
// Protocol (stdin, one request per line):   L r player rm mode param colors
//   mode "lvl": param = level 1..6 (same fixed-depth configs as hex_ai.js)
//   mode "id" : param = milliseconds, iterative deepening
//   mode "eval": prints leaf score for the position
//   colors = string of N digits 0/1/2.   Reply: "level k" (or "-1 -1").
// Also:  hexai match cfgA cfgB pairs L r [seed]   (cfg = lvlN | idMS) -- self-play with paired openings.
#include <bits/stdc++.h>
using namespace std;
typedef long long ll;
static const int MOVE_[114] = {
   5,  3,  4,  1,  6,  2,    0,  4,  9, 13,  7,  6,   11,  5,  0,  6, 12, 15,
  10, 14,  8,  4,  0,  5,    3,  8, 18,  9,  1,  0,   16, 10,  3,  0,  2, 11,
   2,  0,  1,  7, 17, 12,    6,  1, 13, -1, -1, 17,   14, -1, -1, 18,  4,  3,
   4, 18, -1, -1, 13,  1,   -1, -1, 14,  3,  5, 16,   -1, 16,  5,  2, 15, -1,
  15,  2,  6, 17, -1, -1,    1,  9, -1, -1, -1,  7,   -1, -1, -1,  8,  3, 10,
  -1, 11,  2, 12, -1, -1,   -1, -1, 10,  5, 11, -1,   12,  6,  7, -1, -1, -1,
   8, -1, -1, -1,  9,  4};
static const int MOVE_INDEX[7] = {1, 5, 0, 0, 5, 4, 6};
static bool in(int k, initializer_list<int> a) { for (int x : a) if (x == k) return true; return false; }

static const int INF = 1000000, BIGV = 100000; static int UPB = getenv("UPB") ? atoi(getenv("UPB")) : 3; static int WLB = getenv("WLB") ? atoi(getenv("WLB")) : 2;
static const int MAXN = 380;

struct Board {
  int L = 0, N = 0;
  vector<int16_t> nbr;                 // 14 per cell
  // flow graph
  vector<int> eto, enext, head, cellEdge, capBase;
  vector<int> cap, prevE, qq;
  int S = 0, T = 0;
  void build(int L_) {
    L = L_; N = 19 * L; nbr.assign(14 * N, -1);
    for (int l = 0; l < L; ++l) for (int k = 0; k < 19; ++k) {
      int i = 19 * l + k;
      for (int j = 0; j < 7; ++j) {
        int m = 14 * i + j;
        bool cut =
          ((j == 2 || j == 3) && MOVE_[6*k] < 0) || ((j == 1 || j == 4) && MOVE_[6*k+5] < 0) ||
          (j == 5 && MOVE_[6*k+4] < 0) || (j == 0 && MOVE_[6*k+1] < 0) ||
          (l == 0 && (j == 2 || j == 4) && in(k, {1,2,3,16,17,18})) ||
          (l == 0 && j == 2 && in(k, {0,7,12,9,8})) ||
          (l == L-1 && j == 6) ||
          (l == L-1 && j == 0 && k != 17 && k != 2 && k != 1 && k != 3) ||
          (l == L-1 && j == 1 && k != 18 && k != 2 && k != 1 && k != 3) ||
          (l == L-1 && j == 3 && in(k, {6,5,4,13})) ||
          (l == L-1 && j == 5 && in(k, {14,4,5,6}));
        if (cut) continue;
        if (j == 6) { nbr[m] = 19 * (l + 1) + k; continue; }
        int kk = MOVE_[6*k + MOVE_INDEX[j]], ll = l;
        if ((j == 0 && k != 17 && k != 2 && k != 1 && k != 3) || (j == 1 && k != 18 && k != 2 && k != 1 && k != 3) ||
            (j == 3 && in(k, {6,5,4,13})) || (j == 5 && in(k, {14,4,5,6}))) ++ll;
        else if (((j == 2 || j == 4) && in(k, {1,2,3,16,17,18})) || (j == 2 && in(k, {0,7,12,9,8}))) --ll;
        if (kk >= 0) nbr[m] = 19 * ll + kk;
      }
    }
    for (int i = 0; i < N; ++i) for (int j = 0; j < 7; ++j) { int n = nbr[14*i + j]; if (n >= 0) nbr[14*n + j + 7] = i; }
    // flow graph
    S = 2 * N; T = 2 * N + 1; head.assign(2 * N + 2, -1); eto.clear(); enext.clear(); capBase.clear();
    auto add = [&](int u, int v, int c) { eto.push_back(v); enext.push_back(head[u]); head[u] = eto.size() - 1; capBase.push_back(c);
                                          eto.push_back(u); enext.push_back(head[v]); head[v] = eto.size() - 1; capBase.push_back(0); return (int)eto.size() - 2; };
    cellEdge.assign(N, 0);
    for (int i = 0; i < N; ++i) cellEdge[i] = add(2 * i, 2 * i + 1, 0);
    for (int i = 0; i < N; ++i) for (int j = 0; j < 14; ++j) { int n = nbr[14*i + j]; if (n >= 0) add(2*i + 1, 2*n, 1000); }
    for (int k = 0; k < 19; ++k) add(S, 2 * k, 1000);
    for (int k = 0; k < 19; ++k) add(2 * (19 * (L - 1) + k) + 1, T, 1000);
    cap.assign(eto.size(), 0); prevE.assign(2 * N + 2, -1); qq.assign(2 * N + 2, 0);
  }
};

struct Rng { uint64_t s = 88172645463325252ULL; uint64_t next() { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s; } double u() { return (next() >> 11) * (1.0 / 9007199254740992.0); } int below(int n) { return (int)(next() % (uint64_t)n); } };

struct Cfg { bool random = false; int depth = 1; double noise = 0; bool all = false; vector<int> width; int ms = 3000; };
static Cfg levelCfg(int lv) {
  Cfg c;
  switch (lv) {
    case 1: c.random = true; break;
    case 2: c.depth = 1; c.noise = 1.5; c.all = true; break;
    case 3: c.depth = 1; c.noise = 0.4; c.all = true; break;
    case 4: c.depth = 2; c.width = {12, 12}; c.noise = 0.1; break;
    case 5: c.depth = 3; c.width = {12, 10, 8}; break;
    default: c.depth = 4; c.width = {10, 8, 7, 6}; c.ms = 4000; break;
  }
  return c;
}

static const int NF = 14;
struct Net {   // residual MLP: input = red/green one-hot per cell (2N) + 13 features; relu, relu, linear
  int nin = 0, h1 = 0, h2 = 0, N = 0; vector<float> W1, b1, W2, b2, W3; float b3 = 0; bool ok = false;
  bool load(const char *fn) {
    FILE *f = fopen(fn, "r"); if (!f) return false;
    if (fscanf(f, "%d %d %d %d", &N, &nin, &h1, &h2) != 4) { fclose(f); return false; }
    auto rd = [&](vector<float> &v, size_t n) { v.resize(n); for (size_t i = 0; i < n; ++i) { double x; if (fscanf(f, "%lf", &x) != 1) return false; v[i] = (float)x; } return true; };
    if (nin != 2 * N + 14) { fprintf(stderr, "net file has %d inputs, expected %d (2*cells+14; old 13-feature nets are not usable)\n", nin, 2 * N + 14); fclose(f); return false; }
    double t; bool g = rd(W1, (size_t)nin * h1) && rd(b1, h1) && rd(W2, (size_t)h1 * h2) && rd(b2, h2) && rd(W3, h2) && fscanf(f, "%lf", &t) == 1; b3 = (float)t; fclose(f); return ok = g;
  }
  float eval(const int8_t *col, const double *f, double rate) const {   // f = features f[1..13]; rate = red moves per turn (input 2N+13 is rate-2)
    static thread_local vector<float> a, b; a.assign(b1.begin(), b1.end());
    for (int i = 0; i < N; ++i) if (col[i]) { const float *w = &W1[(size_t)(2 * i + col[i] - 1) * h1]; for (int j = 0; j < h1; ++j) a[j] += w[j]; }
    for (int k = 1; k < NF; ++k) { const float *w = &W1[(size_t)(2 * N + k - 1) * h1]; float x = (float)f[k]; for (int j = 0; j < h1; ++j) a[j] += x * w[j]; }
    { const float *w = &W1[(size_t)(2 * N + NF - 1) * h1]; float x = (float)(rate - 2.0); for (int j = 0; j < h1; ++j) a[j] += x * w[j]; }
    for (int j = 0; j < h1; ++j) if (a[j] < 0) a[j] = 0;
    b.assign(b2.begin(), b2.end());
    for (int j = 0; j < h1; ++j) if (a[j] > 0) { const float *w = &W2[(size_t)j * h2]; for (int k = 0; k < h2; ++k) b[k] += a[j] * w[k]; }
    float o = b3; for (int k = 0; k < h2; ++k) if (b[k] > 0) o += b[k] * W3[k]; return o;
  }
};
struct Search {
  Board &B; vector<double> W = {0, 1, 0.4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}; double lastValue = 0; const Net *net = nullptr; bool wantFeatures = false; double F[NF]; int8_t col[MAXN]; double r; Rng &rng; double widthWeight = 0.4;
  ll nodes = 0; bool timeUp = false; chrono::steady_clock::time_point deadline;
  vector<int> q0, q1;
  Search(Board &b, Rng &rg) : B(b), rng(rg) { q0.reserve(MAXN * 4); q1.reserve(MAXN * 4); }

  void dist01(bool top, int16_t *out) {
    int N = B.N, L = B.L; const int16_t *nb = B.nbr.data();
    for (int i = 0; i < N; ++i) out[i] = INF > 30000 ? 30000 : INF;
    q0.clear(); q1.clear();
    for (int k = 0; k < 19; ++k) {
      int s = top ? k : 19 * (L - 1) + k, c = col[s]; if (c == 1) continue;
      int cost = c == 2 ? 0 : 1; out[s] = cost; (cost == 0 ? q0 : q1).push_back(s);
    }
    int d = 0;
    while (!q0.empty() || !q1.empty()) {
      while (!q0.empty()) {
        int u = q0.back(); q0.pop_back(); if (out[u] != d) continue;
        for (int j = 0; j < 14; ++j) {
          int n = nb[14*u + j]; if (n < 0) continue; int c = col[n]; if (c == 1) continue;
          int nd = d + (c == 2 ? 0 : 1);
          if (nd < out[n]) { out[n] = nd; (nd == d ? q0 : q1).push_back(n); }
        }
      }
      swap(q0, q1); q1.clear(); ++d;
    }
  }
  static constexpr int16_t INF16 = 30000;
  int topDist(const int16_t *dF) {
    int D = INF16; int base = 19 * (B.L - 1);
    for (int k = 0; k < 19; ++k) D = min<int>(D, dF[base + k]);
    return D;
  }
  vector<int> lvl, itE;
  int dfsFlow(int u, int f) {
    if (u == B.T) return f;
    for (int &e = itE[u]; e >= 0; e = B.enext[e]) {
      int v = B.eto[e];
      if (B.cap[e] > 0 && lvl[v] == lvl[u] + 1) {
        int d = dfsFlow(v, min(f, B.cap[e]));
        if (d > 0) { B.cap[e] -= d; B.cap[e ^ 1] += d; return d; }
      }
    }
    return 0;
  }
  // minimum vertex cut = maximum flow (Dinic): green cells are uncuttable, red cells are gone
  int minCut(int limit) {
    int N = B.N, V = 2 * N + 2; auto &cap = B.cap; cap = B.capBase;
    for (int i = 0; i < N; ++i) cap[B.cellEdge[i]] = col[i] == 1 ? 0 : (col[i] == 2 ? 1000 : 1);
    lvl.resize(V); itE.resize(V);
    int flow = 0; const int *to = B.eto.data(), *nxt = B.enext.data(), *head = B.head.data(); int *q = B.qq.data();
    while (flow < limit) {
      fill(lvl.begin(), lvl.end(), -1); int qh = 0, qt = 0; q[qt++] = B.S; lvl[B.S] = 0;
      while (qh < qt) { int u = q[qh++]; for (int e = head[u]; e >= 0; e = nxt[e]) { int v = to[e]; if (cap[e] > 0 && lvl[v] < 0) { lvl[v] = lvl[u] + 1; q[qt++] = v; } } }
      if (lvl[B.T] < 0) break;
      copy(head, head + V, itE.begin());
      int f; while (flow < limit && (f = dfsFlow(B.S, 1000)) > 0) flow += f;
    }
    return flow;
  }
  double fcw = 0;   // experimental weight of the finishing-cell threat term
  // 1 when green has (or can make by one move) more single-stone finishing cells than red can fill in its next turn
  double finishThreat(int D, int player, double rm, int C, const int16_t *dF) {
    int s = (int)ceil(rm - 1e-9); if (s < 1) s = 1;
    int16_t dB[MAXN]; dist01(false, dB);
    if (D == 1) {
      if (player == 2) return 0;   // green simply wins; the race term handles it
      int n = 0; for (int i = 0; i < B.N; ++i) if (col[i] == 0 && dF[i] + dB[i] - 1 == 1) ++n;
      return (n > s && C > s) ? 1.0 : 0.0;
    }
    if (D == 2 && player == 2) {
      vector<int> on; for (int i = 0; i < B.N; ++i) if (col[i] == 0 && dF[i] + dB[i] - 1 == 2) on.push_back(i);
      if (on.size() > 16) on.resize(16);
      int16_t f2[MAXN], b2[MAXN]; int best = 0;
      for (int c : on) {
        col[c] = 2; dist01(true, f2); dist01(false, b2);
        int n = 0; for (int i = 0; i < B.N; ++i) if (col[i] == 0 && f2[i] + b2[i] - 1 == 1) ++n;
        col[c] = 0; if (n > best) best = n;
      }
      return best > s ? 1.0 : 0.0;
    }
    return 0;
  }
  // leaf score from green's point of view (same as hex_ai.js version 3)
  double evalLeaf(int D, int player, double rm, const int16_t *dF) {
    int C = minCut(60);
    int cr = C, cg = D, tR = 0, tG = 0, t = 0, p = player; double m = rm;
    while ((cr > 0 || cg > 0) && t < 600) {
      ++t;
      if (p == 1) { if (cr > 0 && --cr == 0) tR = t; m -= 1; if (m <= 0) { m += r; p = 2; } }
      else { if (cg > 0 && --cg == 0) tG = t; p = 1; }
    }
    if (!tR) tR = t; if (!tG) tG = t;
    double race = (tR - tG) / (1.0 + r);
    int16_t dB[MAXN]; dist01(false, dB); int n = 0, gb = B.L, gt = B.L;
    for (int i = 0; i < B.N; ++i) {
      if (col[i] == 0) { if (dF[i] + dB[i] - 1 == D) ++n; }
      else if (col[i] == 2) { if (dF[i] < gb) gb = dF[i]; if (dB[i] < gt) gt = dB[i]; }
    }
    double width = min(n / (double)max(1, D), 6.0), Lf = B.L;
    double f[NF] = {1, race, width, D / Lf, C / 19.0, player == 2 ? 1.0 : 0.0, (player == 1 ? ceil(rm) : 0) / 3.0,
                    min(gb, B.L) / Lf, min(gt, B.L) / Lf, race * width / 6.0, race * race / 20.0, (player == 2 ? 1.0 : 0.0) * D / Lf,
                    (C / 19.0) * (D / Lf), width * width / 6.0};
    double score = 0; for (int i = 1; i < NF; ++i) score += W[i] * f[i];
    if (fcw != 0) score += fcw * finishThreat(D, player, rm, C, dF);
    if (net && net->ok) score += net->eval(col, f, r);
    if (wantFeatures) for (int i = 0; i < NF; ++i) F[i] = f[i];
    return score;
  }
  bool book = false;   // opening rule: green's first stone goes on the central axis near the middle level
  double widMul = 1.0;   // experimental: multiplies the timed search's list widths
  bool upRep = false;   // experimental: red also considers the cell straight ahead (next level, same k) of green's last stone
  bool wall = false; vector<char> inWall;   // experimental: red also considers the cells of the level (and its better neighbour) that is cheapest to wall completely
  bool nearOpp = false; vector<int> oppLast; vector<int> nearD;   // experimental: also consider empty cells within two bonds of the opponent's latest stones
  bool redCut = false;   // experimental: red also considers cells of a minimum blocking set (cheapest ways to cut green off)
  vector<char> inCut, seen2;
  void cutCells() {   // after minCut(): cells in the cut nearest the start and in the cut nearest the end
    int N = B.N, V = 2 * N + 2; const int *to = B.eto.data(), *nxt = B.enext.data(), *head = B.head.data(); int *q = B.qq.data(); auto &cap = B.cap;
    inCut.assign(N, 0); seen2.assign(V, 0); int qh = 0, qt = 0; q[qt++] = B.S; seen2[B.S] = 1;
    while (qh < qt) { int u = q[qh++]; for (int e = head[u]; e >= 0; e = nxt[e]) { int v = to[e]; if (cap[e] > 0 && !seen2[v]) { seen2[v] = 1; q[qt++] = v; } } }
    for (int i = 0; i < N; ++i) if (col[i] == 0 && seen2[2 * i] && !seen2[2 * i + 1]) inCut[i] = 1;
    fill(seen2.begin(), seen2.end(), 0); qh = qt = 0; q[qt++] = B.T; seen2[B.T] = 1;
    while (qh < qt) { int v = q[qh++]; for (int e = head[v]; e >= 0; e = nxt[e]) { int u = to[e]; if (cap[e ^ 1] > 0 && !seen2[u]) { seen2[u] = 1; q[qt++] = u; } } }
    for (int i = 0; i < N; ++i) if (col[i] == 0 && seen2[2 * i + 1] && !seen2[2 * i]) inCut[i] = 1;
  }
  bool upCell(int i) { for (int s : oppLast) if (s + 19 == i) return true; return false; }
  void candidates(const int16_t *dF, int D, int width, int slack, vector<int> &out, int pl = 2) {
    int16_t dB[MAXN]; dist01(false, dB);
    vector<pair<int,int>> list;
    bool rc = redCut && pl == 1; if (rc) { minCut(60); cutCells(); }
    bool wl = wall && pl == 1;
    if (wl) { inWall.assign(B.N, 0); int Lv = B.L, bestL = -1, bc = 1000; vector<int> cost(Lv, 1000);
      for (int l = 0; l < Lv; ++l) { int e = 0, g = 0; for (int k = 0; k < 19; ++k) { int c = col[19 * l + k]; if (c == 0) ++e; else if (c == 2) ++g; } if (g == 0 && e > 0) { cost[l] = e; if (e < bc) { bc = e; bestL = l; } } }
      if (bestL >= 0) { int nl = -1; for (int d = -1; d <= 1; d += 2) { int l = bestL + d; if (l >= 0 && l < Lv && cost[l] < 1000 && (nl < 0 || cost[l] < cost[nl])) nl = l; }
        for (int k = 0; k < 19; ++k) { inWall[19 * bestL + k] = 1; if (nl >= 0) inWall[19 * nl + k] = 1; } } }
    bool nb = nearOpp && !oppLast.empty();
    if (nb) { nearD.assign(B.N, 9); vector<int> fr = oppLast; for (int i : fr) nearD[i] = 0;
      for (int dd = 1; dd <= 2; ++dd) { vector<int> nx; for (int u : fr) for (int j = 0; j < 14; ++j) { int v = B.nbr[14 * u + j]; if (v >= 0 && nearD[v] > dd) { nearD[v] = dd; nx.push_back(v); } } fr = nx; } }
    for (int i = 0; i < B.N; ++i) { if (col[i] != 0) continue; int th = dF[i] + dB[i] - 1; int bonus = nb && nearD[i] <= 2 ? (nearD[i] == 1 ? 2 : 1) : 0; if (wl && inWall[i] && bonus < WLB) bonus = WLB; if (upRep && pl == 1 && upCell(i) && bonus < UPB) bonus = UPB; if (rc && inCut[i]) list.push_back({th - 3 - bonus, i}); else if (th <= D + slack || bonus) list.push_back({th - bonus, i}); }
    if (list.size() < 4) for (int i = 0; i < B.N && list.size() < 8; ++i) if (col[i] == 0) { bool has = false; for (auto &x : list) if (x.second == i) { has = true; break; } if (!has) list.push_back({99, i}); }
    for (int i = (int)list.size() - 1; i > 0; --i) swap(list[i], list[rng.below(i + 1)]);
    stable_sort(list.begin(), list.end(), [](const pair<int,int> &a, const pair<int,int> &b) { return a.first < b.first; });
    out.clear(); for (int i = 0; i < (int)list.size() && i < width; ++i) out.push_back(list[i].second);
  }
  static void nextTurn(int player, double rm, double r, int &np, double &nrm) {
    if (player == 1) { rm -= 1; if (rm <= 0) { np = 2; nrm = rm + r; } else { np = 1; nrm = rm; } } else { np = 1; nrm = rm; }
  }
  const vector<int> *widths = nullptr;
  int widthAt(int depth) const { int idx = (int)widths->size() - depth; return (idx >= 0 && idx < (int)widths->size()) ? (*widths)[idx] : 6; }
  double node(int depth, int player, double rm, double alpha, double beta) {
    ++nodes;
    if ((nodes & 31) == 0 && chrono::steady_clock::now() > deadline) timeUp = true;
    int16_t dF[MAXN]; dist01(true, dF); int D = topDist(dF);
    if (D == 0) return BIGV; if (D >= INF16) return -BIGV;
    if (depth == 0 || timeUp) return evalLeaf(D, player, rm, dF);
    vector<int> cand; candidates(dF, D, widthAt(depth), 1, cand, player);
    bool maxi = player == 2; double v = maxi ? -1e18 : 1e18;
    for (int i : cand) {
      col[i] = player; int np; double nrm; nextTurn(player, rm, r, np, nrm);
      double s = node(depth - 1, np, nrm, alpha, beta); col[i] = 0;
      if (maxi) { if (s > v) v = s; if (v > alpha) alpha = v; } else { if (s < v) v = s; if (v < beta) beta = v; }
      if (beta <= alpha || timeUp) break;
    }
    return v > BIGV - 100 ? v - 1 : (v < -BIGV + 100 ? v + 1 : v);
  }
  // choose a move.  cfg for fixed-depth levels; if idMs > 0 uses iterative deepening instead.
  int choose(int player, double rm, const Cfg &cfg, int idMs, int maxDepth = 12) {
    vector<int> empt; for (int i = 0; i < B.N; ++i) if (col[i] == 0) empt.push_back(i);
    if (empt.empty()) return -1;
    if (cfg.random && idMs == 0) return empt[rng.below(empt.size())];
    if (book && player == 2) { bool anyG = false; for (int i = 0; i < B.N; ++i) if (col[i] != 0) { anyG = true; break; }   // only on a completely empty board (green moving first)
      if (!anyG) { vector<int> ax; int mid = B.L / 2; for (int lv = max(0, mid - 1); lv <= min(B.L - 1, mid + 1); ++lv) if (col[19 * lv] == 0) ax.push_back(19 * lv); if (!ax.empty()) return ax[rng.below(ax.size())]; } }
    int16_t dF[MAXN]; dist01(true, dF); int D0 = topDist(dF);
    vector<int> wid = cfg.width; if (widMul != 1.0 && idMs == 0) for (int &w : wid) w = max(2, (int)lround(w * widMul)); widths = &wid; vector<int> cands;
    bool maxi = player == 2;
    if (idMs > 0) {
      wid = {14, 12, 10, 8, 8, 6, 6, 6, 6, 6, 6, 6, 6}; if (widMul != 1.0) for (int &w : wid) w = max(2, (int)lround(w * widMul));
      deadline = chrono::steady_clock::now() + chrono::milliseconds(idMs); timeUp = false;
      candidates(dF, D0, wid[0] + 6, 2, cands, player); if (cands.empty()) cands = empt;
      int best = cands[0];
      vector<double> sc(cands.size(), 0);
      for (int d = 1; d <= maxDepth; ++d) {
        widths = &wid;
        vector<int> order(cands.size()); iota(order.begin(), order.end(), 0);
        if (d > 1) stable_sort(order.begin(), order.end(), [&](int a, int b) { return maxi ? sc[a] > sc[b] : sc[a] < sc[b]; });
        double bestV = maxi ? -1e18 : 1e18; int bestI = -1; vector<double> nsc(cands.size(), maxi ? -1e18 : 1e18);
        double alpha = -1e18, beta = 1e18; bool complete = true;
        for (int oi : order) {
          int i = cands[oi]; col[i] = player; int np; double nrm; nextTurn(player, rm, r, np, nrm);
          // widths indexed by remaining depth: shift so that deeper plies use the front of the list
          vector<int> w2(d); for (int q = 0; q < d; ++q) w2[q] = wid[min<int>(q + 1, wid.size() - 1)];
          vector<int> *save = nullptr; (void)save; widths = &w2;
          double s = node(d - 1, np, nrm, alpha, beta); col[i] = 0;
          if (timeUp) { complete = false; break; }
          nsc[oi] = s;
          if (maxi ? s > bestV : s < bestV) { bestV = s; bestI = i; if (maxi) alpha = max(alpha, s); else beta = min(beta, s); }
        }
        if (!complete) break;
        if (bestI >= 0) best = bestI;
        lastValue = bestV; sc = nsc; if (fabs(bestV) > BIGV - 100) break;
      }
      return best;
    }
    if (cfg.all) cands = empt; else candidates(dF, D0, wid[0] + 6, 2, cands, player);
    if (cands.empty()) cands = empt;
    deadline = chrono::steady_clock::now() + chrono::milliseconds(cfg.ms); timeUp = false;
    int bestI = cands[0]; double bestV = -1e18; int done = 0;
    for (int i : cands) {
      col[i] = player; int np; double nrm; nextTurn(player, rm, r, np, nrm);
      double s = node(cfg.depth - 1, np, nrm, -1e18, 1e18); col[i] = 0;
      if (cfg.noise) s += (rng.u() - 0.5) * 2 * cfg.noise;
      double v = maxi ? s : -s;
      if (v > bestV) { bestV = v; bestI = i; }
      if (timeUp && done) break; ++done;
    }
    return bestI;
  }
};

static bool connectedWin(Board &B, const int8_t *col, bool passEmpty) {
  int N = B.N, L = B.L; vector<char> seen(N, 0); vector<int> st;
  auto ok = [&](int c) { return c == 2 || (passEmpty && c == 0); };
  for (int k = 0; k < 19; ++k) if (ok(col[k])) st.push_back(k);
  while (!st.empty()) { int i = st.back(); st.pop_back(); if (seen[i]) continue; seen[i] = 1; if (i >= 19 * (L - 1)) return true;
    for (int j = 0; j < 14; ++j) { int n = B.nbr[14*i + j]; if (n >= 0 && !seen[n] && ok(col[n])) st.push_back(n); } }
  return false;
}

struct Player { string name; Cfg cfg; int idMs = 0; vector<double> w = {0, 1, 0.4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}; shared_ptr<Net> net; bool rc = false, nb = false, fc = false, wl = false, up = false, wx = false, bk = false; };
static Player parseCfg(const string &s) {   // lvlN | idMS, then optional "rc" (red also tries minimum-cut cells), then optional ":file.net" or ":weights.txt"
  Player p; p.name = s; size_t c = s.find(':'); string head = c == string::npos ? s : s.substr(0, c), tail = c == string::npos ? string() : s.substr(c + 1);
  if (head.size() > 2 && head.substr(head.size() - 2) == "bk") { p.bk = true; head = head.substr(0, head.size() - 2); }
  if (head.size() > 2 && head.substr(head.size() - 2) == "rc") { p.rc = true; head = head.substr(0, head.size() - 2); }
  if (head.size() > 2 && head.substr(head.size() - 2) == "nb") { p.nb = true; head = head.substr(0, head.size() - 2); }
  if (head.size() > 2 && head.substr(head.size() - 2) == "wx") { p.wx = true; head = head.substr(0, head.size() - 2); }
  if (head.size() > 2 && head.substr(head.size() - 2) == "up") { p.up = true; head = head.substr(0, head.size() - 2); }
  if (head.size() > 2 && head.substr(head.size() - 2) == "wl") { p.wl = true; head = head.substr(0, head.size() - 2); }
  if (head.size() > 2 && head.substr(head.size() - 2) == "fc") { p.fc = true; head = head.substr(0, head.size() - 2); }
  if (tail.size() > 4 && tail.substr(tail.size() - 4) == ".net") { p.net = make_shared<Net>(); if (!p.net->load(tail.c_str())) fprintf(stderr, "bad net file\n"); }
  else if (!tail.empty()) { ifstream f(tail); double x; vector<double> w; while (f >> x) w.push_back(x); if (w.size() == NF) p.w = w; else fprintf(stderr, "bad weight file %s (%zu numbers)\n", tail.c_str(), w.size()); }
  if (head.rfind("lvl", 0) == 0) p.cfg = levelCfg(atoi(head.c_str() + 3)); else if (head.rfind("id", 0) == 0) p.idMs = atoi(head.c_str() + 2);
  return p;
}

int main(int argc, char **argv) {
  Rng rng; rng.s ^= (uint64_t)chrono::steady_clock::now().time_since_epoch().count() * 2654435761ULL; for (int i = 0; i < 10; ++i) rng.next();
  Board B; Search S(B, rng);
  if (argc >= 2 && string(argv[1]) == "match") {
    Player A = parseCfg(argv[2]), Bp = parseCfg(argv[3]); int pairs = atoi(argv[4]), L = atoi(argv[5]); double rt = atof(argv[6]);
    if (argc > 7) { rng.s = atoll(argv[7]) * 7919 + 12345; for (int i = 0; i < 10; ++i) rng.next(); }
    B.build(L); int N = B.N; int mid = L / 2; int nOpen = getenv("OPEN") ? atoi(getenv("OPEN")) : 5; int firstPl = argc > 8 ? atoi(argv[8]) : 1; if (firstPl != 1 && firstPl != 2) firstPl = 1;
    for (Player *pp : {&A, &Bp}) if (pp->net && pp->net->ok && pp->net->N != N) { fprintf(stderr, "network %s is for %d cells but L=%d has %d\n", pp->name.c_str(), pp->net->N, L, N); return 1; }
    int pairsC[3] = {0, 0, 0}; double ms[2] = {0, 0}; ll cnt[2] = {0, 0}; double mx[2] = {0, 0}; int wins[2] = {0, 0};
    for (int g = 0; g < pairs; ++g) {
      vector<int> open; { int8_t sc[MAXN] = {0}; int pl = firstPl; double rm = floor(rt);
        while ((int)open.size() < nOpen) { int lv = max(0, min(L - 1, mid + rng.below(5) - 2)), k = rng.below(19), i = 19 * lv + k; if (sc[i]) continue; sc[i] = pl; open.push_back(i);
          if (pl == 1) { rm -= 1; if (rm <= 0) { rm += rt; pl = 2; } } else pl = 1; } }
      int w = 0;
      for (int side = 0; side < 2; ++side) {      // side 0: B is red, side 1: B is green
        Player &red = side == 0 ? Bp : A, &green = side == 0 ? A : Bp; int redIdx = side == 0 ? 1 : 0, grIdx = side == 0 ? 0 : 1;
        for (int i = 0; i < N; ++i) S.col[i] = 0; S.r = rt; int pl = firstPl; double rm = floor(rt); int winner = 0;
        vector<int> turnSt, lastBy[3];
        auto step = [&](int i) { S.col[i] = pl; int was = pl; turnSt.push_back(i); if (pl == 1) { rm -= 1; if (rm <= 0) { rm += rt; pl = 2; } } else pl = 1; if (pl != was) { lastBy[was] = turnSt; turnSt.clear(); } };
        for (int i : open) step(i);
        while (!winner) {
          Player &cur = pl == 1 ? red : green; int idx = pl == 1 ? redIdx : grIdx;
          auto t0 = chrono::steady_clock::now();
          S.W = cur.w; S.net = cur.net.get(); S.book = cur.bk; S.widMul = cur.wx ? (getenv("WXM") ? atof(getenv("WXM")) : 1.5) : 1.0; S.wall = cur.wl; S.upRep = cur.up; S.redCut = cur.rc; S.fcw = cur.fc ? (getenv("FCW") ? atof(getenv("FCW")) : 6.0) : 0; S.nearOpp = cur.nb; S.oppLast = lastBy[3 - pl]; int m = S.choose(pl, rm, cur.cfg, cur.idMs);
          double dt = chrono::duration<double, milli>(chrono::steady_clock::now() - t0).count(); ms[idx] += dt; cnt[idx]++; mx[idx] = max(mx[idx], dt);
          step(m);
          if (connectedWin(B, S.col, false)) winner = 2; else if (!connectedWin(B, S.col, true)) winner = 1;
        }
        bool bWon = (side == 0 && winner == 1) || (side == 1 && winner == 2);
        if (bWon) { ++w; wins[1]++; } else wins[0]++;
      }
      pairsC[w]++;
    }
    printf("L=%d r=%.4f A=%s vs B=%s: B won %d/%d games; pairs both-B %d, split %d, both-A %d; ms/move A %.1f (max %.0f), B %.1f (max %.0f)\n",
           L, rt, A.name.c_str(), Bp.name.c_str(), wins[1], 2 * pairs, pairsC[2], pairsC[1], pairsC[0], ms[0] / max(1LL, cnt[0]), mx[0], ms[1] / max(1LL, cnt[1]), mx[1]);
    return 0;
  }
  if (argc >= 8 && string(argv[1]) == "balance") {   // balance engine games L r firstPlayer seed [randomStones]: same engine on both sides; prints how often red wins
    Player P = parseCfg(argv[2]); int games = atoi(argv[3]), L = atoi(argv[4]); double rt = atof(argv[5]); int firstPl = atoi(argv[6]);
    rng.s = atoll(argv[7]) * 7919 + 12345; for (int i = 0; i < 10; ++i) rng.next(); int nrand = argc > 8 ? atoi(argv[8]) : 4;
    B.build(L); int N = B.N, mid = L / 2; if (P.net && P.net->ok && P.net->N != N) { fprintf(stderr, "network is for %d cells, board has %d\n", P.net->N, N); return 1; }
    S.W = P.w; S.net = P.net.get(); S.book = P.bk; S.widMul = P.wx ? (getenv("WXM") ? atof(getenv("WXM")) : 1.5) : 1.0; S.wall = P.wl; S.upRep = P.up; S.redCut = P.rc; S.fcw = P.fc ? (getenv("FCW") ? atof(getenv("FCW")) : 6.0) : 0; S.nearOpp = P.nb; S.r = rt; int redWins = 0; double plies = 0;
    for (int g = 0; g < games; ++g) {
      for (int i = 0; i < N; ++i) S.col[i] = 0; int pl = firstPl; double rm = floor(rt); int winner = 0, placed = 0; vector<int> turnSt, lastBy[3];
      while (!winner) {
        int m; S.oppLast = lastBy[3 - pl];
        if (placed < nrand) { do { int lv = max(0, min(L - 1, mid + rng.below(5) - 2)); m = 19 * lv + rng.below(19); } while (S.col[m]); }
        else m = S.choose(pl, rm, P.cfg, P.idMs);
        { int was = pl; S.col[m] = pl; ++placed; turnSt.push_back(m); if (pl == 1) { rm -= 1; if (rm <= 0) { rm += rt; pl = 2; } } else pl = 1; if (pl != was) { lastBy[was] = turnSt; turnSt.clear(); } }
        if (connectedWin(B, S.col, false)) winner = 2; else if (!connectedWin(B, S.col, true)) winner = 1;
      }
      if (winner == 1) ++redWins; plies += placed;
    }
    printf("L=%d first=%d r=%.5f engine=%s games=%d red_wins=%d red_fraction=%.4f avg_stones=%.1f\n", L, firstPl, rt, P.name.c_str(), games, redWins, redWins / (double)games, plies / games);
    return 0;
  }
  if (argc >= 3 && string(argv[1]) == "nbr") { B.build(atoi(argv[2])); for (int v : B.nbr) printf("%d ", (int)v); puts(""); return 0; }   // neighbour table (used by nn/symmetry.py)
  if (argc >= 3 && string(argv[1]) == "feat") {   // feat L r < lines "player rm cells" : print the 13 features of each position (used to test symmetry)
    int L = atoi(argv[2]); S.r = atof(argv[3]); B.build(L); int N = B.N; int pl; double rm; string cells;
    while (cin >> pl >> rm >> cells) {
      for (int i = 0; i < N; ++i) S.col[i] = cells[i] - '0';
      int16_t dF[MAXN]; S.dist01(true, dF); int D = S.topDist(dF); if (D == 0 || D >= 30000) { puts("terminal"); continue; }
      S.wantFeatures = true; S.evalLeaf(D, pl, rm, dF); S.wantFeatures = false;
      for (int i = 1; i < NF; ++i) printf("%.5f ", S.F[i]); puts("");
    }
    return 0;
  }
  if (argc >= 2 && string(argv[1]) == "gen") {   // gen games seed idMs L r out : positions with features and the deep-search value
    int games = atoi(argv[2]); rng.s = atoll(argv[3]) * 104729 + 99991; for (int i = 0; i < 10; ++i) rng.next();
    int idms = atoi(argv[4]), L = atoi(argv[5]); double rt0 = atof(argv[6]), rlo = 0, rhi = 0; if (strchr(argv[6], ':')) { sscanf(argv[6], "%lf:%lf", &rlo, &rhi); rt0 = -1; }
    int firstPl = argc > 8 ? atoi(argv[8]) : 1; if (firstPl != 1 && firstPl != 2) firstPl = 1; FILE *out = fopen(argv[7], "w"); string bn = string(argv[7]) + ".brd"; FILE *ob = fopen(bn.c_str(), "w"); B.build(L); int N = B.N;
    Cfg c4 = levelCfg(4); long rows = 0; bool genNb = !(getenv("GEN_NB") && string(getenv("GEN_NB")) == "0"); Net chk; if (getenv("HEXAI_CHECK")) chk.load(getenv("HEXAI_CHECK"));
    for (int g = 0; g < games; ++g) {
      double rt = rt0 > 0 ? rt0 : (rt0 < 0 ? rlo + (rhi - rlo) * (rng.below(33) / 32.0) : (2.0 + 0.0625 * rng.below(9))); S.r = rt;      // r = 0 means: a random rate from 2.0 to 2.5
      for (int i = 0; i < N; ++i) S.col[i] = 0; int pl = firstPl; double rm = floor(rt); double eps = 0.04 + 0.1 * rng.u(); int ply = 0, winner = 0; vector<int> turnSt, lastBy[3];
      while (!winner) {
        int m; S.nearOpp = genNb; S.oppLast = lastBy[3 - pl];   // the search also looks near the opponent's latest turn
        if (ply < 4 || rng.u() < eps) { do { m = rng.below(N); } while (S.col[m]); }
        else { S.W = {0, 1, 0.4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}; S.wantFeatures = false; m = S.choose(pl, rm, c4, 0); }
        { int was = pl; S.col[m] = pl; turnSt.push_back(m); if (pl == 1) { rm -= 1; if (rm <= 0) { rm += rt; pl = 2; } } else pl = 1; ++ply; if (pl != was) { lastBy[was] = turnSt; turnSt.clear(); } }
        if (connectedWin(B, S.col, false)) winner = 2; else if (!connectedWin(B, S.col, true)) winner = 1;
        if (!winner && ply >= 4 && ply % 2 == 0) {
          // value of this position = what a deep search (idms) says, from green's point of view
          S.W = {0, 1, 0.4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}; S.lastValue = 0; S.choose(pl, rm, Cfg(), idms);
          double v = S.lastValue; if (fabs(v) > 60) continue;
          int16_t dF[MAXN]; S.dist01(true, dF); int D = S.topDist(dF); if (D == 0 || D >= 30000) continue;
          S.wantFeatures = true; S.evalLeaf(D, pl, rm, dF); S.wantFeatures = false;
          fprintf(out, "%.4f", v); for (int i = 1; i < NF; ++i) fprintf(out, " %.5f", S.F[i]); fprintf(out, " %.5f\n", rt); ++rows;
          if (chk.ok) fprintf(stderr, "NETCHK %.5f\n", chk.eval(S.col, S.F, rt));
          fprintf(ob, "%d %.0f ", pl, ceil(rm)); for (int i = 0; i < N; ++i) fputc('0' + S.col[i], ob); fputc('\n', ob);
        }
      }
    }
    fclose(out); fclose(ob); fprintf(stderr, "wrote %ld rows\n", rows); return 0;
  }
  // request/reply mode (used by the server).  Optional argv[1] = network file.  Modes: lvl, id (plain score), lvln, idn (with the network), eval
  Net serverNet; bool haveNet = false; bool bookEnv = getenv("HEXAI_BOOK") && atoi(getenv("HEXAI_BOOK")) != 0;
  if (argc >= 2) { haveNet = serverNet.load(argv[1]); fprintf(stderr, haveNet ? "hexai: network %s loaded (%d cells)\n" : "hexai: network %s NOT loaded\n", argv[1], serverNet.N); }
  string line; int curL = 0;
  while (getline(cin, line)) {
    istringstream is(line); int L, player; double r, rm; string mode, colors; double param;
    if (!(is >> L >> r >> player >> rm >> mode >> param >> colors)) continue;
    string extra; is >> extra;   // optional "nb:c1,c2,..." = cells (19*level+k) of the opponent's latest turn; turns on the near-opponent candidates
    if (L != curL) { B.build(L); curL = L; }
    S.r = r; for (int i = 0; i < B.N; ++i) S.col[i] = colors[i] - '0';
    if (mode == "eval") {
      int16_t dF[MAXN]; S.dist01(true, dF); int D = S.topDist(dF);
      if (D == 0 || D >= 30000) { printf("terminal\n"); fflush(stdout); continue; }
      printf("%.6f\n", S.evalLeaf(D, player, rm, dF)); fflush(stdout); continue;
    }
    S.book = bookEnv && (mode == "id" || mode == "idn" || param >= 4); S.nearOpp = false; S.oppLast.clear();
    if (extra.rfind("nb:", 0) == 0) { S.nearOpp = true; stringstream ss(extra.substr(3)); string tok; while (getline(ss, tok, ',')) { int c = atoi(tok.c_str()); if (c >= 0 && c < B.N) S.oppLast.push_back(c); } }
    int m; bool useNet = (mode == "idn" || mode == "lvln") && haveNet && serverNet.N == B.N;
    S.net = useNet ? &serverNet : nullptr;
    if (mode == "id" || mode == "idn") m = S.choose(player, rm, Cfg(), (int)param); else m = S.choose(player, rm, levelCfg((int)param), 0);
    if (m < 0) printf("-1 -1\n"); else printf("%d %d\n", m / 19, m % 19);
    fflush(stdout);
  }
  return 0;
}

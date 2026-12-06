// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// A two-phase (Kociemba) solver written from scratch: the cube model is derived
// from 3D geometry, the coordinates, move tables and pruning tables are built
// at run time, and the search is a node-budgeted iterative deepening that keeps
// improving each solution. Every cube is solved on three phase axes (U/D, F/B,
// R/L) by relabelling, and the shortest of the three solutions wins.
//
// Deterministic: every budget is counted in search nodes, never in wall time;
// no clock, no randomness, no I/O outside /input and /output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ===========================================================================
// 1. The cube, from 3D geometry
// ===========================================================================
// Faces in Kociemba order U R F D L B. Axes: x = R(+)/L(-), y = U(+)/D(-),
// z = F(+)/B(-). A facelet (face, row, col) sits at a 3D point on the cube's
// surface; the net is read row by row as seen from outside, U up for the side
// faces, F at the bottom of U's picture and at the top of D's.
const FACES = 'URFDLB';
const FACE_POS = [
  (r, c) => [c - 1, 1, r - 1], // U
  (r, c) => [1, 1 - r, 1 - c], // R
  (r, c) => [c - 1, 1 - r, 1], // F
  (r, c) => [c - 1, -1, 1 - r], // D
  (r, c) => [-1, 1 - r, c - 1], // L
  (r, c) => [1 - c, 1 - r, -1], // B
];
const FACE_NORM = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACE_AXIS = [1, 0, 2, 1, 0, 2];
const FACE_SIGN = [1, 1, 1, -1, -1, -1];
const FL_POS = new Array(54);
const FL_NORM = new Array(54);
const FL_MAP = new Map();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const id = f * 9 + r * 3 + c;
      FL_POS[id] = FACE_POS[f](r, c);
      FL_NORM[id] = FACE_NORM[f];
      FL_MAP.set(FL_POS[id].join(',') + '|' + FL_NORM[id].join(','), id);
    }
  }
}
// Rotate a 3D point by -90deg about +axis (neg) or +90deg about +axis.
function rot3(p, axis, neg) {
  const [x, y, z] = p;
  if (axis === 0) return neg ? [x, z, -y] : [x, -z, y];
  if (axis === 1) return neg ? [-z, y, x] : [z, y, -x];
  return neg ? [y, -x, z] : [-y, x, z];
}
// A clockwise quarter turn of face f, seen from outside, is -90deg about its
// outward normal. Returns perm with newFacelets[newId] = oldFacelets[oldId].
function faceTurnPerm(f) {
  const axis = FACE_AXIS[f];
  const s = FACE_SIGN[f];
  const perm = new Array(54);
  for (let id = 0; id < 54; id++) {
    const p = FL_POS[id];
    const n = FL_NORM[id];
    let np = p;
    let nn = n;
    if (p[axis] === s) {
      np = rot3(p, axis, s === 1);
      nn = rot3(n, axis, s === 1);
    }
    perm[FL_MAP.get(np.join(',') + '|' + nn.join(','))] = id;
  }
  return perm;
}
// Facelet id of a face at a 3D point (the inverse of FACE_POS).
function faceletAt(face, x, y, z) {
  let r;
  let c;
  if (face === 0) { r = z + 1; c = x + 1; }
  else if (face === 1) { r = 1 - y; c = 1 - z; }
  else if (face === 2) { r = 1 - y; c = x + 1; }
  else if (face === 3) { r = 1 - z; c = x + 1; }
  else if (face === 4) { r = 1 - y; c = z + 1; }
  else { r = 1 - y; c = 1 - x; }
  return face * 9 + r * 3 + c;
}
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_POS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const EDGE_POS = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const EDGE_FACES = [[0, 1], [0, 2], [0, 4], [0, 5], [3, 1], [3, 2], [3, 4], [3, 5], [2, 1], [2, 4], [5, 4], [5, 1]];
// A corner's three facelets in cyclic order around the vertex: [Y, X, Z] when
// x*y*z = 1, else [Y, Z, X]; the cubie's colours at the solved state, same order.
const CORNER_SLOTS = CORNER_POS.map(([x, y, z]) => {
  const fy = y === 1 ? 0 : 3;
  const fx = x === 1 ? 1 : 4;
  const fz = z === 1 ? 2 : 5;
  const slots = [faceletAt(fy, x, y, z), faceletAt(fx, x, y, z), faceletAt(fz, x, y, z)];
  return x * y * z === 1 ? slots : [slots[0], slots[2], slots[1]];
});
const CORNER_COLORS = CORNER_POS.map(([x, y, z]) => {
  const cols = [y === 1 ? 'U' : 'D', x === 1 ? 'R' : 'L', z === 1 ? 'F' : 'B'];
  return x * y * z === 1 ? cols.join('') : [cols[0], cols[2], cols[1]].join('');
});
const EDGE_SLOTS = EDGE_POS.map(([x, y, z], i) => EDGE_FACES[i].map((f) => faceletAt(f, x, y, z)));
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cubie state of a 54-letter facelet string, or null when it names no cube.
function faceletsToCubies(fl) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const s = CORNER_SLOTS[i];
    const obs = [fl[s[0]], fl[s[1]], fl[s[2]]];
    const ori = obs.findIndex((ch) => ch === 'U' || ch === 'D');
    if (ori < 0) return null;
    const canon = [obs[ori], obs[(ori + 1) % 3], obs[(ori + 2) % 3]].join('');
    const j = CORNER_COLORS.indexOf(canon);
    if (j < 0) return null;
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const s = EDGE_SLOTS[i];
    const a = fl[s[0]];
    const b = fl[s[1]];
    let j = EDGE_COLORS.indexOf(a + b);
    if (j >= 0) { ep[i] = j; eo[i] = 0; }
    else {
      j = EDGE_COLORS.indexOf(b + a);
      if (j < 0) return null;
      ep[i] = j;
      eo[i] = 1;
    }
  }
  return { cp, co, ep, eo };
}

// The six basic quarter turns as cubie transforms, read off the geometry.
const BASIC = (() => {
  const solved = new Array(54);
  for (let f = 0; f < 6; f++) for (let i = 0; i < 9; i++) solved[f * 9 + i] = FACES[f];
  const out = [];
  for (let f = 0; f < 6; f++) {
    const perm = faceTurnPerm(f);
    const moved = new Array(54);
    for (let n = 0; n < 54; n++) moved[n] = solved[perm[n]];
    out.push(faceletsToCubies(moved));
  }
  return out;
})();

// Compose two cubie transforms: apply a first, then b.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let t = 0; t < 8; t++) { cp[t] = a.cp[b.cp[t]]; co[t] = (a.co[b.cp[t]] + b.co[t]) % 3; }
  for (let t = 0; t < 12; t++) { ep[t] = a.ep[b.ep[t]]; eo[t] = (a.eo[b.ep[t]] + b.eo[t]) % 2; }
  return { cp, co, ep, eo };
}
// The 18 moves: move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES18 = (() => {
  const id = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
  const out = [];
  for (let f = 0; f < 6; f++) {
    let m = id;
    for (let p = 0; p < 3; p++) { m = composeMove(m, BASIC[f]); out.push(m); }
  }
  return out;
})();
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function applyMove(c, m) {
  const mv = MOVES18[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let t = 0; t < 8; t++) { cp[t] = c.cp[mv.cp[t]]; co[t] = (c.co[mv.cp[t]] + mv.co[t]) % 3; }
  for (let t = 0; t < 12; t++) { ep[t] = c.ep[mv.ep[t]]; eo[t] = (c.eo[mv.ep[t]] + mv.eo[t]) % 2; }
  return { cp, co, ep, eo };
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ===========================================================================
// 2. Coordinates
// ===========================================================================
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s *= n - i; s /= i + 1; }
  return s;
};
const twistOf = (co) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; };
const flipOf = (eo) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; };
function lehmerOf(a) {
  let v = 0;
  for (let i = 0; i < a.length; i++) {
    let c = 0;
    for (let j = i + 1; j < a.length; j++) if (a[j] < a[i]) c++;
    v += c * FACT[a.length - 1 - i];
  }
  return v;
}
function lehmerSet(idx, n) {
  const rem = Array.from({ length: n }, (_, i) => i);
  const a = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    a[i] = rem.splice(d, 1)[0];
  }
  return a;
}
const cornerPermOf = (cp) => lehmerOf(cp);
function edgePerm8Of(ep) {
  const a = new Array(8);
  for (let p = 0; p < 8; p++) a[p] = ep[p];
  return lehmerOf(a);
}
// Which 4 of the 12 edge positions hold the middle-slice edges (ep >= 8),
// ranked so the solved state is 0.
function slicePosOf(ep) {
  let v = 0;
  let k = 1;
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) { v += CNK(p, k); k++; }
  return 494 - v;
}
function slicePermOf(ep) {
  const a = [];
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) a.push(ep[p] - 8);
  return lehmerOf(a);
}
function slicePosSet(idx) {
  const chosen = new Set();
  let rest = 494 - idx;
  for (let r = 4; r >= 1; r--) {
    let p = r - 1;
    while (CNK(p + 1, r) <= rest) p++;
    rest -= CNK(p, r);
    chosen.add(p);
  }
  const ep = new Array(12);
  let mid = 8;
  let ud = 0;
  for (let p = 0; p < 12; p++) ep[p] = chosen.has(p) ? mid++ : ud++;
  return ep;
}

// ===========================================================================
// 3. Move tables and pruning tables (built once, at run time)
// ===========================================================================
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN2 = new Uint8Array(18);
for (const m of MOVES2) IN2[m] = 1;

function buildMoveTables() {
  const T = {};
  T.twist = new Uint16Array(2187 * 18);
  for (let i = 0; i < 2187; i++) {
    const co = new Array(8).fill(0);
    let x = i;
    for (let j = 6; j >= 0; j--) { co[j] = x % 3; x = (x / 3) | 0; }
    let sum = 0;
    for (let j = 0; j < 7; j++) sum += co[j];
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES18[m];
      const nc = new Array(8);
      for (let t = 0; t < 8; t++) nc[t] = (co[mv.cp[t]] + mv.co[t]) % 3;
      T.twist[i * 18 + m] = twistOf(nc);
    }
  }
  T.flip = new Uint16Array(2048 * 18);
  for (let i = 0; i < 2048; i++) {
    const eo = new Array(12).fill(0);
    let x = i;
    for (let j = 10; j >= 0; j--) { eo[j] = x % 2; x = (x / 2) | 0; }
    let sum = 0;
    for (let j = 0; j < 11; j++) sum += eo[j];
    eo[11] = (2 - (sum % 2)) % 2;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES18[m];
      const ne = new Array(12);
      for (let t = 0; t < 12; t++) ne[t] = (eo[mv.ep[t]] + mv.eo[t]) % 2;
      T.flip[i * 18 + m] = flipOf(ne);
    }
  }
  T.slicePos = new Uint16Array(495 * 18);
  for (let i = 0; i < 495; i++) {
    const ep = slicePosSet(i);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES18[m];
      const ne = new Array(12);
      for (let t = 0; t < 12; t++) ne[t] = ep[mv.ep[t]];
      T.slicePos[i * 18 + m] = slicePosOf(ne);
    }
  }
  T.slicePerm = new Uint8Array(24 * 10);
  for (let i = 0; i < 24; i++) {
    const perm = lehmerSet(i, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + perm[0], 8 + perm[1], 8 + perm[2], 8 + perm[3]];
    for (let k = 0; k < 10; k++) {
      const mv = MOVES18[MOVES2[k]];
      const ne = new Array(12);
      for (let t = 0; t < 12; t++) ne[t] = ep[mv.ep[t]];
      T.slicePerm[i * 10 + k] = slicePermOf(ne);
    }
  }
  T.cornerPerm = new Uint16Array(40320 * 10);
  for (let i = 0; i < 40320; i++) {
    const cp = lehmerSet(i, 8);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES18[MOVES2[k]];
      const nc = new Array(8);
      for (let t = 0; t < 8; t++) nc[t] = cp[mv.cp[t]];
      T.cornerPerm[i * 10 + k] = lehmerOf(nc);
    }
  }
  T.edgePerm8 = new Uint16Array(40320 * 10);
  for (let i = 0; i < 40320; i++) {
    const ep = lehmerSet(i, 8).concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES18[MOVES2[k]];
      const ne = new Array(12);
      for (let t = 0; t < 12; t++) ne[t] = ep[mv.ep[t]];
      T.edgePerm8[i * 10 + k] = edgePerm8Of(ne);
    }
  }
  return T;
}

// Breadth-first distances from the solved state, over the given moves.
function bfs(size, nMoves, next) {
  const tab = new Uint8Array(size).fill(255);
  tab[0] = 0;
  const q = new Int32Array(size);
  let qh = 0;
  let qt = 0;
  q[qt++] = 0;
  while (qh < qt) {
    const s = q[qh++];
    const d = tab[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const j = next(s, m);
      if (tab[j] === 255) { tab[j] = d; q[qt++] = j; }
    }
  }
  return tab;
}

function buildPruning(T) {
  const P = {};
  P.p1t = bfs(2187 * 495, 18, (s, m) => {
    const tw = (s / 495) | 0;
    const sl = s % 495;
    return T.twist[tw * 18 + m] * 495 + T.slicePos[sl * 18 + m];
  });
  P.p1f = bfs(2048 * 495, 18, (s, m) => {
    const fl = (s / 495) | 0;
    const sl = s % 495;
    return T.flip[fl * 18 + m] * 495 + T.slicePos[sl * 18 + m];
  });
  P.p2c = bfs(40320 * 24, 10, (s, m) => {
    const cp = (s / 24) | 0;
    const sp = s % 24;
    return T.cornerPerm[cp * 10 + m] * 24 + T.slicePerm[sp * 10 + m];
  });
  P.p2e = bfs(40320 * 24, 10, (s, m) => {
    const ep = (s / 24) | 0;
    const sp = s % 24;
    return T.edgePerm8[ep * 10 + m] * 24 + T.slicePerm[sp * 10 + m];
  });
  return P;
}

// ===========================================================================
// 4. The two-phase search
// ===========================================================================
// Budgets, all in search nodes (deterministic, never wall time).
const NODE_BUDGET = 10000000; // per cube, per axis
const P2_CAP = 200000; // nodes allowed for one phase-2 completion
const SOLS_PER_D1 = 5000; // phase-1 solutions tried at each phase-1 depth
const D1_CAP = 12; // no cube needs a longer phase 1
const D2_MIN = 7; // a shorter total needs a phase 2 of at least this length

const T = buildMoveTables();
const P = buildPruning(T);
const h1 = (tw, fl, sl) => Math.max(P.p1t[tw * 495 + sl], P.p1f[fl * 495 + sl]);
const h2 = (cp, ep, sp) => Math.max(P.p2c[cp * 24 + sp], P.p2e[ep * 24 + sp]);
const path = new Int8Array(64);

// The shortest solution of `cube` shorter than `maxLen` the node budget buys, or null.
// The caller passes its running best, so each later axis only hunts improvements.
function solveCube(cube, maxLen = 99) {
  let spent = 0;
  let best = null;
  let bestLen = maxLen;
  let stopAll = false;
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = slicePosOf(cube.ep);

  function tryPhase2(d1) {
    let c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    for (let i = 0; i < d1; i++) c = applyMove(c, path[i]);
    const cp0 = cornerPermOf(c.cp);
    const ep0 = edgePerm8Of(c.ep);
    const sp0 = slicePermOf(c.ep);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const p2Start = spent;
    let p2Abort = false;
    function dfs2(depth, togo, cp, ep, sp, lastFace) {
      if (++spent > NODE_BUDGET || spent - p2Start > P2_CAP) { p2Abort = true; return false; }
      if (togo === 0) return h2(cp, ep, sp) === 0;
      if (h2(cp, ep, sp) > togo) return false;
      for (let k = 0; k < 10; k++) {
        const m = MOVES2[k];
        const f = (m / 3) | 0;
        if (f === lastFace) continue;
        if (lastFace >= 3 && f === lastFace - 3) continue;
        path[depth] = m;
        if (dfs2(depth + 1, togo - 1, T.cornerPerm[cp * 10 + k], T.edgePerm8[ep * 10 + k], T.slicePerm[sp * 10 + k], f)) return true;
        if (p2Abort) return false;
      }
      return false;
    }
    const d2min = h2(cp0, ep0, sp0);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      p2Abort = false;
      if (dfs2(d1, d2, cp0, ep0, sp0, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (p2Abort || spent >= NODE_BUDGET) return;
    }
  }

  let solsThisD1 = 0;
  let d1Abort = false;
  function dfs1(depth, togo, tw, fl, sl, lastFace) {
    if (++spent > NODE_BUDGET) { stopAll = true; return; }
    if (togo === 0) {
      if (h1(tw, fl, sl) === 0 && (depth === 0 || !IN2[path[depth - 1]])) {
        solsThisD1++;
        tryPhase2(depth);
        if (solsThisD1 >= SOLS_PER_D1) d1Abort = true;
      }
      return;
    }
    if (h1(tw, fl, sl) > togo) return;
    for (let f = 0; f < 6; f++) {
      if (f === lastFace) continue;
      if (lastFace >= 3 && f === lastFace - 3) continue;
      for (let p = 0; p < 3; p++) {
        const m = f * 3 + p;
        path[depth] = m;
        dfs1(depth + 1, togo - 1, T.twist[tw * 18 + m], T.flip[fl * 18 + m], T.slicePos[sl * 18 + m], f);
        if (stopAll || d1Abort) return;
      }
    }
  }

  for (let d1 = 0; d1 < bestLen && d1 <= D1_CAP && d1 < bestLen - D2_MIN + 1 && spent < NODE_BUDGET && !stopAll; d1++) {
    solsThisD1 = 0;
    d1Abort = false;
    dfs1(0, d1, tw0, fl0, sl0, 6);
  }
  return best;
}

// ===========================================================================
// 5. Relabelling: solve the same cube with another phase axis
// ===========================================================================
// Conjugation by the whole-cube rotation that takes `axisFace` to U: rotate
// the facelets and rename the colours by the rotation's face map, so the
// centres come back to their own faces. A move of new face g maps back to a
// move of the old face the rotation takes to g, same power.
function rotationFor(axisFace) {
  if (axisFace === 'U') return null;
  const [axis, neg] = axisFace === 'F' ? [0, true] : [2, false];
  const perm = new Array(54);
  for (let id = 0; id < 54; id++) {
    const np = rot3(FL_POS[id], axis, neg);
    const nn = rot3(FL_NORM[id], axis, neg);
    perm[FL_MAP.get(np.join(',') + '|' + nn.join(','))] = id;
  }
  const rhoFace = new Array(6);
  const invFace = new Array(6);
  for (let f = 0; f < 6; f++) {
    const nn = rot3(FACE_NORM[f], axis, neg);
    const nf = FACE_NORM.findIndex((n) => n[0] === nn[0] && n[1] === nn[1] && n[2] === nn[2]);
    rhoFace[f] = nf;
    invFace[nf] = f;
  }
  return { perm, rhoFace, invFace };
}

function relabelCube(facelets, axisFace) {
  const R = rotationFor(axisFace);
  if (!R) return { cube: faceletsToCubies(facelets), unmap: (m) => m };
  const rotated = new Array(54);
  for (let n = 0; n < 54; n++) rotated[n] = FACES[R.rhoFace[FACES.indexOf(facelets[R.perm[n]])]];
  const cube = faceletsToCubies(rotated);
  const unmap = (m) => R.invFace[(m / 3) | 0] * 3 + (m % 3);
  return { cube, unmap };
}

// ===========================================================================
// 6. Driver: one run answers every instance in /input
// ===========================================================================
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const facelets = text.split('');
  let best = null;
  let bestLen = 99;
  for (const axis of ['U', 'F', 'R']) {
    const { cube, unmap } = relabelCube(facelets, axis);
    if (cube === null) continue;
    const moves = solveCube(cube, bestLen);
    if (moves === null || moves.length >= bestLen) continue;
    best = moves.map(unmap);
    bestLen = moves.length;
  }
  // Safety net: a plain single-axis solve with a fresh budget if all else failed.
  if (best === null) {
    const cube = faceletsToCubies(facelets);
    if (cube !== null) best = solveCube(cube);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (best ?? []).map(moveName).join(' ') + '\n');
}

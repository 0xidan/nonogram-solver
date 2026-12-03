// Nonogram solver.
//
// Method: exact line solving by finite-automaton DP (one pass computes every
// cell the line's clue forces, plus the number of completions the line has
// left), constraint propagation over dirty lines only, probing at the root
// (tentatively fix a cell; a contradiction proves the other value), and
// depth-first search branching on the most balanced unknown cell of the most
// constrained line, with probing again in the endgame.
//
// All limits are counted in work units (line analyses), never the clock, and
// there is no randomness: two runs on the same set write identical bytes.
// When an instance's budget runs out the best partial grid found is answered
// (unknown cells empty), so the whole set always finishes inside the wall.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0, FILLED = 1, EMPTY = 2;
const COUNT_CAP = 1_000_000;

class BudgetOut extends Error {}

// ---------- line automaton ----------
// For a clue (block lengths b[0..k-1]) build states (j, t): j = next block
// index, t = length of the current open run inside block j (0 = between blocks).
const automatonCache = new Map();
function automaton(clue) {
  const key = clue.join(',');
  let a = automatonCache.get(key);
  if (a) return a;
  const k = clue.length;
  const index = new Map();
  let next = 0;
  for (let j = 0; j <= k; j++) {
    const maxT = j < k ? clue[j] : 0;
    for (let t = 0; t <= maxT; t++) index.set(j + ':' + t, next++);
  }
  const onEmpty = new Int32Array(next).fill(-1);
  const onFill = new Int32Array(next).fill(-1);
  const S = (j, t) => index.get(j + ':' + t);
  for (let j = 0; j <= k; j++) {
    const maxT = j < k ? clue[j] : 0;
    for (let t = 0; t <= maxT; t++) {
      const s = S(j, t);
      if (t === 0) {
        onEmpty[s] = S(j, 0);
        if (j < k) onFill[s] = S(j, 1);
      } else if (t < clue[j]) {
        onFill[s] = S(j, t + 1);
      } else { // t === clue[j], block complete
        onEmpty[s] = S(j + 1, 0);
      }
    }
  }
  const accept = new Uint8Array(next);
  accept[S(k, 0)] = 1;
  if (k > 0) accept[S(k - 1, clue[k - 1])] = 1;
  a = { nStates: next, onEmpty, onFill, accept, start: S(0, 0) };
  automatonCache.set(key, a);
  return a;
}

// Scratch buffers for the line DP (lines are at most 70 cells).
const FWD = new Uint8Array(71 * 512);
const CNT = new Int32Array(71 * 512);
const lineCache = new Map(); // pattern+clue -> result (shared across the whole run)

// Analyse one line: returns null on contradiction, else
// { deduced, count, fillCnt } where deduced[i] is the forced value (or
// UNKNOWN), count the number of completions left (capped), and fillCnt[i]
// the number of those completions in which cell i is filled.
function analyseLine(cells, clue, budget) {
  if (budget.left-- <= 0) throw new BudgetOut();
  const n = cells.length;
  let key = null;
  if (n <= 70) {
    key = clue.join(',') + '|' + String.fromCharCode(...cells);
    const hit = lineCache.get(key);
    if (hit !== undefined) return hit;
  }
  const a = automaton(clue);
  const S = a.nStates;
  const fwd = FWD, cnt = CNT;
  fwd.fill(0, 0, (n + 1) * S);
  cnt.fill(0, 0, (n + 1) * S);
  fwd[a.start] = 1;
  for (let i = 0; i < n; i++) {
    const v = cells[i], b = i * S, nx = (i + 1) * S;
    for (let s = 0; s < S; s++) {
      if (!fwd[b + s]) continue;
      if (v !== FILLED && a.onEmpty[s] >= 0) fwd[nx + a.onEmpty[s]] = 1;
      if (v !== EMPTY && a.onFill[s] >= 0) fwd[nx + a.onFill[s]] = 1;
    }
  }
  let any = 0;
  for (let s = 0; s < S; s++) if (a.accept[s] && fwd[n * S + s]) { cnt[n * S + s] = 1; any = 1; }
  let result = null;
  if (any) {
    for (let i = n - 1; i >= 0; i--) {
      const v = cells[i], b = i * S, nx = (i + 1) * S;
      for (let s = 0; s < S; s++) {
        if (!fwd[b + s]) continue;
        let c = 0;
        if (v !== FILLED && a.onEmpty[s] >= 0) c += cnt[nx + a.onEmpty[s]];
        if (v !== EMPTY && a.onFill[s] >= 0) c += cnt[nx + a.onFill[s]];
        cnt[b + s] = c > COUNT_CAP ? COUNT_CAP : c;
      }
    }
    if (cnt[a.start]) {
      const deduced = new Int8Array(n);
      const fillCnt = new Int32Array(n);
      let bad = false;
      for (let i = 0; i < n && !bad; i++) {
        const b = i * S, nx = (i + 1) * S;
        if (cells[i] !== UNKNOWN) {
          deduced[i] = cells[i];
          if (cells[i] === FILLED) fillCnt[i] = cnt[a.start];
          continue;
        }
        let canE = 0, canF = 0;
        for (let s = 0; s < S; s++) {
          if (!fwd[b + s] || !cnt[b + s]) continue;
          if (a.onEmpty[s] >= 0 && cnt[nx + a.onEmpty[s]]) canE = 1;
          if (a.onFill[s] >= 0) { const c2 = cnt[nx + a.onFill[s]]; if (c2) { canF = 1; fillCnt[i] += c2; } }
        }
        if (!canE && !canF) bad = true;
        else deduced[i] = canF && !canE ? FILLED : canE && !canF ? EMPTY : UNKNOWN;
      }
      if (!bad) result = { deduced, count: cnt[a.start], fillCnt };
    }
  }
  if (key !== null) {
    if (lineCache.size > 400000) lineCache.clear();
    lineCache.set(key, result);
  }
  return result;
}

// ---------- puzzle ----------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width, height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// Solver state: the grid plus each line's last known completion count
// (the counts steer branching; deductions are always recomputed fresh).
function newState(p) {
  return {
    grid: new Int8Array(p.width * p.height),
    rowCount: new Float64Array(p.height).fill(Infinity),
    colCount: new Float64Array(p.width).fill(Infinity),
    unknowns: p.width * p.height,
  };
}
function copyState(st) {
  return { grid: st.grid.slice(), rowCount: st.rowCount.slice(), colCount: st.colCount.slice(), unknowns: st.unknowns };
}

// Propagate line deductions to a fixed point, solving only dirty lines.
// Returns 'solved' | 'stuck' | 'contradiction'.
function propagate(p, st, dirtyRows, dirtyCols, budget) {
  const { width: W, height: H } = p;
  const rows = dirtyRows ?? new Set(Array.from({ length: H }, (_, i) => i));
  const cols = dirtyCols ?? new Set(Array.from({ length: W }, (_, i) => i));
  const line = new Int8Array(Math.max(W, H));
  while (rows.size > 0 || cols.size > 0) {
    while (rows.size > 0) {
      const y = rows.values().next().value; rows.delete(y);
      for (let x = 0; x < W; x++) line[x] = st.grid[y * W + x];
      const r = analyseLine(line.subarray(0, W), p.rows[y], budget);
      if (r === null) return 'contradiction';
      st.rowCount[y] = r.count;
      for (let x = 0; x < W; x++) {
        if (r.deduced[x] === UNKNOWN) continue;
        const i = y * W + x;
        if (st.grid[i] === UNKNOWN) { st.grid[i] = r.deduced[x]; st.unknowns--; cols.add(x); }
        else if (st.grid[i] !== r.deduced[x]) return 'contradiction';
      }
    }
    while (cols.size > 0) {
      const x = cols.values().next().value; cols.delete(x);
      for (let y = 0; y < H; y++) line[y] = st.grid[y * W + x];
      const r = analyseLine(line.subarray(0, H), p.cols[x], budget);
      if (r === null) return 'contradiction';
      st.colCount[x] = r.count;
      for (let y = 0; y < H; y++) {
        if (r.deduced[y] === UNKNOWN) continue;
        const i = y * W + x;
        if (st.grid[i] === UNKNOWN) { st.grid[i] = r.deduced[y]; st.unknowns--; rows.add(y); }
        else if (st.grid[i] !== r.deduced[y]) return 'contradiction';
      }
    }
  }
  return st.unknowns === 0 ? 'solved' : 'stuck';
}

// Probing: tentatively fix each unknown cell one way and propagate a copy;
// a contradiction proves the other value. Passes repeat until a full pass
// fixes nothing. Returns 'solved' | 'stuck' | 'contradiction'.
function probe(p, st, budget) {
  const { width: W } = p;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < st.grid.length; i++) {
      if (st.grid[i] !== UNKNOWN) continue;
      const x = i % W, y = (i / W) | 0;
      for (const v of [FILLED, EMPTY]) {
        if (st.grid[i] !== UNKNOWN) break;
        const trial = copyState(st);
        trial.grid[i] = v; trial.unknowns--;
        if (propagate(p, trial, new Set([y]), new Set([x]), budget) === 'contradiction') {
          st.grid[i] = v === FILLED ? EMPTY : FILLED; st.unknowns--;
          const r = propagate(p, st, new Set([y]), new Set([x]), budget);
          if (r === 'contradiction') return 'contradiction';
          if (r === 'solved') return 'solved';
          changed = true;
        }
      }
    }
  }
  return st.unknowns === 0 ? 'solved' : 'stuck';
}

// Depth-first search from a propagated, unsolved state.
function dfs(p, st, budget, best) {
  if (st.unknowns < best.unknowns) { best.grid = st.grid.slice(); best.unknowns = st.unknowns; }
  // Branch cell: in the line with the fewest completions left, the unknown
  // cell whose completions split most evenly between filled and empty.
  const { width: W, height: H } = p;
  let cell = -1, cellBalance = -1, lineCount = Infinity, isRow = true, lineIdx = -1;
  for (let y = 0; y < H; y++) {
    const c = st.rowCount[y];
    if (c > 1 && c < lineCount) { lineCount = c; isRow = true; lineIdx = y; }
  }
  for (let x = 0; x < W; x++) {
    const c = st.colCount[x];
    if (c > 1 && c < lineCount) { lineCount = c; isRow = false; lineIdx = x; }
  }
  if (lineIdx < 0) return null; // every line has one completion: solved
  const line = new Int8Array(isRow ? W : H);
  if (isRow) { for (let x = 0; x < W; x++) line[x] = st.grid[lineIdx * W + x]; }
  else { for (let y = 0; y < H; y++) line[y] = st.grid[y * W + lineIdx]; }
  const r = analyseLine(line, isRow ? p.rows[lineIdx] : p.cols[lineIdx], budget);
  if (r === null) return null;
  const n = line.length;
  for (let i = 0; i < n; i++) {
    if (line[i] !== UNKNOWN) continue;
    const bal = Math.min(r.fillCnt[i], r.count - r.fillCnt[i]);
    if (bal > cellBalance) {
      cellBalance = bal;
      cell = isRow ? lineIdx * W + i : i * W + lineIdx;
    }
  }
  if (cell < 0) return null;
  const cx = cell % W, cy = (cell / W) | 0;
  // Try first the value more completions of the branch line agree on.
  const order = r.fillCnt[isRow ? cx : cy] * 2 >= r.count ? [FILLED, EMPTY] : [EMPTY, FILLED];
  for (const v of order) {
    const trial = copyState(st);
    trial.grid[cell] = v; trial.unknowns--;
    const s = propagate(p, trial, new Set([cy]), new Set([cx]), budget);
    if (s === 'solved') return trial.grid;
    if (s === 'contradiction') continue;
    if (trial.unknowns <= 250) {
      const ps = probe(p, trial, budget);
      if (ps === 'solved') return trial.grid;
      if (ps === 'contradiction') continue;
    }
    const found = dfs(p, trial, budget, best);
    if (found) return found;
  }
  return null;
}

function solvePuzzle(p, budget) {
  const st = newState(p);
  const best = { grid: st.grid.slice(), unknowns: st.unknowns };
  try {
    let s = propagate(p, st, null, null, budget);
    if (s === 'solved') return st.grid;
    if (s !== 'contradiction') {
      s = probe(p, st, budget);
      if (s === 'solved') return st.grid;
      if (s !== 'contradiction') {
        if (st.unknowns < best.unknowns) { best.grid = st.grid.slice(); best.unknowns = st.unknowns; }
        const found = dfs(p, st, budget, best);
        if (found) return found;
      }
    }
  } catch (e) {
    if (!(e instanceof BudgetOut)) throw e;
  }
  return best.grid;
}

function gridText(p, grid) {
  const out = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
// One counted budget for the whole set. Each instance has a cap by size
// (the small and mid-size puzzles are where search pays off; the 60-70 tier
// gets a bounded real attempt), and whatever an instance leaves rolls
// forward to the next ones.
const TOTAL_BUDGET = 520000;
const budget = { left: TOTAL_BUDGET };
ids.forEach((id, idx) => {
  const p = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const side = Math.max(p.width, p.height);
  const cap = side <= 30 ? 30000 : side <= 50 ? 100000 : 40000;
  const mine = { left: Math.min(budget.left, cap) };
  const before = mine.left;
  const grid = solvePuzzle(p, mine);
  budget.left -= before - mine.left;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(p, grid));
});

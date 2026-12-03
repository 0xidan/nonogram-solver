# Nonogram Solver — Propagation, Probing, and Search

![make.fun bounty](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)
![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/0xidan/nonogram-solver/rank.svg)
![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/0xidan/nonogram-solver/reward.svg)

[![make.fun bounty](https://img.shields.io/badge/make.fun-nonogram--solver-gold)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node 22](https://img.shields.io/badge/node-22.x-brightgreen)](https://nodejs.org)

A nonogram (paint-by-numbers) solver built for the
[make.fun "Build the best nonogram solver" bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202).
One program answers a set of 10 puzzles (15–70 cells a side) in a single run:
for each puzzle it writes a grid that satisfies every row and column clue.

The contest's puzzles are drawn so that line solving alone cannot finish
them, and the house baseline to beat is make.fun's own **line-guess 1.0.0**
(line solving plus shallow single guesses). On the kit's practice set this
solver scores **600,000 of 1,000,000** (6 of 10 puzzles solved) against the
baseline's **200,000** (2 of 10), and on two freshly drawn sets from the
kit's own generator it scores 600,000 and 500,000.

## How it works

- **Exact line solving by automaton DP.** Each clue becomes a small finite
  automaton (states = position inside the block sequence). A forward/backward
  pass over a line computes, for every cell, whether it is filled in all, some,
  or none of the line's completions — and how many completions remain.
  No placement enumeration, so long lines with many blocks stay cheap.
- **Constraint propagation** over dirty lines only: a changed cell re-solves
  just its row and column, cascading to a fixed point.
- **Probing.** Tentatively fix an unknown cell and propagate a copy; if that
  contradicts, the cell must take the other value. Run at the root and again
  in the search endgame.
- **Search.** Depth-first branching on the most balanced unknown cell (the
  one whose completions split most evenly between filled and empty) of the
  line with the fewest completions left.
- **Deterministic work budgets.** All limits are counted in line analyses,
  never read from the clock, and there is no randomness — two executions on
  the same set write byte-identical answers. When an instance's budget runs
  out, the best partial grid found is answered (unknown cells empty), so the
  set always finishes well inside the 60-second wall.

## Run

```sh
node main.ts            # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts   # local run
```

Node 22, no dependencies, nothing to install.

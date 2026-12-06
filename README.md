# Rubik's Cube Solver — make.fun 6 December 2026

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)
[![Node](https://img.shields.io/badge/node-22-green)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A from-scratch two-phase (Kociemba) Rubik's Cube solver in a single `main.ts`
(Node 22, standard library only). It answers all 10 cubes of a set in one run.

## How it works

- **Cube model from 3D geometry**: the six face turns are derived by rotating
  facelets in 3D space, then converted to a cubie model (corners + edges with
  orientations). No lookup data is shipped; everything is computed at run time.
- **Coordinates**: corner twist (3⁷), edge flip (2¹¹), middle-slice position
  (C(12,4)), slice permutation (4!), corner permutation (8!) and the permutation
  of the 8 U/D edges (8!).
- **Pruning tables**: breadth-first distances for (twist, slice), (flip, slice),
  (corner permutation, slice permutation) and (edge permutation, slice
  permutation), built once per run.
- **Search**: node-budgeted iterative deepening. Phase 1 reaches the subgroup
  ⟨U, D, R², F², L², B²⟩; every phase-1 solution found is completed by an
  optimal phase-2 search, and the best total over all phase-1 solutions (up to
  5,000 per depth) is kept. Budgets are counted in search nodes, never in wall
  time, so two runs write identical bytes.
- **Three phase axes**: each cube is also solved with the F/B and R/L axes as
  the phase axis (by relabelling, i.e. conjugation by a whole-cube rotation),
  and the shortest of the three solutions wins.

## Run

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Bounty

[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/c/rubiks-cube-solver-01-run-20261206)

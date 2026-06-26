# TASK.md — extension tasks for `regex-engine`

This repository is a **complete, polished reference implementation** of a regex
engine: parser → AST → Thompson NFA → subset-construction DFA (+ Hopcroft
minimization) → linear-time matcher. The build is clean (`npm run build`), the
type-checker is strict, and the full test suite passes (`npm test`, 140+ cases
including a linear-time stress suite).

It is intended as a **starting point for extension work**. Each
task below is self-contained, has clear acceptance criteria, and is sized to
exercise real understanding of the codebase (automata theory, the parser, and the
matcher) rather than a one-line tweak. Tasks are roughly ordered by difficulty.

> Ground rules for any task:
> - Keep `npm run build` and `npm run typecheck` clean (strict mode, no `any`
>   leaks, no unused locals).
> - All **existing** tests must continue to pass; add new tests for new behaviour.
> - Do not reach for the host `RegExp` — the whole point is a from-scratch engine.

---

## Task 1 — Capture groups

**Goal.** Make `(…)` groups *capturing* and expose the captured substrings.

Today `GroupNode` is purely structural and `match` returns only the whole match.
Add numbered capture groups so that `compile("(\\d+)-(\\d+)").match("12-34")`
returns the full match **and** `["12", "34"]`.

**Suggested approach.** Capture groups can be threaded through the **NFA
simulation** path by tagging epsilon transitions with "save" instructions that
record the current input position into a slot (this is Pike's VM approach; see
the Russ Cox articles). The DFA path cannot track captures, so route any pattern
containing a capturing group to the NFA simulator (similar to how anchors already
force the NFA path).

**Acceptance criteria.**
- `GroupNode` carries a capture index (1-based); `(?:…)` parses as a
  *non-capturing* group.
- `MatchResult` gains a `groups: Array<{ match: string; index: number } | null>`
  field (null for groups that did not participate).
- Leftmost-longest semantics for the overall match are preserved.
- New tests cover nested groups, optional groups that don't participate, and
  groups inside quantifiers (last iteration wins).
- All pre-existing tests still pass.

---

## Task 2 — Backreferences via a backtracking fallback

**Goal.** Support backreferences (`\1`, `\2`, …), e.g. `(\w+)\s+\1` to match a
doubled word.

Backreferences make the language non-regular, so they **cannot** be matched by an
NFA/DFA in general. Implement a **separate backtracking matcher** used only when
the pattern contains a backreference, while every backreference-free pattern keeps
using the existing linear-time engine.

**Acceptance criteria.**
- The parser accepts `\1`..`\9` and records them as `BackrefNode`s referring to a
  capture index (depends on Task 1, or build minimal capture support alongside).
- A backtracking matcher correctly resolves backreferences:
  `compile("(\\w+)\\s+\\1").test("hello hello")` → `true`,
  `…test("hello world")` → `false`.
- Patterns **without** backreferences are unaffected and still use the
  linear-time path (assert via `usesDFA` / an engine-selection test).
- Document the worst-case complexity change in the README, and add an optional
  step bound so the backtracker can't hang indefinitely.

---

## Task 3 — Standalone DFA minimization audit & equivalence checker

**Goal.** Strengthen the minimization story with a verified equivalence checker.

`minimizeDFA` (Hopcroft) already exists. Add a function
`dfaEquivalent(a: DFA, b: DFA): boolean` that decides whether two DFAs recognise
the same language (e.g. via the Hopcroft–Karp / union-find product-construction
method, or by checking the symmetric difference is empty). Use it to add a
property test asserting that, for randomly generated patterns, `minimizeDFA(d)`
is language-equivalent to `d` **and** has no two equivalent states.

**Acceptance criteria.**
- `dfaEquivalent` is exported and documented.
- A property/fuzz test generates random valid patterns, builds raw and minimized
  DFAs, and asserts `dfaEquivalent(raw, min) === true` for each.
- A test asserts minimality: no two states of a minimized DFA are equivalent
  (i.e. minimizing again is a no-op on state count).
- All pre-existing tests still pass.

---

## Task 4 — Unicode-aware classes and case-insensitive matching

**Goal.** Extend the alphabet model beyond the BMP-ish assumptions and add an
`i` (case-insensitive) flag.

Two sub-goals:
1. **Case-insensitive matching.** Add a `RegexOptions.ignoreCase` flag. Folding
   should apply to literals and ranges (e.g. `[a-z]` with `ignoreCase` also
   matches `A-Z`).
2. **Code-point correctness.** The current alphabet partitioner samples a dense
   low range plus a couple of high sentinels. Make it robust for full Unicode
   code points by driving the partition from the *actual* range boundaries that
   appear in the pattern's matchers, rather than dense sampling.

**Acceptance criteria.**
- `compile("[a-z]+", { ignoreCase: true }).test("HeLLo")` → `true`.
- A literal like `compile("σ", { ignoreCase: true })` matches the uppercase form
  (document the chosen folding scope; simple-fold is acceptable if stated).
- The alphabet partition is derived from matcher boundaries (no reliance on the
  `0..0x100` dense scan for correctness); add a test using astral / high-BMP code
  points in a class to prove a non-ASCII range is honoured.
- Existing tests still pass; `usesDFA` remains `true` for anchor-free
  case-insensitive patterns.

---

### Where to start reading

- `src/ast.ts` — the node union you'll extend for Tasks 1–2.
- `src/parser.ts` — `parseAtom` / `parseEscape` / `parseCharClass` are the hooks
  for new syntax.
- `src/simulate.ts` — the natural home for capture "save" instructions (Task 1)
  and the contrast point for the backtracker (Task 2).
- `src/dfa.ts` — `buildAlphabet` (Task 4) and `minimizeDFA` (Task 3).
- `src/engine.ts` — `Regex` constructor decides which engine to use; new
  features that the DFA can't express should force the NFA/backtracking path here.

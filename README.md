# regex-engine

A from-scratch regular-expression engine written in TypeScript. It compiles a
pattern through a real automata pipeline — **parser → AST → Thompson NFA →
subset-construction DFA → linear-time matcher** — and **never uses the host
language's `RegExp`**.

The headline property is **guaranteed linear-time matching**. Because matching is
performed by simulating a finite automaton (or running a DFA) rather than
backtracking, pathological patterns like `(a+)+$` that cause *catastrophic
backtracking* in many production regex engines run in time linear in the input
length here.

---

## Features

- Recursive-descent **parser** producing a typed AST.
- **Thompson construction** (AST → ε-NFA).
- **Subset construction** (ε-NFA → DFA) with code-point **alphabet partitioning**,
  so character classes don't blow up the alphabet.
- **Hopcroft DFA minimization** (partition refinement).
- **Linear-time NFA simulation** (Thompson / Pike style) for patterns the DFA path
  can't represent (anchors).
- Clean public API: `test`, `match` (leftmost-longest), `findAll`.
- Strong typing throughout, exhaustive `switch`es over a closed AST union.
- Helpful `RegexSyntaxError` with the offending index and a caret annotation.

## Supported syntax

| Syntax | Meaning | Example |
| --- | --- | --- |
| `abc` | Concatenation (literal sequence) | `abc` matches `"abc"` |
| `a\|b` | Alternation | `cat\|dog` |
| `a*` | Zero or more | `a*b` |
| `a+` | One or more | `a+` |
| `a?` | Zero or one | `colou?r` |
| `a{m}` | Exactly *m* | `a{3}` |
| `a{m,}` | At least *m* | `a{2,}` |
| `a{m,n}` | Between *m* and *n* | `a{2,4}` |
| `(…)` | Grouping | `(ab)+` |
| `[…]` | Character class | `[a-z0-9_]` |
| `[^…]` | Negated class | `[^0-9]` |
| `.` | Any char except `\n` | `a.c` |
| `^` | Start-of-input anchor | `^abc` |
| `$` | End-of-input anchor | `abc$` |
| `\d \D` | Digit / non-digit | `\d{3}-\d{4}` |
| `\w \W` | Word / non-word char | `\w+` |
| `\s \S` | Whitespace / non-whitespace | `a\s+b` |
| `\n \t \r \f \v \0` | Control escapes | `a\tb` |
| `\. \* \( \\ …` | Escaped metacharacters | `a\.b` |

### Semantics notes

- `^` and `$` are **input** anchors (not multiline line anchors).
- `.` does not match the newline `\n` (no "dotall" mode).
- `test`/`match`/`findAll` are **unanchored** by default: they search for a match
  anywhere in the input. Add `^…$` for a full-string match.
- `match` returns the **leftmost** match, and the **longest** match at that
  leftmost starting position (leftmost-longest / POSIX-ish greedy semantics).
- `{m,n}` bounds are capped at `1000` to keep NFA expansion finite.

## Architecture

```
pattern string
      │  parser.ts   (recursive descent)
      ▼
     AST            ast.ts   (closed, typed node union)
      │  nfa.ts      (Thompson construction)
      ▼
    ε-NFA           one start + one accept state, ε / symbol / anchor edges
      │
      ├─ anchor-free ─► dfa.ts (subset construction + Hopcroft) ─► DFA
      │                                                              │
      └─ has anchors ─► simulate.ts (linear-time NFA simulation)     │
                                    │                                │
                                    ▼                                ▼
                              engine.ts  ── test / match / findAll ──┘
```

| File | Responsibility |
| --- | --- |
| `src/ast.ts` | AST node types + constructors + pretty-printer |
| `src/parser.ts` | Pattern → AST (recursive descent) |
| `src/nfa.ts` | AST → ε-NFA (Thompson construction), matchers |
| `src/dfa.ts` | ε-NFA → DFA (subset construction), Hopcroft minimization |
| `src/simulate.ts` | Linear-time NFA simulation (handles anchors) |
| `src/engine.ts` | `Regex` class; engine selection; `test`/`match`/`findAll` |
| `src/index.ts` | Public API surface |
| `src/errors.ts` | `RegexSyntaxError` |

### Why two matching engines?

Anchors (`^`, `$`) are **zero-width, position-dependent assertions**. A classic
DFA has no notion of "where am I in the input", so those assertions cannot be
baked into a position-independent DFA. For anchor-free patterns we therefore
build (and minimize) a DFA and run it directly — `O(n)` with a tiny constant. For
anchored patterns we fall back to **linear-time NFA simulation**, which evaluates
the assertions against the live cursor position. Both paths are linear in the
input; the choice is invisible to callers and the semantics are identical.
(`Regex#usesDFA` exposes which path a given pattern took.)

## Complexity: linear time vs catastrophic backtracking

A backtracking matcher tries to make a quantifier match, and on failure *backs
up* and tries a different division of the input. For nested quantifiers such as
`(a+)+`, the number of ways to partition a run of `a`s is **exponential**, so on
an input like `"aaaaaaaaaaaaaaaaaaaaaaaaa!"` a backtracker can take seconds,
minutes, or effectively forever (this is the basis of "ReDoS" attacks).

This engine never backtracks:

- The **NFA simulation** advances a *set* of active states through the input one
  character at a time. There are at most `S` states (where `S` is the number of
  NFA states), and each input position does `O(S)` work, giving **`O(S · n)`**.
- The **DFA** is in exactly one state per character: **`O(n)`** after the
  one-time `O(2^S)`-worst-case construction (tiny in practice for these
  patterns).

Either way, matching is **linear in the input length**, with no exponential cliff.
The `test/linear-time.test.ts` suite demonstrates this empirically, running the
evil pattern `(a+)+$` against long inputs and asserting near-linear scaling.

> For the theory behind this design, see Russ Cox,
> ["Regular Expression Matching Can Be Simple And Fast"](https://swtch.com/~rsc/regexp/regexp1.html).

## Install, build, test

```bash
npm install      # install dev dependencies (TypeScript, vitest)
npm run build    # compile src/ → dist/ with tsc (clean, strict)
npm test         # run the full vitest suite (all green)
npm run typecheck  # type-check without emitting
```

Requires Node ≥ 20. The project is ESM (`"type": "module"`).

There is also a runnable demo:

```bash
npm run demo                       # canned showcase
node dist/examples/demo.js "\\d+" "a12b345"   # ad-hoc, after a build
```

## Usage

```ts
import { compile, test } from "regex-engine";

// Compile once, reuse many times.
const re = compile("\\d{3}-\\d{4}");

re.test("call 555-1234 now");
// → true

re.match("call 555-1234 now");
// → { match: "555-1234", index: 5, end: 13 }

compile("[a-z]+").findAll("the quick brown fox").map((m) => m.match);
// → ["the", "quick", "brown", "fox"]

// One-shot convenience (no reuse):
test("^a*$", "aaaa"); // → true

// Inspect the compiled machine:
const r = compile("(a|b)*abb");
r.usesDFA;        // → true
r.nfaStateCount;  // number of NFA states
r.dfaStateCount;  // number of (minimized) DFA states
r.toAST();        // S-expression pretty-print of the AST
r.toNFA();        // adjacency-list dump of the NFA
```

### Errors

```ts
import { parse, RegexSyntaxError } from "regex-engine";

try {
  parse("a{2,1}");
} catch (e) {
  if (e instanceof RegexSyntaxError) {
    console.log(e.index);      // → 1
    console.log(e.annotate()); // pattern + caret + message
  }
}
```

## References

- Russ Cox, *Regular Expression Matching Can Be Simple And Fast*,
  <https://swtch.com/~rsc/regexp/regexp1.html>.
- Ken Thompson, *Regular Expression Search Algorithm*, CACM 1968 (Thompson
  construction).
- Hopcroft, *An n log n algorithm for minimizing states in a finite automaton*,
  1971 (DFA minimization).
- Aho, Lam, Sethi, Ullman, *Compilers: Principles, Techniques, and Tools*
  ("the Dragon Book"), Ch. 3 (subset construction).

## License

MIT.

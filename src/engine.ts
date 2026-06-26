/**
 * High-level matching engine tying together the parser, NFA, DFA and simulator.
 *
 * A {@link Regex} compiles a pattern once and then offers three operations:
 *
 * - {@link Regex.test}    — does the pattern match anywhere in the input?
 * - {@link Regex.match}   — find the leftmost (and longest at that start) match.
 * - {@link Regex.findAll} — find all non-overlapping matches, left to right.
 *
 * ## Engine selection
 *
 * If the compiled pattern is anchor-free, we additionally build a DFA, which
 * gives `O(inputLength)` per match attempt with no per-character set bookkeeping.
 * If the pattern uses `^`/`$` anchors, a DFA cannot represent the zero-width,
 * position-dependent assertions, so we fall back to the linear-time NFA
 * simulator (`simulate.ts`). Both paths are linear in the input length; the DFA
 * is simply a lower-constant-factor specialization. The selection is invisible
 * to callers — semantics are identical.
 */

import { type RegexNode, astToString } from "./ast.js";
import {
  type DFA,
  compileToDFA,
  minimizeDFA,
  runDFALongest,
} from "./dfa.js";
import { type NFA, compileToNFA, nfaToString } from "./nfa.js";
import { parse } from "./parser.js";
import { simulateLongestAt } from "./simulate.js";

/** A single match result. */
export interface MatchResult {
  /** The matched substring. */
  readonly match: string;
  /** Start index of the match in the input (inclusive). */
  readonly index: number;
  /** End index of the match in the input (exclusive). */
  readonly end: number;
}

/** Options controlling compilation. */
export interface RegexOptions {
  /**
   * Force the engine to use NFA simulation even when a DFA could be built.
   * Primarily useful for testing that both engines agree. Defaults to `false`.
   */
  readonly forceNFA?: boolean;
  /**
   * When a DFA is built, run Hopcroft minimization on it. Defaults to `true`;
   * minimization is cheap for these small machines and keeps state counts tidy.
   */
  readonly minimizeDfa?: boolean;
}

/**
 * A compiled regular expression. Construct via the {@link compile} helper or the
 * class constructor; reuse a single instance for many inputs to amortise
 * compilation.
 */
export class Regex {
  readonly source: string;
  private readonly ast: RegexNode;
  private readonly nfa: NFA;
  private readonly dfa: DFA | null;
  private readonly anchored: { start: boolean; end: boolean };

  constructor(pattern: string, options: RegexOptions = {}) {
    this.source = pattern;
    this.ast = parse(pattern);
    this.nfa = compileToNFA(this.ast);
    this.anchored = detectAnchors(this.ast);

    const canUseDfa = !options.forceNFA && !hasAnchors(this.ast);
    if (canUseDfa) {
      const raw = compileToDFA(this.nfa);
      this.dfa = options.minimizeDfa === false ? raw : minimizeDFA(raw);
    } else {
      this.dfa = null;
    }
  }

  /** True if this instance matches using a DFA (anchor-free patterns). */
  get usesDFA(): boolean {
    return this.dfa !== null;
  }

  /**
   * Returns the length of the longest match of the pattern beginning exactly at
   * `start`, or `-1` if the pattern does not match at that position. The
   * returned value is the end index (exclusive), i.e. `start` plus the match
   * length. Anchors are honoured relative to the whole input.
   */
  private longestMatchAt(input: string, start: number): number {
    if (this.dfa) {
      return runDFALongest(this.dfa, input, start);
    }
    return simulateLongestAt(this.nfa, input, start);
  }

  /**
   * Returns true if the pattern matches anywhere in `input`. For an unanchored
   * pattern this scans each start position; anchors prune the scan because a
   * `^`-anchored pattern can only match at position 0.
   */
  test(input: string): boolean {
    return this.match(input) !== null;
  }

  /**
   * Finds the leftmost match in `input`, returning the longest match at that
   * leftmost starting position, or `null` if the pattern does not match.
   *
   * Scanning starts at `from` (default 0). The result indices are absolute
   * offsets into `input`.
   */
  match(input: string, from = 0): MatchResult | null {
    // A start-anchored pattern can only match where `^` is satisfiable, i.e. at
    // absolute position 0. If we are already past 0, there is no match unless
    // `from` is 0.
    const maxStart = this.anchored.start ? Math.min(from, 0) : input.length;

    for (let start = from; start <= maxStart; start++) {
      const end = this.longestMatchAt(input, start);
      if (end !== -1) {
        return { match: input.slice(start, end), index: start, end };
      }
      if (this.anchored.start) break; // only position 0 is viable
    }
    // For a non-anchored pattern we must also allow an empty match at the very
    // end of the string (e.g. `a*` against "b" can match empty at index 0, but
    // the loop above already covers every index including input.length only if
    // maxStart reached it). Ensure the terminal empty position is tried.
    if (!this.anchored.start) {
      const end = this.longestMatchAt(input, input.length);
      if (end !== -1 && input.length >= from) {
        return { match: "", index: input.length, end: input.length };
      }
    }
    return null;
  }

  /**
   * Finds all non-overlapping matches in `input`, left to right.
   *
   * To make progress on zero-width (empty) matches, after recording an empty
   * match the scan advances by one character; this mirrors the conventional
   * behaviour of `findAll`/global matching and guarantees termination.
   */
  findAll(input: string): MatchResult[] {
    const results: MatchResult[] = [];
    let pos = 0;
    while (pos <= input.length) {
      const m = this.match(input, pos);
      if (m === null) break;
      results.push(m);
      if (m.end > m.index) {
        pos = m.end; // advance past a non-empty match
      } else {
        pos = m.index + 1; // advance one past an empty match to avoid a loop
      }
      // If an anchored-start pattern matched, no further matches are possible.
      if (this.anchored.start) break;
    }
    return results;
  }

  /* ---- Introspection helpers (handy for tests / debugging) ------------- */

  /** Returns a pretty-printed AST string. */
  toAST(): string {
    return astToString(this.ast);
  }

  /** Returns a pretty-printed NFA string. */
  toNFA(): string {
    return nfaToString(this.nfa);
  }

  /** Number of states in the compiled NFA. */
  get nfaStateCount(): number {
    return this.nfa.stateCount;
  }

  /** Number of states in the compiled DFA, or `null` if no DFA was built. */
  get dfaStateCount(): number | null {
    return this.dfa ? this.dfa.stateCount : null;
  }
}

/** Convenience factory mirroring `new Regex(pattern, options)`. */
export function compile(pattern: string, options?: RegexOptions): Regex {
  return new Regex(pattern, options);
}

/* ------------------------------------------------------------------------- */
/* Anchor analysis                                                            */
/* ------------------------------------------------------------------------- */

/** True if the AST contains any anchor node anywhere. */
function hasAnchors(node: RegexNode): boolean {
  switch (node.type) {
    case "Anchor":
      return true;
    case "Concat":
      return node.parts.some(hasAnchors);
    case "Alternation":
      return node.options.some(hasAnchors);
    case "Quantifier":
      return hasAnchors(node.child);
    case "Group":
      return hasAnchors(node.child);
    default:
      return false;
  }
}

/**
 * Detects whether the top-level pattern is anchored at the start (`^...`) and/or
 * the end (`...$`). This is a conservative structural check used only to prune
 * the start-position scan; correctness does not depend on it because the
 * simulator evaluates the anchors directly.
 */
function detectAnchors(node: RegexNode): { start: boolean; end: boolean } {
  // Only a top-level leading/trailing anchor in a pure concatenation lets us
  // prune. Alternations like `^a|b` are not treated as globally anchored.
  if (node.type === "Anchor") {
    return { start: node.kind === "start", end: node.kind === "end" };
  }
  if (node.type === "Concat" && node.parts.length > 0) {
    const first = node.parts[0]!;
    const last = node.parts[node.parts.length - 1]!;
    return {
      start: first.type === "Anchor" && first.kind === "start",
      end: last.type === "Anchor" && last.kind === "end",
    };
  }
  return { start: false, end: false };
}

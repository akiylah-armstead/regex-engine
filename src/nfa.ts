/**
 * Thompson construction: lower a {@link RegexNode} AST into a non-deterministic
 * finite automaton (NFA) with epsilon transitions.
 *
 * Each AST node compiles to an NFA fragment with exactly one start state and one
 * accept state. Fragments are wired together with epsilon (empty) transitions
 * following the classic Thompson rules. The resulting machine has at most a
 * constant number of states per AST node (after quantifier expansion), giving
 * an automaton whose size is linear in the pattern length (modulo bounded
 * `{m,n}` expansion).
 *
 * Transitions come in two flavours:
 *
 * - **epsilon**: consume no input.
 * - **symbol**: consume exactly one input character that satisfies a
 *   {@link Matcher} predicate (a literal, `.`, or a character class).
 *
 * Anchors (`^` and `$`) are encoded as zero-width *assertion* transitions that
 * consume no input but only fire when the cursor is at the relevant position.
 */

import type { CharRange, RegexNode } from "./ast.js";

/** A predicate deciding whether a single code point is consumed by an edge. */
export interface Matcher {
  /** Human-readable description, used by `toString`/debugging. */
  readonly label: string;
  /** Returns true if `code` (a UTF-16 code unit) is accepted by this edge. */
  matches(code: number): boolean;
}

/** Kinds of zero-width assertions an epsilon-like edge may carry. */
export type Assertion = "start" | "end";

/**
 * A single NFA transition.
 *
 * Exactly one of the optional discriminating fields is meaningful:
 * - `matcher` set  → symbol transition (consumes one matching char).
 * - `assertion` set → zero-width anchor transition.
 * - neither set     → plain epsilon transition.
 */
export interface Transition {
  /** Destination state id. */
  readonly to: number;
  /** When present, this is a consuming symbol transition. */
  readonly matcher?: Matcher;
  /** When present, this is a zero-width anchor assertion. */
  readonly assertion?: Assertion;
}

/** A compiled NFA. States are integer ids `0..stateCount-1`. */
export interface NFA {
  /** Number of states; ids are `0 <= id < stateCount`. */
  readonly stateCount: number;
  /** Index of the unique start state. */
  readonly start: number;
  /** Index of the unique accept state. */
  readonly accept: number;
  /** Adjacency list: `transitions[s]` are the edges leaving state `s`. */
  readonly transitions: ReadonlyArray<readonly Transition[]>;
}

/* ------------------------------------------------------------------------- */
/* Matchers                                                                   */
/* ------------------------------------------------------------------------- */

/** Matches a single literal code point. */
export function literalMatcher(code: number): Matcher {
  return {
    label: `'${String.fromCharCode(code)}'`,
    matches: (c) => c === code,
  };
}

/** Matches any character except newline (`\n`), the default `.` semantics. */
export function anyCharMatcher(): Matcher {
  return {
    label: ".",
    matches: (c) => c !== 0x0a,
  };
}

/**
 * Matches a character class. Membership is the union of the ranges; if
 * `negated`, the result is inverted (matching anything outside the union). A
 * negated class still never matches code points outside the UTF-16 range, but
 * does include other control characters and `\n`.
 */
export function classMatcher(
  ranges: readonly CharRange[],
  negated: boolean,
): Matcher {
  const inUnion = (c: number): boolean => {
    for (const r of ranges) {
      if (c >= r.from && c <= r.to) return true;
    }
    return false;
  };
  const label = `[${negated ? "^" : ""}${ranges
    .map((r) =>
      r.from === r.to
        ? String.fromCharCode(r.from)
        : `${String.fromCharCode(r.from)}-${String.fromCharCode(r.to)}`,
    )
    .join("")}]`;
  return {
    label,
    matches: negated ? (c) => !inUnion(c) : inUnion,
  };
}

/* ------------------------------------------------------------------------- */
/* Builder                                                                    */
/* ------------------------------------------------------------------------- */

/** An NFA fragment: a start state and a single dangling accept state. */
interface Fragment {
  readonly start: number;
  readonly accept: number;
}

/**
 * Mutable builder accumulating states and transitions during compilation. The
 * builder is internal; consumers receive an immutable {@link NFA} from
 * {@link compileToNFA}.
 */
class NFABuilder {
  private readonly adj: Transition[][] = [];

  /** Allocates a fresh state and returns its id. */
  newState(): number {
    this.adj.push([]);
    return this.adj.length - 1;
  }

  /** Adds an epsilon transition `from → to`. */
  addEpsilon(from: number, to: number): void {
    this.adj[from]!.push({ to });
  }

  /** Adds a consuming symbol transition `from → to` guarded by `matcher`. */
  addSymbol(from: number, to: number, matcher: Matcher): void {
    this.adj[from]!.push({ to, matcher });
  }

  /** Adds a zero-width anchor assertion transition `from → to`. */
  addAssertion(from: number, to: number, assertion: Assertion): void {
    this.adj[from]!.push({ to, assertion });
  }

  get stateCount(): number {
    return this.adj.length;
  }

  /** Compiles an AST node into a fragment, allocating states as needed. */
  build(node: RegexNode): Fragment {
    switch (node.type) {
      case "Empty": {
        const s = this.newState();
        const a = this.newState();
        this.addEpsilon(s, a);
        return { start: s, accept: a };
      }

      case "Literal": {
        const s = this.newState();
        const a = this.newState();
        this.addSymbol(s, a, literalMatcher(node.value));
        return { start: s, accept: a };
      }

      case "AnyChar": {
        const s = this.newState();
        const a = this.newState();
        this.addSymbol(s, a, anyCharMatcher());
        return { start: s, accept: a };
      }

      case "CharClass": {
        const s = this.newState();
        const a = this.newState();
        this.addSymbol(s, a, classMatcher(node.ranges, node.negated));
        return { start: s, accept: a };
      }

      case "Anchor": {
        const s = this.newState();
        const a = this.newState();
        this.addAssertion(s, a, node.kind);
        return { start: s, accept: a };
      }

      case "Group":
        // Groups are purely structural here; compile the child directly.
        return this.build(node.child);

      case "Concat":
        return this.buildConcat(node.parts);

      case "Alternation":
        return this.buildAlternation(node.options);

      case "Quantifier":
        return this.buildQuantifier(node);
    }
  }

  private buildConcat(parts: readonly RegexNode[]): Fragment {
    if (parts.length === 0) {
      return this.build({ type: "Empty" });
    }
    let frag = this.build(parts[0]!);
    const start = frag.start;
    for (let i = 1; i < parts.length; i++) {
      const next = this.build(parts[i]!);
      this.addEpsilon(frag.accept, next.start);
      frag = next;
    }
    return { start, accept: frag.accept };
  }

  private buildAlternation(options: readonly RegexNode[]): Fragment {
    const s = this.newState();
    const a = this.newState();
    for (const opt of options) {
      const frag = this.build(opt);
      this.addEpsilon(s, frag.start);
      this.addEpsilon(frag.accept, a);
    }
    return { start: s, accept: a };
  }

  /**
   * Expands a quantifier into a fragment. The bounded part `{min}` is realised
   * by laying down `min` copies in sequence; the optional/unbounded tail is
   * realised with the Thompson star/optional gadgets.
   */
  private buildQuantifier(node: {
    child: RegexNode;
    min: number;
    max: number | null;
  }): Fragment {
    const { child, min, max } = node;

    // Special-case the pure star/plus/question for compact, idiomatic gadgets.
    if (min === 0 && max === null) return this.buildStar(child);
    if (min === 1 && max === null) return this.buildPlus(child);
    if (min === 0 && max === 1) return this.buildOptional(child);

    // General `{m,n}`: a sequence of `min` mandatory copies, followed by either
    // an unbounded star tail (max === null) or `max - min` optional copies.
    const start = this.newState();
    let tail = start;

    for (let i = 0; i < min; i++) {
      const frag = this.build(child);
      this.addEpsilon(tail, frag.start);
      tail = frag.accept;
    }

    if (max === null) {
      // `{min,}` — attach a star of `child` after the mandatory prefix.
      const star = this.buildStar(child);
      this.addEpsilon(tail, star.start);
      return { start, accept: star.accept };
    }

    // `{min,max}` — append (max - min) optional copies. Each optional copy can
    // be skipped, and skipping must short-circuit to the final accept state.
    const accept = this.newState();
    const optionalCount = max - min;
    for (let i = 0; i < optionalCount; i++) {
      const frag = this.build(child);
      this.addEpsilon(tail, frag.start);
      // Allow skipping this and all remaining optional copies.
      this.addEpsilon(tail, accept);
      tail = frag.accept;
    }
    this.addEpsilon(tail, accept);
    return { start, accept };
  }

  /** Thompson star: `(child)*` — zero or more, with the classic loop gadget. */
  private buildStar(child: RegexNode): Fragment {
    const s = this.newState();
    const a = this.newState();
    const frag = this.build(child);
    this.addEpsilon(s, frag.start); // enter the loop body
    this.addEpsilon(s, a); // or skip entirely (zero repetitions)
    this.addEpsilon(frag.accept, frag.start); // loop back for another rep
    this.addEpsilon(frag.accept, a); // or exit
    return { start: s, accept: a };
  }

  /** Thompson plus: `(child)+` — one or more. */
  private buildPlus(child: RegexNode): Fragment {
    const s = this.newState();
    const a = this.newState();
    const frag = this.build(child);
    this.addEpsilon(s, frag.start); // must enter the body at least once
    this.addEpsilon(frag.accept, frag.start); // loop back
    this.addEpsilon(frag.accept, a); // or exit
    return { start: s, accept: a };
  }

  /** Optional: `(child)?` — zero or one. */
  private buildOptional(child: RegexNode): Fragment {
    const s = this.newState();
    const a = this.newState();
    const frag = this.build(child);
    this.addEpsilon(s, frag.start); // take the body
    this.addEpsilon(s, a); // or skip it
    this.addEpsilon(frag.accept, a);
    return { start: s, accept: a };
  }

  /** Freezes the builder into an immutable {@link NFA}. */
  finish(start: number, accept: number): NFA {
    return {
      stateCount: this.adj.length,
      start,
      accept,
      transitions: this.adj.map((edges) => edges.slice()),
    };
  }
}

/**
 * Compiles an AST into an NFA via Thompson construction.
 *
 * The returned automaton has a single start and single accept state and uses
 * epsilon transitions to wire fragments together.
 */
export function compileToNFA(ast: RegexNode): NFA {
  const builder = new NFABuilder();
  const frag = builder.build(ast);
  return builder.finish(frag.start, frag.accept);
}

/**
 * Renders the NFA as a Graphviz-style adjacency listing. Intended for debugging
 * and test snapshots, not for the matching hot path.
 */
export function nfaToString(nfa: NFA): string {
  const lines: string[] = [
    `NFA: ${nfa.stateCount} states, start=${nfa.start}, accept=${nfa.accept}`,
  ];
  for (let s = 0; s < nfa.stateCount; s++) {
    for (const t of nfa.transitions[s]!) {
      let edge: string;
      if (t.matcher) edge = t.matcher.label;
      else if (t.assertion) edge = t.assertion === "start" ? "^" : "$";
      else edge = "ε";
      lines.push(`  ${s} --${edge}--> ${t.to}`);
    }
  }
  return lines.join("\n");
}

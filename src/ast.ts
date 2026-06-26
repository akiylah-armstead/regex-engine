/**
 * Abstract syntax tree (AST) node definitions for the regex parser.
 *
 * The grammar accepted by {@link ./parser.ts | the parser} produces a tree of
 * these nodes. The tree is then lowered into an NFA by Thompson construction
 * (see {@link ./nfa.ts}).
 *
 * The node hierarchy is intentionally small and closed: every concrete node has
 * a unique string `type` discriminant so that downstream consumers can switch
 * exhaustively over {@link RegexNode}.
 */

/** A single character range used inside a character class, inclusive on both ends. */
export interface CharRange {
  /** Lowest code point of the range (UTF-16 code unit). */
  readonly from: number;
  /** Highest code point of the range (inclusive). */
  readonly to: number;
}

/**
 * Matches the empty string. Produced for empty alternation branches such as the
 * second branch in `a|` and for the body of an empty group `()`.
 */
export interface EmptyNode {
  readonly type: "Empty";
}

/** Matches exactly one literal character. */
export interface LiteralNode {
  readonly type: "Literal";
  /** The UTF-16 code unit to match. */
  readonly value: number;
}

/**
 * Matches any single character. By default this excludes the newline `\n`,
 * matching the conventional behaviour of `.` outside of "dotall" mode.
 */
export interface AnyCharNode {
  readonly type: "AnyChar";
}

/**
 * A character class such as `[a-z0-9_]` or its negation `[^...]`.
 *
 * The class is normalized into a flat list of {@link CharRange} entries; a
 * single literal character `x` is represented as the range `{ from: x, to: x }`.
 * Shorthand classes that appear *inside* a bracketed class (e.g. the `\d` in
 * `[\d.]`) are expanded into their constituent ranges at parse time, so the
 * matcher only ever sees plain ranges.
 */
export interface CharClassNode {
  readonly type: "CharClass";
  /** When true the class matches any character NOT covered by `ranges`. */
  readonly negated: boolean;
  /** Disjoint or overlapping inclusive ranges; membership is the union. */
  readonly ranges: readonly CharRange[];
}

/** Concatenation of two or more sub-expressions, matched left to right. */
export interface ConcatNode {
  readonly type: "Concat";
  readonly parts: readonly RegexNode[];
}

/** Alternation (`|`): matches if any one of the branches matches. */
export interface AlternationNode {
  readonly type: "Alternation";
  readonly options: readonly RegexNode[];
}

/**
 * A quantifier applying a repetition count to a single child expression.
 *
 * `min` is always defined. `max` is `null` to denote "unbounded" (the `*`, `+`,
 * and `{m,}` forms). The classic quantifiers desugar as follows:
 *
 * - `*`     → `{ min: 0, max: null }`
 * - `+`     → `{ min: 1, max: null }`
 * - `?`     → `{ min: 0, max: 1 }`
 * - `{m}`   → `{ min: m, max: m }`
 * - `{m,}`  → `{ min: m, max: null }`
 * - `{m,n}` → `{ min: m, max: n }`
 */
export interface QuantifierNode {
  readonly type: "Quantifier";
  readonly child: RegexNode;
  readonly min: number;
  readonly max: number | null;
}

/**
 * A grouping `( ... )`. This implementation does not yet track capture indices,
 * so a group is purely structural; it exists as a distinct node so that future
 * work (capture groups) has a natural home. See `TASK.md`.
 */
export interface GroupNode {
  readonly type: "Group";
  readonly child: RegexNode;
}

/** An anchor asserting a zero-width position: start `^` or end `$` of input. */
export interface AnchorNode {
  readonly type: "Anchor";
  readonly kind: "start" | "end";
}

/** The closed union of every concrete AST node. */
export type RegexNode =
  | EmptyNode
  | LiteralNode
  | AnyCharNode
  | CharClassNode
  | ConcatNode
  | AlternationNode
  | QuantifierNode
  | GroupNode
  | AnchorNode;

/* ------------------------------------------------------------------------- */
/* Convenience constructors                                                   */
/*                                                                            */
/* These keep the parser readable and guarantee that `readonly` invariants    */
/* are respected at the single point of construction.                         */
/* ------------------------------------------------------------------------- */

export const empty = (): EmptyNode => ({ type: "Empty" });

export const literal = (value: number): LiteralNode => ({
  type: "Literal",
  value,
});

export const anyChar = (): AnyCharNode => ({ type: "AnyChar" });

export const charClass = (
  ranges: readonly CharRange[],
  negated: boolean,
): CharClassNode => ({ type: "CharClass", negated, ranges });

export const concat = (parts: readonly RegexNode[]): RegexNode => {
  if (parts.length === 0) return empty();
  if (parts.length === 1) return parts[0]!;
  return { type: "Concat", parts };
};

export const alternation = (options: readonly RegexNode[]): RegexNode => {
  if (options.length === 1) return options[0]!;
  return { type: "Alternation", options };
};

export const quantifier = (
  child: RegexNode,
  min: number,
  max: number | null,
): QuantifierNode => ({ type: "Quantifier", child, min, max });

export const group = (child: RegexNode): GroupNode => ({
  type: "Group",
  child,
});

export const anchor = (kind: "start" | "end"): AnchorNode => ({
  type: "Anchor",
  kind,
});

/**
 * Pretty-prints an AST node into an S-expression-like string. Used by tests and
 * for debugging; not part of the matching hot path.
 */
export function astToString(node: RegexNode): string {
  switch (node.type) {
    case "Empty":
      return "ε";
    case "Literal":
      return `'${String.fromCharCode(node.value)}'`;
    case "AnyChar":
      return ".";
    case "CharClass": {
      const body = node.ranges
        .map((r) =>
          r.from === r.to
            ? String.fromCharCode(r.from)
            : `${String.fromCharCode(r.from)}-${String.fromCharCode(r.to)}`,
        )
        .join("");
      return `[${node.negated ? "^" : ""}${body}]`;
    }
    case "Concat":
      return `(concat ${node.parts.map(astToString).join(" ")})`;
    case "Alternation":
      return `(alt ${node.options.map(astToString).join(" ")})`;
    case "Quantifier":
      return `(rep[${node.min},${node.max ?? "∞"}] ${astToString(node.child)})`;
    case "Group":
      return `(group ${astToString(node.child)})`;
    case "Anchor":
      return node.kind === "start" ? "^" : "$";
  }
}

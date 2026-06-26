/**
 * Recursive-descent parser turning a regex pattern string into a {@link RegexNode}
 * AST.
 *
 * Grammar (in order of increasing precedence):
 *
 * ```
 *   alternation := concat ('|' concat)*
 *   concat      := quantified*
 *   quantified  := atom quantifier?
 *   quantifier  := '*' | '+' | '?' | '{' bound '}'
 *   bound       := INT | INT ',' | INT ',' INT | ',' INT
 *   atom        := group | charclass | dot | anchor | shorthand | escaped | literal
 *   group       := '(' alternation ')'
 *   charclass   := '[' '^'? classItem+ ']'
 * ```
 *
 * The parser deliberately mirrors that grammar one function per production, so
 * the precedence of `|`, concatenation, and quantifiers falls out of the call
 * structure rather than an explicit precedence table.
 */

import {
  type CharRange,
  type RegexNode,
  alternation,
  anchor,
  anyChar,
  charClass,
  concat,
  empty,
  group,
  literal,
  quantifier,
} from "./ast.js";
import { RegexSyntaxError } from "./errors.js";

/** Maximum repetition count accepted in a `{m,n}` bound, to bound NFA size. */
const MAX_REPEAT = 1000;

/**
 * Predefined range sets for the shorthand classes. Returned as fresh arrays so
 * callers may not mutate shared state.
 */
const DIGIT_RANGES: readonly CharRange[] = [{ from: 0x30, to: 0x39 }]; // 0-9
const WORD_RANGES: readonly CharRange[] = [
  { from: 0x30, to: 0x39 }, // 0-9
  { from: 0x41, to: 0x5a }, // A-Z
  { from: 0x61, to: 0x7a }, // a-z
  { from: 0x5f, to: 0x5f }, // _
];
const SPACE_RANGES: readonly CharRange[] = [
  { from: 0x20, to: 0x20 }, // space
  { from: 0x09, to: 0x0d }, // \t \n \v \f \r (0x09..0x0d)
];

/** Maps a simple escape letter to the single control/whitespace code point. */
const SIMPLE_ESCAPES: Readonly<Record<string, number>> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  f: 0x0c,
  v: 0x0b,
  "0": 0x00,
};

class Parser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  /** Entry point: parse the whole pattern and ensure it is fully consumed. */
  parse(): RegexNode {
    const node = this.parseAlternation();
    if (!this.eof()) {
      // The only way to reach here with input remaining is a stray ')'.
      throw this.error(`Unexpected '${this.peek()}'`);
    }
    return node;
  }

  /* --------------------------------------------------------------------- */
  /* Productions                                                            */
  /* --------------------------------------------------------------------- */

  private parseAlternation(): RegexNode {
    const options: RegexNode[] = [this.parseConcat()];
    while (this.peek() === "|") {
      this.advance(); // consume '|'
      options.push(this.parseConcat());
    }
    return alternation(options);
  }

  private parseConcat(): RegexNode {
    const parts: RegexNode[] = [];
    while (!this.eof() && this.peek() !== "|" && this.peek() !== ")") {
      parts.push(this.parseQuantified());
    }
    return concat(parts);
  }

  private parseQuantified(): RegexNode {
    const atom = this.parseAtom();
    const q = this.peek();

    if (q === "*") {
      this.advance();
      return quantifier(atom, 0, null);
    }
    if (q === "+") {
      this.advance();
      return quantifier(atom, 1, null);
    }
    if (q === "?") {
      this.advance();
      return quantifier(atom, 0, 1);
    }
    if (q === "{") {
      const bound = this.tryParseBound();
      if (bound) {
        return quantifier(atom, bound.min, bound.max);
      }
      // A '{' that is not a valid bound is treated as a literal brace; fall
      // through and return the atom, leaving '{' to be read as a literal next.
    }
    return atom;
  }

  /**
   * Attempts to parse a `{m}`, `{m,}`, `{m,n}`, or `{,n}` bound starting at the
   * current `{`. Returns `null` (without consuming input) if the text after `{`
   * is not a well-formed bound, so the brace can be reinterpreted as a literal.
   */
  private tryParseBound(): { min: number; max: number | null } | null {
    const start = this.pos;
    this.advance(); // consume '{'

    const minDigits = this.readDigits();
    let min: number;
    let max: number | null;

    if (this.peek() === ",") {
      this.advance(); // consume ','
      const maxDigits = this.readDigits();
      min = minDigits === "" ? 0 : Number(minDigits);
      max = maxDigits === "" ? null : Number(maxDigits);
    } else {
      // No comma: must be exactly `{m}`.
      if (minDigits === "") {
        this.pos = start;
        return null;
      }
      min = Number(minDigits);
      max = min;
    }

    if (this.peek() !== "}") {
      // Not a valid bound after all; rewind and treat '{' as a literal.
      this.pos = start;
      return null;
    }
    this.advance(); // consume '}'

    if (minDigits === "" && max === null) {
      // `{,}` and `{}` are not meaningful bounds.
      this.pos = start;
      return null;
    }
    if (max !== null && max < min) {
      throw new RegexSyntaxError(
        `Quantifier range out of order: {${min},${max}}`,
        this.src,
        start,
      );
    }
    if (min > MAX_REPEAT || (max !== null && max > MAX_REPEAT)) {
      throw new RegexSyntaxError(
        `Quantifier bound exceeds maximum of ${MAX_REPEAT}`,
        this.src,
        start,
      );
    }
    return { min, max };
  }

  private parseAtom(): RegexNode {
    const c = this.peek();

    if (c === "(") {
      this.advance();
      const inner =
        this.peek() === ")" ? empty() : this.parseAlternation();
      if (this.peek() !== ")") {
        throw this.error("Unterminated group: expected ')'");
      }
      this.advance(); // consume ')'
      return group(inner);
    }

    if (c === "[") {
      return this.parseCharClass();
    }

    if (c === ".") {
      this.advance();
      return anyChar();
    }

    if (c === "^") {
      this.advance();
      return anchor("start");
    }

    if (c === "$") {
      this.advance();
      return anchor("end");
    }

    if (c === "\\") {
      return this.parseEscape();
    }

    if (c === "*" || c === "+" || c === "?") {
      throw this.error(`Dangling quantifier '${c}': nothing to repeat`);
    }

    if (c === ")") {
      throw this.error("Unmatched ')'");
    }

    if (c === undefined) {
      throw this.error("Unexpected end of pattern");
    }

    // Ordinary literal character (including '{' that was not a valid bound).
    this.advance();
    return literal(c.charCodeAt(0));
  }

  /**
   * Parses an escape sequence at the top level (outside a character class).
   * Handles shorthand classes (`\d \D \w \W \s \S`), control escapes (`\n`,
   * `\t`, ...), and escaped metacharacters (`\.`, `\*`, `\\`, ...).
   */
  private parseEscape(): RegexNode {
    this.advance(); // consume '\'
    const e = this.peek();
    if (e === undefined) {
      throw this.error("Trailing backslash");
    }
    this.advance(); // consume the escaped character

    switch (e) {
      case "d":
        return charClass(DIGIT_RANGES, false);
      case "D":
        return charClass(DIGIT_RANGES, true);
      case "w":
        return charClass(WORD_RANGES, false);
      case "W":
        return charClass(WORD_RANGES, true);
      case "s":
        return charClass(SPACE_RANGES, false);
      case "S":
        return charClass(SPACE_RANGES, true);
      default: {
        const simple = SIMPLE_ESCAPES[e];
        if (simple !== undefined) {
          return literal(simple);
        }
        // Any other escaped character is a literal of that character. This
        // covers metacharacters like \. \* \( \[ \\ \| and also plain letters.
        return literal(e.charCodeAt(0));
      }
    }
  }

  /**
   * Parses a bracketed character class `[...]` or `[^...]`. Inside the class,
   * the only metacharacters are `]` (close, unless first), `-` (range, unless
   * at an edge), and `\` (escape). Shorthand classes are expanded inline.
   */
  private parseCharClass(): RegexNode {
    const open = this.pos;
    this.advance(); // consume '['

    let negated = false;
    if (this.peek() === "^") {
      negated = true;
      this.advance();
    }

    const ranges: CharRange[] = [];

    // A leading ']' is treated as a literal ']' rather than closing the class.
    let first = true;

    while (true) {
      const c = this.peek();
      if (c === undefined) {
        throw new RegexSyntaxError(
          "Unterminated character class: expected ']'",
          this.src,
          open,
        );
      }
      if (c === "]" && !first) {
        this.advance(); // consume closing ']'
        break;
      }
      first = false;

      // Read one class item, which is either a shorthand class (expands to
      // several ranges) or a single code point that may begin a range.
      const item = this.readClassItem();
      if (item.kind === "ranges") {
        ranges.push(...item.ranges);
        continue;
      }

      const lo = item.code;
      // Look for a range `a-b`. A '-' that is immediately followed by ']' is a
      // literal '-' (handled by treating it as a normal item next iteration).
      if (this.peek() === "-" && this.peekAt(1) !== "]" && this.peekAt(1) !== undefined) {
        this.advance(); // consume '-'
        const hiItem = this.readClassItem();
        if (hiItem.kind === "ranges") {
          // e.g. `[a-\d]` is not meaningful; treat '-' as literal and re-add.
          ranges.push({ from: lo, to: lo });
          ranges.push({ from: 0x2d, to: 0x2d }); // '-'
          ranges.push(...hiItem.ranges);
          continue;
        }
        const hi = hiItem.code;
        if (hi < lo) {
          throw new RegexSyntaxError(
            `Character class range out of order: ${String.fromCharCode(
              lo,
            )}-${String.fromCharCode(hi)}`,
            this.src,
            open,
          );
        }
        ranges.push({ from: lo, to: hi });
      } else {
        ranges.push({ from: lo, to: lo });
      }
    }

    if (ranges.length === 0) {
      // `[]` (or `[^]`) matches nothing / everything respectively, but an empty
      // positive class can never match, which is almost always a mistake.
      throw new RegexSyntaxError(
        "Empty character class",
        this.src,
        open,
      );
    }

    return charClass(ranges, negated);
  }

  /**
   * Reads one item inside a character class: either an escaped shorthand
   * (returning multiple ranges) or a single code point (possibly via a control
   * escape such as `\n`).
   */
  private readClassItem():
    | { kind: "code"; code: number }
    | { kind: "ranges"; ranges: readonly CharRange[] } {
    const c = this.peek()!;
    if (c !== "\\") {
      this.advance();
      return { kind: "code", code: c.charCodeAt(0) };
    }

    // Escape inside a class.
    this.advance(); // consume '\'
    const e = this.peek();
    if (e === undefined) {
      throw this.error("Trailing backslash in character class");
    }
    this.advance();

    switch (e) {
      case "d":
        return { kind: "ranges", ranges: DIGIT_RANGES };
      case "w":
        return { kind: "ranges", ranges: WORD_RANGES };
      case "s":
        return { kind: "ranges", ranges: SPACE_RANGES };
      // Negated shorthands inside a class are uncommon and ambiguous; we treat
      // \D \W \S as their letter literals would be surprising, so reject them.
      case "D":
      case "W":
      case "S":
        throw this.error(
          `Negated shorthand \\${e} is not supported inside a character class`,
        );
      default: {
        const simple = SIMPLE_ESCAPES[e];
        if (simple !== undefined) {
          return { kind: "code", code: simple };
        }
        return { kind: "code", code: e.charCodeAt(0) };
      }
    }
  }

  /* --------------------------------------------------------------------- */
  /* Low-level scanning helpers                                             */
  /* --------------------------------------------------------------------- */

  private readDigits(): string {
    let out = "";
    while (true) {
      const c = this.peek();
      if (c !== undefined && c >= "0" && c <= "9") {
        out += c;
        this.advance();
      } else {
        break;
      }
    }
    return out;
  }

  private peek(): string | undefined {
    return this.pos < this.src.length ? this.src[this.pos] : undefined;
  }

  private peekAt(offset: number): string | undefined {
    const i = this.pos + offset;
    return i < this.src.length ? this.src[i] : undefined;
  }

  private advance(): void {
    this.pos++;
  }

  private eof(): boolean {
    return this.pos >= this.src.length;
  }

  private error(message: string): RegexSyntaxError {
    return new RegexSyntaxError(message, this.src, this.pos);
  }
}

/**
 * Parses a regex pattern into an AST.
 *
 * @throws {RegexSyntaxError} if the pattern is malformed.
 */
export function parse(pattern: string): RegexNode {
  return new Parser(pattern).parse();
}

/**
 * Error types raised by the engine. Keeping a dedicated class makes it easy for
 * callers to distinguish a malformed pattern from an unexpected internal fault.
 */

/**
 * Thrown when a pattern cannot be parsed. Carries the zero-based index into the
 * source pattern at which the problem was detected so that callers can render a
 * caret diagnostic.
 */
export class RegexSyntaxError extends Error {
  /** Zero-based offset into the pattern where parsing failed. */
  readonly index: number;
  /** The pattern that failed to parse. */
  readonly pattern: string;

  constructor(message: string, pattern: string, index: number) {
    super(`${message} (at index ${index})`);
    this.name = "RegexSyntaxError";
    this.index = index;
    this.pattern = pattern;
  }

  /**
   * Renders a two-line diagnostic: the pattern followed by a caret pointing at
   * {@link index}. Useful in test output and CLI tooling.
   */
  annotate(): string {
    const caret = " ".repeat(Math.max(0, this.index)) + "^";
    return `${this.pattern}\n${caret}\n${this.message}`;
  }
}

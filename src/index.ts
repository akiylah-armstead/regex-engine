/**
 * regex-engine — a from-scratch regular-expression engine.
 *
 * Pipeline: pattern → parser (AST) → Thompson NFA → subset-construction DFA →
 * linear-time matcher. The host language's `RegExp` is never used.
 *
 * @example
 * ```ts
 * import { compile } from "regex-engine";
 *
 * const re = compile("\\d{3}-\\d{4}");
 * re.test("call 555-1234 now");        // true
 * re.match("call 555-1234 now");       // { match: "555-1234", index: 5, end: 13 }
 * re.findAll("a1b22c333");             // [] (no 3-4 digit groups)
 * ```
 *
 * @packageDocumentation
 */

import { Regex } from "./engine.js";

export {
  Regex,
  compile,
  type MatchResult,
  type RegexOptions,
} from "./engine.js";

export { parse } from "./parser.js";
export { RegexSyntaxError } from "./errors.js";

export {
  type RegexNode,
  type CharRange,
  astToString,
} from "./ast.js";

export {
  type NFA,
  type Transition,
  type Matcher,
  compileToNFA,
  nfaToString,
} from "./nfa.js";

export {
  type DFA,
  compileToDFA,
  minimizeDFA,
  runDFALongest,
  dfaAccepts,
} from "./dfa.js";

export { simulateLongestAt, simulateFull } from "./simulate.js";

/**
 * One-shot helper: test whether `pattern` matches anywhere in `input` without
 * keeping a compiled instance around. Prefer {@link compile} when matching the
 * same pattern repeatedly.
 */
export function test(pattern: string, input: string): boolean {
  return new Regex(pattern).test(input);
}

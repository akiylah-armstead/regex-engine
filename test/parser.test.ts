import { describe, expect, it } from "vitest";
import { astToString, parse } from "../src/index.js";
import { RegexSyntaxError } from "../src/index.js";

/**
 * Parser tests: assert the AST shape (via the S-expression pretty-printer) for a
 * spread of constructs, plus error handling for malformed patterns.
 */
describe("parser", () => {
  const cases: Array<[string, string]> = [
    ["a", "'a'"],
    ["ab", "(concat 'a' 'b')"],
    ["a|b", "(alt 'a' 'b')"],
    ["a|b|c", "(alt 'a' 'b' 'c')"],
    ["a*", "(rep[0,∞] 'a')"],
    ["a+", "(rep[1,∞] 'a')"],
    ["a?", "(rep[0,1] 'a')"],
    ["a{3}", "(rep[3,3] 'a')"],
    ["a{2,}", "(rep[2,∞] 'a')"],
    ["a{2,4}", "(rep[2,4] 'a')"],
    [".", "."],
    ["^a$", "(concat ^ 'a' $)"],
    ["(ab)", "(group (concat 'a' 'b'))"],
    ["(a|b)c", "(concat (group (alt 'a' 'b')) 'c')"],
    ["[abc]", "[abc]"],
    ["[a-z]", "[a-z]"],
    ["[^0-9]", "[^0-9]"],
    ["\\d", "[0-9]"],
    ["\\w", "[0-9A-Za-z_]"],
    ["\\.", "'.'"],
    ["a\\*", "(concat 'a' '*')"],
  ];

  for (const [pattern, expected] of cases) {
    it(`parses ${JSON.stringify(pattern)} to ${expected}`, () => {
      expect(astToString(parse(pattern))).toBe(expected);
    });
  }

  it("treats a non-bound brace as a literal", () => {
    // `a{` is not a valid quantifier and should be two literals.
    expect(astToString(parse("a{"))).toBe("(concat 'a' '{')");
  });

  it("precedence: alternation binds looser than concatenation", () => {
    expect(astToString(parse("ab|cd"))).toBe(
      "(alt (concat 'a' 'b') (concat 'c' 'd'))",
    );
  });

  it("precedence: quantifier binds tighter than concatenation", () => {
    expect(astToString(parse("ab*"))).toBe("(concat 'a' (rep[0,∞] 'b'))");
  });

  it("parses an empty alternation branch as ε", () => {
    expect(astToString(parse("a|"))).toBe("(alt 'a' ε)");
  });

  it("parses an empty group as ε", () => {
    expect(astToString(parse("()"))).toBe("(group ε)");
  });

  describe("errors", () => {
    const errorCases: string[] = [
      "(", // unterminated group
      ")", // unmatched close
      "[abc", // unterminated class
      "*", // dangling quantifier
      "a{2,1}", // out-of-order bound
      "[z-a]", // out-of-order class range
      "\\", // trailing backslash
      "[]", // empty class
    ];
    for (const pattern of errorCases) {
      it(`rejects ${JSON.stringify(pattern)}`, () => {
        expect(() => parse(pattern)).toThrow(RegexSyntaxError);
      });
    }

    it("reports the failing index", () => {
      try {
        parse("ab)c");
        expect.unreachable("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(RegexSyntaxError);
        expect((err as RegexSyntaxError).index).toBe(2);
      }
    });
  });
});

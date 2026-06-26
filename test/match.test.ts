import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/**
 * The master match table. Each row is `[pattern, input, shouldMatchAnywhere]`.
 *
 * Every row is checked twice: once with the default engine (DFA where possible)
 * and once with `forceNFA: true`, ensuring the two engines agree on every case.
 */
type Row = [pattern: string, input: string, expected: boolean];

const TABLE: Row[] = [
  // --- Literals & concatenation ---------------------------------------
  ["abc", "abc", true],
  ["abc", "xabcx", true], // unanchored: matches substring
  ["abc", "ab", false],
  ["", "", true],
  ["", "anything", true], // empty pattern matches empty prefix everywhere

  // --- Alternation -----------------------------------------------------
  ["cat|dog", "dog", true],
  ["cat|dog", "cat", true],
  ["cat|dog", "bird", false],
  ["a|b|c|d", "c", true],
  ["gr(a|e)y", "gray", true],
  ["gr(a|e)y", "grey", true],
  ["gr(a|e)y", "groy", false],

  // --- Star / plus / question -----------------------------------------
  ["a*", "", true],
  ["a*b", "aaab", true],
  ["a*b", "b", true],
  ["a+b", "b", false],
  ["a+b", "ab", true],
  ["colou?r", "color", true],
  ["colou?r", "colour", true],
  ["colou?r", "colouur", false],
  ["ab*c", "ac", true],
  ["ab*c", "abbbc", true],

  // --- Bounded quantifiers --------------------------------------------
  ["a{3}", "aaa", true],
  ["a{3}", "aa", false],
  ["a{2,4}", "aa", true],
  ["a{2,4}", "aaaa", true],
  ["a{2,4}", "aaaaa", true], // unanchored: "aaaa" matches inside "aaaaa"
  ["^a{2,4}$", "aaaaa", false], // anchored: too many
  ["a{2,}", "aaaaaa", true],
  ["a{0,2}", "", true],

  // --- Character classes ----------------------------------------------
  ["[abc]+", "cabba", true],
  ["[a-z]+", "hello", true],
  ["[A-Za-z0-9_]+", "var_1", true],
  ["[^0-9]+", "abc", true],
  ["[^0-9]+", "123", false],
  ["[-+]?[0-9]+", "-42", true],
  ["[-+]?[0-9]+", "+7", true],
  ["[-+]?[0-9]+", "7", true],

  // --- Shorthand classes ----------------------------------------------
  ["\\d+", "12345", true],
  ["\\d+", "abc", false],
  ["\\w+", "snake_case99", true],
  ["\\s", " ", true],
  ["\\s", "x", false],
  ["\\D+", "abc", true],
  ["\\D+", "123", false],
  ["\\d{3}-\\d{4}", "555-1234", true],
  ["\\d{3}-\\d{4}", "55-1234", false],

  // --- Dot -------------------------------------------------------------
  ["a.c", "abc", true],
  ["a.c", "a-c", true],
  ["a.c", "a\nc", false], // dot excludes newline by default
  ["...", "xyz", true],
  ["...", "xy", false],

  // --- Anchors ---------------------------------------------------------
  ["^abc", "abc", true],
  ["^abc", "xabc", false],
  ["abc$", "xabc", true],
  ["abc$", "abcx", false],
  ["^abc$", "abc", true],
  ["^abc$", " abc", false],
  ["^$", "", true],
  ["^$", "x", false],
  ["^a*$", "aaaa", true],
  ["^a*$", "aaab", false],

  // --- Nested quantifiers & groups ------------------------------------
  ["(ab)+", "ababab", true],
  ["(ab)+", "aba", true], // unanchored: matches the leading "ab"
  ["^(ab)+$", "aba", false], // anchored: trailing "a" breaks the full match
  ["(a+)+", "aaaa", true],
  ["(a|b)*c", "ababc", true],
  ["(a|b)*c", "ababd", false],
  ["((a|b)c)+", "acbcac", true],
  ["(ab|cd)*", "abcdab", true],
  ["a(bc)*d", "ad", true],
  ["a(bc)*d", "abcbcd", true],

  // --- Escapes ---------------------------------------------------------
  ["a\\.b", "a.b", true],
  ["a\\.b", "axb", false],
  ["\\(\\)", "()", true],
  ["1\\+1", "1+1", true],
  ["a\\\\b", "a\\b", true],

  // --- Realistic-ish patterns -----------------------------------------
  ["^[a-z][a-z0-9_]*$", "valid_name1", true],
  ["^[a-z][a-z0-9_]*$", "1bad", false],
  ["^\\d{4}-\\d{2}-\\d{2}$", "2026-06-25", true],
  ["^\\d{4}-\\d{2}-\\d{2}$", "26-6-5", false],
  ["[a-z]+@[a-z]+\\.[a-z]+", "user@example.com", true],
];

describe("match table — default engine vs forced NFA agree", () => {
  for (const [pattern, input, expected] of TABLE) {
    it(`/${pattern}/ on ${JSON.stringify(input)} → ${expected}`, () => {
      const dfaEngine = compile(pattern);
      const nfaEngine = compile(pattern, { forceNFA: true });
      expect(dfaEngine.test(input)).toBe(expected);
      expect(nfaEngine.test(input)).toBe(expected);
    });
  }
});

describe("match() leftmost-longest semantics", () => {
  it("finds the leftmost match", () => {
    const re = compile("\\d+");
    expect(re.match("abc123def456")).toEqual({
      match: "123",
      index: 3,
      end: 6,
    });
  });

  it("is greedy (longest) at the leftmost start", () => {
    const re = compile("a+");
    expect(re.match("baaab")).toEqual({ match: "aaa", index: 1, end: 4 });
  });

  it("returns null when there is no match", () => {
    expect(compile("xyz").match("abc")).toBeNull();
  });

  it("matches the empty string for a*", () => {
    const re = compile("a*");
    expect(re.match("bbb")).toEqual({ match: "", index: 0, end: 0 });
  });

  it("respects the `from` offset", () => {
    const re = compile("a");
    expect(re.match("aXa", 1)).toEqual({ match: "a", index: 2, end: 3 });
  });
});

describe("findAll()", () => {
  it("finds all non-overlapping matches", () => {
    const re = compile("\\d+");
    expect(re.findAll("a12b345c6")).toEqual([
      { match: "12", index: 1, end: 3 },
      { match: "345", index: 4, end: 7 },
      { match: "6", index: 8, end: 9 },
    ]);
  });

  it("makes progress on empty matches", () => {
    const re = compile("a*");
    const all = re.findAll("aba");
    // "aa-style" greedy: 'a' at 0, empty at 1 (before 'b'), 'a' at 2, empty at 3.
    expect(all.map((m) => `${m.index}:${m.match}`)).toEqual([
      "0:a",
      "1:",
      "2:a",
      "3:",
    ]);
  });

  it("returns an empty array when nothing matches", () => {
    expect(compile("z").findAll("abc")).toEqual([]);
  });

  it("extracts words", () => {
    const re = compile("[a-z]+");
    expect(re.findAll("the quick brown fox").map((m) => m.match)).toEqual([
      "the",
      "quick",
      "brown",
      "fox",
    ]);
  });
});

describe("engine selection", () => {
  it("uses a DFA for anchor-free patterns", () => {
    expect(compile("[a-z]+").usesDFA).toBe(true);
  });

  it("falls back to NFA simulation for anchored patterns", () => {
    expect(compile("^abc$").usesDFA).toBe(false);
  });
});

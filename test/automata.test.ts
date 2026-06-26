import { describe, expect, it } from "vitest";
import {
  compileToDFA,
  compileToNFA,
  dfaAccepts,
  minimizeDFA,
  parse,
  simulateFull,
} from "../src/index.js";

/**
 * Construction tests: verify the NFA and DFA are well-formed and that both
 * recognise the expected language. These exercise the intermediate
 * representations directly rather than through the high-level engine.
 */
describe("NFA construction (Thompson)", () => {
  it("produces a single start and accept state", () => {
    const nfa = compileToNFA(parse("a|b"));
    expect(nfa.start).toBeTypeOf("number");
    expect(nfa.accept).toBeTypeOf("number");
    expect(nfa.start).not.toBe(nfa.accept);
    expect(nfa.stateCount).toBeGreaterThan(0);
  });

  it("simulates a literal concatenation", () => {
    const nfa = compileToNFA(parse("abc"));
    expect(simulateFull(nfa, "abc")).toBe(true);
    expect(simulateFull(nfa, "ab")).toBe(false);
    expect(simulateFull(nfa, "abcd")).toBe(false);
  });

  it("simulates a star", () => {
    const nfa = compileToNFA(parse("a*"));
    expect(simulateFull(nfa, "")).toBe(true);
    expect(simulateFull(nfa, "aaaa")).toBe(true);
    expect(simulateFull(nfa, "aaab")).toBe(false);
  });

  it("simulates bounded repetition {2,3}", () => {
    const nfa = compileToNFA(parse("a{2,3}"));
    expect(simulateFull(nfa, "a")).toBe(false);
    expect(simulateFull(nfa, "aa")).toBe(true);
    expect(simulateFull(nfa, "aaa")).toBe(true);
    expect(simulateFull(nfa, "aaaa")).toBe(false);
  });

  it("state count grows roughly linearly with pattern size", () => {
    const small = compileToNFA(parse("abcde"));
    const big = compileToNFA(parse("abcdeabcdeabcde"));
    expect(big.stateCount).toBeGreaterThan(small.stateCount);
    // No exponential blowup: 3x the literals should be well under 10x states.
    expect(big.stateCount).toBeLessThan(small.stateCount * 10);
  });
});

describe("DFA construction (subset construction)", () => {
  it("recognises the same language as the NFA for an anchor-free pattern", () => {
    const dfa = compileToDFA(compileToNFA(parse("(ab)+")));
    expect(dfaAccepts(dfa, "ab")).toBe(true);
    expect(dfaAccepts(dfa, "abab")).toBe(true);
    expect(dfaAccepts(dfa, "aba")).toBe(false);
    expect(dfaAccepts(dfa, "")).toBe(false);
  });

  it("handles character classes via alphabet partitioning", () => {
    const dfa = compileToDFA(compileToNFA(parse("[a-z]+")));
    expect(dfaAccepts(dfa, "hello")).toBe(true);
    expect(dfaAccepts(dfa, "Hello")).toBe(false);
    expect(dfaAccepts(dfa, "")).toBe(false);
  });

  it("throws for anchored patterns (documented limitation)", () => {
    const nfa = compileToNFA(parse("^a$"));
    expect(() => compileToDFA(nfa)).toThrow(/anchor/i);
  });
});

describe("DFA minimization (Hopcroft)", () => {
  it("never increases the state count", () => {
    for (const pattern of ["a*", "(ab)+", "[a-z]+", "a|b|c|d", "abc"]) {
      const raw = compileToDFA(compileToNFA(parse(pattern)));
      const min = minimizeDFA(raw);
      expect(min.stateCount).toBeLessThanOrEqual(raw.stateCount);
    }
  });

  it("preserves the recognised language", () => {
    const pattern = "(a|b)*abb";
    const raw = compileToDFA(compileToNFA(parse(pattern)));
    const min = minimizeDFA(raw);
    const samples = ["abb", "aabb", "babb", "ababb", "ab", "", "abba"];
    for (const s of samples) {
      expect(dfaAccepts(min, s)).toBe(dfaAccepts(raw, s));
    }
  });

  it("collapses redundant states for a*", () => {
    // The minimal DFA for `a*` needs just one state (start = accept, self-loop).
    const min = minimizeDFA(compileToDFA(compileToNFA(parse("a*"))));
    expect(min.stateCount).toBe(1);
    expect(dfaAccepts(min, "")).toBe(true);
    expect(dfaAccepts(min, "aaaa")).toBe(true);
    expect(dfaAccepts(min, "b")).toBe(false);
  });
});

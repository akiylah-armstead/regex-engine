import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/**
 * Linear-time / no-catastrophic-backtracking stress tests.
 *
 * The pattern `(a+)+$` (or `(a*)*b`) is the canonical trigger for catastrophic
 * backtracking in naive backtracking engines: against a long run of `a`s with a
 * mismatching tail, a backtracker explores exponentially many ways to partition
 * the input among the nested quantifiers. Our Thompson/DFA engine never
 * backtracks, so its running time is linear in the input length.
 *
 * We assert two things:
 *  1. Correctness — the match result is what a correct engine produces.
 *  2. Scaling — doubling the input length does not blow up the running time
 *     (we use a generous multiplier so the test is robust to CI noise, while
 *     still being far below the exponential explosion a backtracker shows).
 */

/** Times a thunk in milliseconds using a high-resolution clock. */
function timeMs(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

describe("linear-time matching (no catastrophic backtracking)", () => {
  it("handles the classic (a+)+ evil pattern on a long mismatching input", () => {
    const re = compile("(a+)+$", { forceNFA: true });
    // 50 'a's followed by '!' — a backtracker would try ~2^50 partitions.
    const input = "a".repeat(50) + "!";
    const t = timeMs(() => {
      expect(re.test(input)).toBe(false);
    });
    // Should complete in well under a second; a backtracker would not finish.
    expect(t).toBeLessThan(1000);
  });

  it("handles (a*)*c which also defeats naive backtracking", () => {
    const re = compile("(a*)*c");
    const input = "a".repeat(40) + "b";
    const t = timeMs(() => {
      expect(re.test(input)).toBe(false);
    });
    expect(t).toBeLessThan(1000);
  });

  it("scales roughly linearly, not exponentially, with input length", () => {
    const re = compile("(a+)+$", { forceNFA: true });

    const measure = (n: number): number => {
      const input = "a".repeat(n) + "!";
      // Average a few runs to reduce noise.
      let total = 0;
      const reps = 5;
      for (let i = 0; i < reps; i++) {
        total += timeMs(() => re.test(input));
      }
      return total / reps;
    };

    // Warm up the JIT so the first measurement is not penalised.
    measure(100);

    const t1 = measure(1000);
    const t2 = measure(2000);

    // Linear behaviour: doubling n should roughly double the time. We allow a
    // very loose factor of 8 to absorb constant overheads, GC, and CI jitter —
    // an exponential engine would be many orders of magnitude over this.
    // Guard against division by ~0 on extremely fast machines.
    const ratio = t2 / Math.max(t1, 0.05);
    expect(ratio).toBeLessThan(8);
  });

  it("matches very long inputs that DO match in linear time", () => {
    const re = compile("a*");
    const input = "a".repeat(100_000);
    const t = timeMs(() => {
      const m = re.match(input);
      expect(m?.match.length).toBe(100_000);
    });
    expect(t).toBeLessThan(1000);
  });

  it("a long alternation chain stays fast", () => {
    // Pattern with 100 alternatives; matching the last one must not be slow.
    const alts = Array.from({ length: 100 }, (_, i) => `opt${i}`).join("|");
    const re = compile(`(${alts})+`);
    const input = "opt99".repeat(500);
    const t = timeMs(() => {
      expect(re.test(input)).toBe(true);
    });
    expect(t).toBeLessThan(1000);
  });
});

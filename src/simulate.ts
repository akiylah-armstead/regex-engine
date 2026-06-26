/**
 * Linear-time NFA simulation (Thompson's algorithm, as popularised by Russ Cox).
 *
 * Rather than backtracking, the simulator advances a *set* of active NFA states
 * in lockstep through the input, one character at a time. Because there are at
 * most `stateCount` active states and we never revisit a (state, position)
 * pair, matching runs in `O(stateCount * inputLength)` time — linear in the
 * input — with no possibility of catastrophic backtracking.
 *
 * This module supports anchors (`^`, `$`), which the DFA path does not, by
 * resolving zero-width assertions against the current cursor position during
 * epsilon expansion.
 */

import type { Assertion, NFA } from "./nfa.js";

/**
 * Context describing the cursor position used to evaluate zero-width anchor
 * assertions during epsilon expansion.
 */
interface PositionContext {
  /** Current index into the input. */
  readonly pos: number;
  /** Total length of the input string. */
  readonly length: number;
  /**
   * The index at which this overall match attempt began. `^` matches only when
   * the cursor is at absolute position 0 (start of input). `$` matches at the
   * end of input. We use absolute positions because the engine implements `^`
   * and `$` as input anchors, not multiline line anchors.
   */
}

/** Evaluates whether an anchor assertion holds at the given position. */
function assertionHolds(assertion: Assertion, ctx: PositionContext): boolean {
  switch (assertion) {
    case "start":
      return ctx.pos === 0;
    case "end":
      return ctx.pos === ctx.length;
  }
}

/**
 * A reusable add-state worklist that performs epsilon expansion (including
 * anchor assertions) while avoiding duplicate work via a generation-stamped
 * visited array. Keeping the arrays on the instance avoids reallocating them for
 * every character of the input.
 */
class StateSet {
  private readonly nfa: NFA;
  /** `seen[s]` equals `generation` when state `s` is in the current set. */
  private readonly seen: Int32Array;
  /** Dense list of member state ids, for fast iteration. */
  members: number[] = [];
  private generation = 0;

  constructor(nfa: NFA) {
    this.nfa = nfa;
    this.seen = new Int32Array(nfa.stateCount).fill(-1);
  }

  /** Clears the set for a new step at cursor position `pos`. */
  reset(): void {
    this.generation++;
    this.members = [];
  }

  /** True if the accept state is currently a member. */
  hasAccept(): boolean {
    return this.contains(this.nfa.accept);
  }

  contains(state: number): boolean {
    return this.seen[state] === this.generation;
  }

  /**
   * Adds `state` and recursively follows epsilon and (satisfied) anchor
   * transitions, building the full epsilon-closure at position `ctx.pos`.
   */
  add(state: number, ctx: PositionContext): void {
    if (this.seen[state] === this.generation) return;
    this.seen[state] = this.generation;
    this.members.push(state);
    for (const t of this.nfa.transitions[state]!) {
      if (t.matcher !== undefined) continue; // consuming edge, not part of closure
      if (t.assertion !== undefined) {
        if (assertionHolds(t.assertion, ctx)) this.add(t.to, ctx);
      } else {
        this.add(t.to, ctx); // plain epsilon
      }
    }
  }
}

/**
 * Attempts to match the NFA against `input` starting exactly at `start`,
 * returning the end index of the **longest** match found there, or `-1` if no
 * match begins at `start`.
 *
 * The simulation tracks the set of reachable states after consuming each
 * character. Whenever the accept state is in the current set, the current
 * position is recorded as a candidate match end; the longest such position is
 * returned (leftmost-longest semantics at a fixed start).
 */
export function simulateLongestAt(
  nfa: NFA,
  input: string,
  start: number,
): number {
  const length = input.length;
  let current = new StateSet(nfa);
  let nextSet = new StateSet(nfa);

  current.reset();
  current.add(nfa.start, { pos: start, length });

  let lastAccept = current.hasAccept() ? start : -1;

  for (let pos = start; pos < length; pos++) {
    if (current.members.length === 0) break;
    const code = input.charCodeAt(pos);

    nextSet.reset();
    const nextCtx: PositionContext = { pos: pos + 1, length };
    for (const s of current.members) {
      for (const t of nfa.transitions[s]!) {
        if (t.matcher && t.matcher.matches(code)) {
          nextSet.add(t.to, nextCtx);
        }
      }
    }

    // Swap the buffers; `current` becomes the freshly computed `nextSet`.
    const tmp = current;
    current = nextSet;
    nextSet = tmp;

    if (current.hasAccept()) lastAccept = pos + 1;
  }

  return lastAccept;
}

/**
 * Returns true if the NFA accepts the entire `input` string (full match).
 * Equivalent to `simulateLongestAt(nfa, input, 0) === input.length`, but
 * short-circuits and is convenient for `test`-style checks on anchor-free or
 * fully-anchored patterns.
 */
export function simulateFull(nfa: NFA, input: string): boolean {
  return simulateLongestAt(nfa, input, 0) === input.length;
}

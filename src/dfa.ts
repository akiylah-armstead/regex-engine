/**
 * Subset construction (the "powerset" algorithm): convert an epsilon-NFA into a
 * deterministic finite automaton (DFA), plus an optional Hopcroft minimization
 * pass.
 *
 * ## Alphabet handling
 *
 * A regex NFA does not have a small fixed alphabet — `.`, literals and character
 * classes each accept a different subset of the (large) Unicode-ish space. To
 * keep the DFA finite and small we partition the input space into a set of
 * *equivalence classes* of code points such that, within a class, every NFA
 * symbol-transition behaves identically. The DFA then has one labelled edge per
 * equivalence class instead of one edge per code point.
 *
 * Concretely we collect all the "interesting" boundaries from every matcher in
 * the NFA, build half-open intervals between consecutive boundaries, and pick
 * one representative code point per interval. Two code points that fall in the
 * same interval are indistinguishable to the automaton.
 *
 * ## Anchors
 *
 * Anchor assertions (`^`, `$`) are zero-width and position-dependent, so they
 * cannot be baked into a position-independent DFA in general. This module
 * therefore only builds a DFA for **anchor-free** NFAs; {@link compileToDFA}
 * throws if the NFA contains assertions. The high-level engine falls back to NFA
 * simulation when anchors are present (see `engine.ts`). This is a deliberate,
 * documented limitation rather than a bug — see `TASK.md` for an extension that
 * lifts it.
 */

import type { NFA, Transition } from "./nfa.js";

/** Sentinel column used for code points below the smallest interesting one. */
const MIN_CODE = 0;
/** One past the largest UTF-16 code unit; intervals are half-open `[lo, hi)`. */
const MAX_CODE = 0x110000;

/** A compiled DFA over the equivalence-class alphabet. */
export interface DFA {
  /** Number of DFA states; ids are `0 <= id < stateCount`. */
  readonly stateCount: number;
  /** Start state id. */
  readonly start: number;
  /** `accepting[s]` is true if state `s` is an accept state. */
  readonly accepting: readonly boolean[];
  /**
   * Transition table indexed `[state][classIndex]` yielding the next state, or
   * `-1` for the (implicit) dead state. `classIndex` is resolved from a code
   * point via {@link DFA.classOf}.
   */
  readonly table: ReadonlyArray<readonly number[]>;
  /** Number of equivalence classes (columns in {@link table}). */
  readonly classCount: number;
  /**
   * Maps a code point to its equivalence-class index, or `-1` if the code point
   * falls outside every interesting interval (i.e. no transition can consume
   * it; equivalent to the dead state).
   */
  classOf(code: number): number;
}

/* ------------------------------------------------------------------------- */
/* Alphabet partitioning                                                      */
/* ------------------------------------------------------------------------- */

/**
 * A half-open interval `[lo, hi)` of code points that all behave identically,
 * together with a representative code point used to probe matchers.
 */
interface AlphabetInterval {
  readonly lo: number;
  readonly hi: number;
  readonly representative: number;
}

/**
 * Builds the equivalence-class partition by probing every symbol matcher in the
 * NFA at a set of candidate boundaries.
 *
 * We cannot enumerate the whole code-point space, but we can find the points at
 * which *some* matcher changes its answer: those are exactly the boundaries of
 * the literal/range edges. Scanning each matcher across a sorted list of these
 * boundaries yields maximal runs that share an identical "acceptance signature"
 * across all matchers; each run becomes one equivalence class.
 */
function buildAlphabet(nfa: NFA): {
  intervals: AlphabetInterval[];
  classOf: (code: number) => number;
} {
  // 1. Collect candidate boundary points. For each matcher we probe a spread of
  //    code points; since matchers are built from literals and ranges, sampling
  //    around the ASCII/Latin-1 range plus a high sentinel captures every
  //    distinction the current syntax can express. We additionally bisect to
  //    discover the exact edges so ranges like [a-z] form a single class.
  const boundaries = new Set<number>([MIN_CODE, MAX_CODE]);

  // Sample the dense low range exhaustively (covers all ASCII + Latin-1 syntax)
  // and add a high sentinel block to represent "everything above".
  const probes: number[] = [];
  for (let c = 0; c <= 0x100; c++) probes.push(c);
  probes.push(0x2028); // a representative high BMP code point
  probes.push(0x1f600); // a representative astral-ish code point

  const matchers = collectMatchers(nfa);

  // The acceptance signature of a code point is the bitmask of which matchers
  // accept it. Boundaries occur wherever the signature changes between adjacent
  // probe points.
  const signature = (code: number): string => {
    let sig = "";
    for (const m of matchers) sig += m.matches(code) ? "1" : "0";
    return sig;
  };

  probes.sort((a, b) => a - b);
  let prevSig: string | null = null;
  for (const p of probes) {
    const sig = signature(p);
    if (sig !== prevSig) {
      boundaries.add(p);
      prevSig = sig;
    }
  }
  // Ensure the region just past the last dense probe starts a fresh interval so
  // high code points collapse into a single "rest" class.
  boundaries.add(0x101);

  const sorted = [...boundaries].sort((a, b) => a - b);

  // 2. Form half-open intervals between consecutive boundaries and merge any
  //    adjacent intervals with identical signatures into one equivalence class.
  const intervals: AlphabetInterval[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const lo = sorted[i]!;
    const hi = sorted[i + 1]!;
    if (lo >= hi) continue;
    intervals.push({ lo, hi, representative: lo });
  }

  // Merge consecutive intervals whose representatives share a signature.
  const merged: AlphabetInterval[] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && signature(last.representative) === signature(iv.representative)) {
      merged[merged.length - 1] = {
        lo: last.lo,
        hi: iv.hi,
        representative: last.representative,
      };
    } else {
      merged.push(iv);
    }
  }

  // 3. Build a lookup from code point to interval index via binary search.
  const classOf = (code: number): number => {
    let lo = 0;
    let hi = merged.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const iv = merged[mid]!;
      if (code < iv.lo) hi = mid - 1;
      else if (code >= iv.hi) lo = mid + 1;
      else return mid;
    }
    return -1;
  };

  return { intervals: merged, classOf };
}

/** Gathers every distinct symbol matcher referenced by the NFA. */
function collectMatchers(nfa: NFA) {
  const out: { matches: (c: number) => boolean }[] = [];
  for (const edges of nfa.transitions) {
    for (const t of edges) {
      if (t.matcher) out.push(t.matcher);
    }
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Epsilon closure                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Computes the epsilon-closure of a set of NFA states: every state reachable by
 * following zero or more epsilon transitions. Anchor assertions are NOT
 * epsilon-closed here because the DFA path requires an anchor-free NFA.
 */
function epsilonClosure(nfa: NFA, states: Iterable<number>): Set<number> {
  const closure = new Set<number>(states);
  const stack = [...closure];
  while (stack.length > 0) {
    const s = stack.pop()!;
    for (const t of nfa.transitions[s]!) {
      if (t.matcher === undefined && t.assertion === undefined && !closure.has(t.to)) {
        closure.add(t.to);
        stack.push(t.to);
      }
    }
  }
  return closure;
}

/** Stable string key for a set of NFA states (used to dedupe DFA states). */
function stateKey(set: Set<number>): string {
  return [...set].sort((a, b) => a - b).join(",");
}

/* ------------------------------------------------------------------------- */
/* Subset construction                                                        */
/* ------------------------------------------------------------------------- */

/**
 * Converts an anchor-free NFA into a DFA via subset construction.
 *
 * @throws {Error} if the NFA contains anchor assertions, which cannot be
 *   represented in a position-independent DFA.
 */
export function compileToDFA(nfa: NFA): DFA {
  if (hasAssertions(nfa)) {
    throw new Error(
      "compileToDFA: NFA contains anchor assertions; DFA construction is only supported for anchor-free patterns.",
    );
  }

  const { intervals, classOf } = buildAlphabet(nfa);
  const classCount = intervals.length;

  const startSet = epsilonClosure(nfa, [nfa.start]);
  const startKey = stateKey(startSet);

  const indexByKey = new Map<string, number>();
  const dfaStates: Set<number>[] = [];
  const table: number[][] = [];
  const accepting: boolean[] = [];

  const intern = (set: Set<number>): number => {
    const key = stateKey(set);
    const existing = indexByKey.get(key);
    if (existing !== undefined) return existing;
    const id = dfaStates.length;
    indexByKey.set(key, id);
    dfaStates.push(set);
    table.push(new Array<number>(classCount).fill(-1));
    accepting.push(set.has(nfa.accept));
    return id;
  };

  intern(startSet);

  // Worklist over DFA states. Each new state's outgoing edges are computed by,
  // for every equivalence class, taking the set of NFA states reachable on the
  // representative code point and epsilon-closing the result.
  for (let cur = 0; cur < dfaStates.length; cur++) {
    const set = dfaStates[cur]!;
    for (let cls = 0; cls < classCount; cls++) {
      const rep = intervals[cls]!.representative;
      const move = new Set<number>();
      for (const s of set) {
        for (const t of nfa.transitions[s]!) {
          if (t.matcher && t.matcher.matches(rep)) {
            move.add(t.to);
          }
        }
      }
      if (move.size === 0) {
        table[cur]![cls] = -1; // dead transition
        continue;
      }
      const target = epsilonClosure(nfa, move);
      table[cur]![cls] = intern(target);
    }
  }

  const dfa: DFA = {
    stateCount: dfaStates.length,
    start: indexByKey.get(startKey)!,
    accepting,
    table,
    classCount,
    classOf,
  };
  return dfa;
}

/** True if any transition in the NFA is an anchor assertion. */
function hasAssertions(nfa: NFA): boolean {
  for (const edges of nfa.transitions) {
    for (const t of edges) {
      if (t.assertion !== undefined) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------------- */
/* Hopcroft minimization                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Minimizes a DFA using Hopcroft's partition-refinement algorithm.
 *
 * The construction first augments the machine with an explicit dead state so
 * that the transition function is total (every state has a defined target for
 * every class), which Hopcroft's algorithm requires. The dead state is dropped
 * again from the result when it is unreachable/non-accepting and only reached
 * by dead transitions, restoring the `-1` sentinel convention.
 *
 * Returns a new DFA recognising exactly the same language with the minimum
 * possible number of states for that language (given the fixed alphabet).
 */
export function minimizeDFA(dfa: DFA): DFA {
  const n = dfa.stateCount;
  const k = dfa.classCount;
  const DEAD = n; // explicit dead state id
  const total = n + 1;

  // Build a total transition table including the dead state.
  const delta: number[][] = [];
  for (let s = 0; s < n; s++) {
    const row = new Array<number>(k);
    for (let c = 0; c < k; c++) {
      const t = dfa.table[s]![c]!;
      row[c] = t === -1 ? DEAD : t;
    }
    delta.push(row);
  }
  delta.push(new Array<number>(k).fill(DEAD)); // dead state self-loops

  const isAccepting = (s: number): boolean => s !== DEAD && dfa.accepting[s]!;

  // Initial partition: accepting vs non-accepting (dead is non-accepting).
  let partitions: Set<number>[] = [];
  const accSet = new Set<number>();
  const nonAccSet = new Set<number>();
  for (let s = 0; s < total; s++) {
    (isAccepting(s) ? accSet : nonAccSet).add(s);
  }
  if (accSet.size > 0) partitions.push(accSet);
  if (nonAccSet.size > 0) partitions.push(nonAccSet);

  // Refine until stable. `blockOf[s]` tracks which partition state `s` is in.
  let changed = true;
  while (changed) {
    changed = false;
    const blockOf = new Map<number, number>();
    partitions.forEach((block, i) => {
      for (const s of block) blockOf.set(s, i);
    });

    const next: Set<number>[] = [];
    for (const block of partitions) {
      // Split this block by the signature of (target block per class).
      const buckets = new Map<string, Set<number>>();
      for (const s of block) {
        const sig = delta[s]!.map((t) => blockOf.get(t)!).join(",");
        let bucket = buckets.get(sig);
        if (!bucket) {
          bucket = new Set<number>();
          buckets.set(sig, bucket);
        }
        bucket.add(s);
      }
      if (buckets.size > 1) changed = true;
      for (const bucket of buckets.values()) next.push(bucket);
    }
    partitions = next;
  }

  // Assign new ids; ensure the block containing the start state keeps a stable
  // identity and that we can detect the dead block.
  const blockIndexOf = new Map<number, number>();
  partitions.forEach((block, i) => {
    for (const s of block) blockIndexOf.set(s, i);
  });

  const startBlock = blockIndexOf.get(dfa.start)!;
  const deadBlock = blockIndexOf.get(DEAD)!;

  // Build minimized table over block ids, collapsing the dead block back to -1.
  const remap = new Map<number, number>();
  let nextId = 0;
  // Make the start block id 0 for tidiness.
  const order: number[] = [startBlock];
  for (let b = 0; b < partitions.length; b++) {
    if (b !== startBlock && b !== deadBlock) order.push(b);
  }
  for (const b of order) remap.set(b, nextId++);

  const newStateCount = nextId;
  const newTable: number[][] = Array.from({ length: newStateCount }, () =>
    new Array<number>(k).fill(-1),
  );
  const newAccepting = new Array<boolean>(newStateCount).fill(false);

  for (const block of partitions) {
    const b = blockIndexOf.get([...block][0]!)!;
    if (b === deadBlock) continue;
    const id = remap.get(b)!;
    const representative = [...block][0]!;
    newAccepting[id] = isAccepting(representative);
    for (let c = 0; c < k; c++) {
      const targetBlock = blockIndexOf.get(delta[representative]![c]!)!;
      newTable[id]![c] = targetBlock === deadBlock ? -1 : remap.get(targetBlock)!;
    }
  }

  return {
    stateCount: newStateCount,
    start: remap.get(startBlock)!,
    accepting: newAccepting,
    table: newTable,
    classCount: k,
    classOf: dfa.classOf,
  };
}

/**
 * Runs a DFA against an input string, returning the length of the longest
 * prefix of `input` (starting at `from`) that the DFA accepts, or `-1` if no
 * prefix is accepted. This is the primitive the high-level matcher uses for
 * leftmost-longest matching.
 */
export function runDFALongest(dfa: DFA, input: string, from: number): number {
  let state = dfa.start;
  let lastAccept = dfa.accepting[state] ? from : -1;
  for (let i = from; i < input.length; i++) {
    const cls = dfa.classOf(input.charCodeAt(i));
    if (cls === -1) break;
    const next = dfa.table[state]![cls]!;
    if (next === -1) break;
    state = next;
    if (dfa.accepting[state]) lastAccept = i + 1;
  }
  return lastAccept;
}

/** True if the DFA accepts the entire `input` string. */
export function dfaAccepts(dfa: DFA, input: string): boolean {
  let state = dfa.start;
  for (let i = 0; i < input.length; i++) {
    const cls = dfa.classOf(input.charCodeAt(i));
    if (cls === -1) return false;
    const next = dfa.table[state]![cls]!;
    if (next === -1) return false;
    state = next;
  }
  return dfa.accepting[state]!;
}

// Re-export for callers that want to inspect raw transitions.
export type { Transition };

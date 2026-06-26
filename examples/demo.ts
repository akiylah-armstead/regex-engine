/**
 * Tiny runnable demo / CLI for the regex engine.
 *
 * Usage (after `npm run build`):
 *
 *   node dist/examples/demo.js "<pattern>" "<input>"
 *
 * or simply `npm run demo` to see the canned showcase.
 *
 * Prints whether the pattern matches, the leftmost match, all matches, and a
 * little compilation summary (which engine was selected and the machine sizes).
 */

import { compile } from "../src/index.js";

function showcase(pattern: string, input: string): void {
  const re = compile(pattern);
  const first = re.match(input);
  const all = re.findAll(input);

  console.log(`pattern : /${pattern}/`);
  console.log(`input   : ${JSON.stringify(input)}`);
  console.log(`test    : ${re.test(input)}`);
  console.log(`match   : ${first ? JSON.stringify(first) : "(no match)"}`);
  console.log(`findAll : ${JSON.stringify(all.map((m) => m.match))}`);
  console.log(
    `engine  : ${re.usesDFA ? "DFA" : "NFA simulation"} ` +
      `(NFA states=${re.nfaStateCount}, DFA states=${re.dfaStateCount ?? "—"})`,
  );
  console.log("");
}

function main(): void {
  const [, , pattern, input] = process.argv;

  if (pattern !== undefined && input !== undefined) {
    showcase(pattern, input);
    return;
  }

  console.log("regex-engine demo — canned showcase\n");
  const samples: Array<[string, string]> = [
    ["\\d{3}-\\d{4}", "call 555-1234 or 555-9876"],
    ["[a-z]+", "the quick brown fox"],
    ["(a|b)*abb", "ababb"],
    ["^\\d{4}-\\d{2}-\\d{2}$", "2026-06-25"],
    ["colou?r", "the colour of color"],
  ];
  for (const [p, inp] of samples) {
    showcase(p, inp);
  }
}

main();

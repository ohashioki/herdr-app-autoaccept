import { test } from "node:test";
import assert from "node:assert/strict";
import { classify } from "../mods/autoaccept/detect.js";

const ok = (screen) => assert.equal(classify(screen).ok, true, JSON.stringify(classify(screen)));
const skip = (screen, reason) => {
  const r = classify(screen);
  assert.equal(r.ok, false, `expected skip, got ${JSON.stringify(r)}`);
  assert.equal(r.reason, reason);
};

test("accepts the network-sandbox prompt (README example of the TUI plugin)", () => {
  ok(`Do you want to allow this connection?
❯ 1. Yes
  2. Yes, and don't ask again for as.atlassian.com
  3. No, and tell Claude what to do differently`);
});

test("accepts a boxed bash permission prompt with chrome and a footer", () => {
  ok(`╭──────────────────────────────────────────╮
│ Bash command                             │
│   git status                             │
│                                          │
│ Do you want to proceed?                  │
│ ❯ 1. Yes                                 │
│   2. Yes, and don't ask again for git    │
│   3. No, and tell Claude what to do (esc)│
╰──────────────────────────────────────────╯
  Esc to cancel · Tab to amend`);
});

test("accepts a two-option Yes/No menu", () => {
  ok(`Do you want to proceed?
❯ 1. Yes
  2. No`);
});

test("accepts when option text wraps onto continuation lines", () => {
  ok(`Do you want to proceed?
❯ 1. Yes
  2. Yes, and don't ask again for commands that start with
     \`git -C /very/long/path/to/some/repository log --oneline\`
  3. No, and tell Claude what to do differently (esc)`);
});

test("accepts when the cursor glyph is absent (other agents)", () => {
  ok(`Allow this action?
  1. Yes
  2. No`);
});

test("accepts a menu below an earlier numbered list in the agent's output", () => {
  ok(`Plan:
1. Install dependencies
2. Run the migration
3. Restart the service

Do you want to proceed?
❯ 1. Yes
  2. No`);
});

test("skips a real multi-choice menu", () => {
  skip(
    `Which file do you want to edit?
❯ 1. src/index.ts
  2. src/app.ts`,
    "first-option-not-yes",
  );
});

test("skips 'Yesterday' — a first option that merely starts with Yes", () => {
  skip(
    `Restore from backup?
❯ 1. Yesterday's backup
  2. No`,
    "first-option-not-yes",
  );
});

test("skips when any option is not a Yes/No variant", () => {
  skip(
    `Pick one
❯ 1. Yes
  2. Yes, and don't ask again
  3. Show me the diff first
  4. No`,
    "not-a-yes-no-menu",
  );
});

test("skips when the cursor is not on Yes (Enter would not approve)", () => {
  skip(
    `Do you want to proceed?
  1. Yes
❯ 2. No, and tell Claude what to do differently`,
    "cursor-not-on-yes",
  );
});

test("skips a menu with no refusal option", () => {
  skip(
    `Do you want to proceed?
❯ 1. Yes
  2. Yes, and don't ask again`,
    "no-deny-option",
  );
});

test("skips a single option", () => {
  skip(`Continue?\n❯ 1. Yes`, "too-few-options");
});

test("skips a numbered list that is not the bottom dialog", () => {
  skip(
    `Do you want to proceed?
❯ 1. Yes
  2. No

${"some later agent output\n".repeat(10)}`,
    "not-at-bottom",
  );
});

test("skips a numbered list that does not start at 1", () => {
  skip(`Pick\n  2. Yes\n  3. No`, "no-menu");
});

test("skips non-consecutive numbering: a stray '3.' left after the 1.. run", () => {
  skip(`Do you want to proceed?\n❯ 1. Yes\n  3. No`, "not-at-bottom");
});

test("skips empty, null and plain screens", () => {
  skip("", "no-menu");
  skip(null, "no-menu");
  skip(undefined, "no-menu");
  skip("$ ls\nREADME.md\n", "no-menu");
});

test("returns the parsed options for reporting", () => {
  const r = classify(`Q?\n❯ 1. Yes\n  2. No`);
  assert.deepEqual(r.options, [
    { n: 1, label: "Yes", cursor: true },
    { n: 2, label: "No", cursor: false },
  ]);
});

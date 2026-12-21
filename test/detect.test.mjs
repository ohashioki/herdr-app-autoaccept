import { test } from "node:test";
import assert from "node:assert/strict";
import { afterPress, classify, fingerprint } from "../mods/autoaccept/detect.js";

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

// ---- several dialogs in a row inside one blocked state (a batch of tool calls) ---------------

const RULE = "─".repeat(60);
const dialog = (header, extra = "") => `${RULE}
 Tool use                                        ${header}
 Notion — Fetch Notion content Tool: (MCP)
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 id: "abc"
${extra}
 Do you want to proceed?
 ❯ 1. Yes
   2. No

 tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`;

test("fingerprint: the same dialog gives the same value however the rest of the screen looks", () => {
  const a = fingerprint(`old output\n✻ Cooked for 3m 1s\n\n${dialog("2 of 5")}`);
  const b = fingerprint(`different output above\n✻ Cooked for 9m 9s\n\n\n${dialog("2 of 5")}   \n\n`);
  assert.equal(a, b);
});

test("fingerprint: the next dialog of a batch is a different value", () => {
  assert.notEqual(fingerprint(dialog("2 of 5")), fingerprint(dialog("3 of 5")));
  assert.notEqual(fingerprint(dialog("2 of 5")), fingerprint(dialog("2 of 5", " id: \"other\"")));
});

test("fingerprint: a rule line BELOW the menu does not hide the dialog header", () => {
  const withFooterRule = `${dialog("2 of 5")}\n${RULE}`;
  assert.notEqual(fingerprint(withFooterRule), fingerprint(`${dialog("3 of 5")}\n${RULE}`));
});

test("fingerprint: without a rule line it falls back to the last 30 lines", () => {
  const tail = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  assert.equal(fingerprint(`a\nb\n${tail}`), fingerprint(`c\n${tail}`));
  assert.notEqual(fingerprint(`${tail}\nx`), fingerprint(`${tail}\ny`));
});

test("afterPress: the dialog we already pressed on is never pressed twice", () => {
  const fp = fingerprint(dialog("2 of 5"));
  assert.equal(afterPress(classify(dialog("2 of 5")), fp, fp), "wait");
});

test("afterPress: a different Yes/No dialog is pressed", () => {
  const last = fingerprint(dialog("2 of 5"));
  const next = dialog("3 of 5");
  assert.equal(afterPress(classify(next), fingerprint(next), last), "press");
});

test("afterPress: a screen between dialogs (no menu yet) waits quietly", () => {
  assert.equal(afterPress(classify("Calling Notion 5 times…"), "x", "y"), "wait");
});

test("afterPress: a real choice or a missing No is reported, not pressed", () => {
  const choice = `Which file?\n❯ 1. Yes\n  2. src/index.ts\n  3. No`;
  assert.equal(afterPress(classify(choice), fingerprint(choice), "y"), "report");
  const noDeny = `Continue?\n❯ 1. Yes\n  2. Yes, always`;
  assert.equal(afterPress(classify(noDeny), fingerprint(noDeny), "y"), "report");
});

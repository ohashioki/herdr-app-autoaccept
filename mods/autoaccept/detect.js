// Pure screen classifier: is a blocked terminal showing a plain Yes/No approval menu?
// No imports from "herdr" or "gpui-kit" on purpose, so `node --test` can run it.
//
// Claude Code renders every simple accept/deny dialog (bash commands, network
// requests, file edits, ...) as the same numbered menu whatever the question says:
//
//   Do you want to proceed?
//   ❯ 1. Yes
//     2. Yes, and don't ask again for ...
//     3. No, and tell Claude what to do differently (esc)
//
// We match that SHAPE, never the question text. Anything that does not look exactly
// like it is skipped, so a person decides. Being conservative is the whole point:
// the caller presses Enter without understanding the question.

// "│ ❯ 1. Yes   │" -> [prefix "│ ❯ ", number 1, label "Yes   │"]. The prefix may hold box
// chrome and the cursor, but no digit, so `\D*` cannot swallow the number.
const OPTION = /^(\D*)(\d+)\.\s+(.*?)\s*$/u;
const CURSOR = /[❯›▶►»→>]/u;
const FIRST_IS_YES = /^yes[^\p{L}\p{N}]*$/iu; // a bare "Yes", not "Yesterday's backup"
const YES_NO = /^(yes|no)(?![\p{L}\p{N}])/iu; // "Yes, and don't ask again", "No, and tell ..."
const IS_NO = /^no(?![\p{L}\p{N}])/iu;

// The menu must sit at the bottom of the screen: at most this many non-blank lines
// (a footer such as "Esc to cancel") may follow its last option.
const MAX_LINES_AFTER = 6;
// Wrapped option text may push the next number a few rows down; a bigger gap is a different list.
const MAX_GAP = 4;

/**
 * @param {string | null | undefined} screen visible terminal text
 * @returns {{ ok: boolean, reason: string, options: { n: number, label: string, cursor: boolean }[] }}
 */
export function classify(screen) {
  const lines = String(screen ?? "").split("\n");
  const skip = (reason, options = []) => ({ ok: false, reason, options });

  const found = [];
  lines.forEach((line, index) => {
    const m = OPTION.exec(line);
    if (m) found.push({ index, n: Number(m[2]), label: m[3], cursor: CURSOR.test(m[1]) });
  });
  if (found.length === 0) return skip("no-menu");

  // Anchor on the LAST "1." and read 2, 3, ... after it. An earlier numbered list in the
  // agent's own output (above the dialog) is therefore ignored, not mistaken for options.
  let start = -1;
  for (let i = found.length - 1; i >= 0; i--) {
    if (found[i].n === 1) {
      start = i;
      break;
    }
  }
  if (start < 0) return skip("no-menu");

  const options = [found[start]];
  for (let i = start + 1; i < found.length; i++) {
    const prev = options[options.length - 1];
    if (found[i].n !== prev.n + 1 || found[i].index - prev.index > MAX_GAP) break;
    options.push(found[i]);
  }
  const brief = options.map(({ n, label, cursor }) => ({ n, label, cursor }));

  // Something numbered further down that is not part of this run: not the bottom dialog.
  if (found.some((o) => o.index > options[options.length - 1].index)) return skip("not-at-bottom", brief);

  const last = options[options.length - 1].index;
  const after = lines.slice(last + 1).filter((l) => l.trim() !== "").length;
  if (after > MAX_LINES_AFTER) return skip("not-at-bottom", brief);

  if (options.length < 2) return skip("too-few-options", brief);
  if (!FIRST_IS_YES.test(options[0].label)) return skip("first-option-not-yes", brief);
  // Every choice must be a yes/no variant. A filename, a model or a branch means a real decision.
  if (!options.every((o) => YES_NO.test(o.label))) return skip("not-a-yes-no-menu", brief);
  // An approval dialog always offers a way to refuse; without one this is something else.
  if (!options.some((o) => IS_NO.test(o.label))) return skip("no-deny-option", brief);
  // Enter takes whatever the cursor is on. If it is not on "1. Yes", pressing it would not approve.
  const marked = options.find((o) => o.cursor);
  if (marked && marked.n !== 1) return skip("cursor-not-on-yes", brief);

  return { ok: true, reason: "yes-no-menu", options: brief };
}

// ---- several dialogs in a row inside one blocked state -----------------------------------------
//
// A batch of tool calls ("Tool use  2 of 5") shows its dialogs one after the other while the agent
// stays `blocked` the whole time. After pressing Enter we therefore look at the screen again, and
// press only for a dialog that is NOT the one we already pressed on.

const RULE = /^[─━]{10,}$/u; // the full-width line a dialog starts under
const FIRST_OPTION = /^\D*1\.\s/u;
const TAIL_LINES = 30; // used when no rule line is found

/**
 * A stable identity for the dialog at the bottom of the screen, to tell "the same dialog is still
 * open" from "the next dialog". It is the text from the rule line above the menu down to the end
 * (the header such as "2 of 5" and the tool arguments are in it). With no menu or no rule it is the
 * last TAIL_LINES non-blank lines. Blank lines and trailing spaces do not count, so a redraw does
 * not change it.
 * @param {string | null | undefined} screen
 */
export function fingerprint(screen) {
  const lines = String(screen ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  let menu = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (FIRST_OPTION.test(lines[i])) {
      menu = i;
      break;
    }
  }
  if (menu >= 0) {
    for (let i = menu; i >= 0; i--) {
      if (RULE.test(lines[i])) return lines.slice(i).join("\n");
    }
  }
  return lines.slice(-TAIL_LINES).join("\n");
}

/**
 * We pressed Enter in this blocked state and the agent is still blocked in it. What now?
 * @param {{ ok: boolean, reason: string }} verdict classify() of the screen we see now
 * @param {string} fp fingerprint() of that screen
 * @param {string} lastFp fingerprint() of the dialog we last pressed on
 * @returns {"press" | "wait" | "report"} press: a new approvable dialog. wait: nothing to do yet
 *   (same dialog still open, or the screen is between dialogs). report: a screen that needs a person.
 */
export function afterPress(verdict, fp, lastFp) {
  if (!verdict.ok) return verdict.reason === "no-menu" ? "wait" : "report";
  return fp === lastFp ? "wait" : "press";
}

// ---- what was being approved (for the log; display only) ---------------------------------------
//
// A short description of the dialog at the bottom of the screen, so the log can say WHAT was
// accepted or skipped, not only which agent. It is best effort and is never used to decide
// anything: classify() alone decides whether Enter is pressed.

const RULE_LIKE = /^[─━╌┄┈╍=-]{3,}$/u; // solid or dashed separator lines
const QUESTION = /[?？]$/u; // "Do you want to proceed?"
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/gu;
const SUMMARY_LINES = 8; // content lines read from the top of the dialog
const clip = (text, max) => {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
};

/**
 * The text between the rule line above the menu and the question that introduces it, cleaned up:
 * box borders and separators dropped, runs of spaces collapsed, control characters removed.
 * `head` is its first line ("Tool use 1 of 3", "Bash command"); `detail` joins the next few lines
 * ("Fetch latest main · cd repo && git fetch"). Null when the screen has no menu or no rule line
 * above it, or the dialog has no text, so the log simply shows nothing instead of guessing.
 * @param {string | null | undefined} screen
 * @param {{ head?: number, detail?: number }} [max] limits in characters
 * @returns {{ head: string, detail: string } | null}
 */
export function summarize(screen, { head: headMax = 80, detail: detailMax = 160 } = {}) {
  const lines = String(screen ?? "").split("\n");
  let menu = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (FIRST_OPTION.test(lines[i])) {
      menu = i;
      break;
    }
  }
  if (menu < 0) return null;
  let start = -1;
  for (let i = menu; i >= 0; i--) {
    if (RULE.test(lines[i].trim())) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;

  // The line right above the menu is the question ("Do you want to proceed?"): not part of it.
  let end = menu;
  for (let i = menu - 1; i > start; i--) {
    const text = lines[i].trim();
    if (text === "") continue;
    if (QUESTION.test(text)) end = i;
    break;
  }

  const content = [];
  for (let i = start + 1; i < end && content.length < SUMMARY_LINES; i++) {
    const text = lines[i]
      .replace(/\t/g, " ")
      .replace(CONTROL, "")
      .replace(/^\s*[│┃]\s?/u, "")
      .replace(/\s*[│┃]\s*$/u, "")
      .replace(/\s{2,}/gu, " ")
      .trim();
    if (text === "" || RULE_LIKE.test(text)) continue;
    content.push(text);
  }
  if (content.length === 0) return null;
  return { head: clip(content[0], headMax), detail: clip(content.slice(1).join(" · "), detailMax) };
}

/** Short human wording for a skip reason, for toasts and the panel log. */
export const REASONS = {
  "no-menu": "no numbered approval menu on screen",
  "not-at-bottom": "the menu is not at the bottom of the screen",
  "too-few-options": "fewer than two options",
  "first-option-not-yes": "the first option is not a plain Yes",
  "not-a-yes-no-menu": "has an option that is not Yes/No (a real choice)",
  "no-deny-option": "no No option",
  "cursor-not-on-yes": "the cursor is not on Yes",
  "read-failed": "could not read the screen",
  "send-failed": "could not send Enter",
};

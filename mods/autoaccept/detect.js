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

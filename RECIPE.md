# Auto-accept

A small floating window in the Herdr desktop app that presses Enter, on its own, on plain Yes/No approval prompts of the agents you chose to watch. Nothing is accepted until you click an agent in the panel. It is only active while the window is open.

## What you see

A 300 px wide floating window (a Herdr "window" overlay: draggable, remembers where you dropped it), on the theme's `popover` background, 10 px padding, 8 px gaps, top to bottom:

1. Header row: "Auto-accept" (13 px, semibold) with a 11 px status line under it, and a "×" close button on the right.
   Status line: `Off: nothing is accepted`, `Watching N of M agents`, or `ALL agents (N)` in the `blocked` color.
2. Three equal buttons: **Off**, **Watchlist**, **All**. The active one uses `solid` / `solid_foreground`, the others `raised` / `muted`.
3. One row per agent from `agents()`: an 8 px status dot (theme color named after the status), `<space> / <tab>` (12 px, truncated), and on the right `watching` (`accent`), `click to watch` (`dim`) or `auto` in All mode.
4. Up to 5 log lines (11 px): `HH:MM accepted|skipped|paused|note|hung|error <space> / <tab>[: reason]`. Accepted lines use the `done` color, the rest `muted`. A further accept inside the same blocked state reads `accepted ...: #2 in this blocked state`. `note`, `hung` and `error` are diagnostics (see below); each also raises an info/error toast with the full text, because the log line is truncated.
5. A 11 px `dim` footer: "Active only while this window is open."

## How it behaves

- Palette entry **Auto-accept: open panel** runs `mod.open {name: "autoaccept"}`. That opens the mod as a tiny throwaway popup (`mod.json` overlay 8×8); in that mode (no `role` prop) the mod calls `openOverlay({mod: "autoaccept", kind: "window", key: "autoaccept", keep: true, width: 300, props: {role: "panel"}})` and closes the popup. The window comes back after a restart until the × is clicked.
- Clicking an agent row toggles it in the watchlist (disabled in All mode). Toggling while Off switches to Watchlist.
- **All** needs a second click between 0.3 s and 4 s after the first ("Click again: ALL"). It is held in memory only: never written to storage, never restored, so reopening the panel or restarting the app always starts in Watchlist.
- Palette also has `autoaccept.toggle` (watch / unwatch the focused agent) and `autoaccept.off`.
- State is `shared("autoaccept") = {mode: "off"|"list", watch: [terminal addresses]}`. Default `{mode: "list", watch: []}`. A stored `"all"` (or anything unknown) is read back as `"list"`. Watched addresses that stop being agents for 15 scans are dropped.
- Every second, for each agent that is `blocked` and wanted, as a FIRST attempt once per blocked state (`since`): read the screen with `hc read <t> --json` (`.text`), classify it, re-check it is still blocked and wanted, rate-limit (10 per terminal per minute), then `hc keys <t> enter`.
- Accepted: toast "Auto-accepted" (3 s). Skipped: warning toast "needs a look" whose click runs `agent.focus {terminal}`. Rate limit tripped: error toast, once.
- Dialogs in a row inside ONE blocked state (a batch of tool calls: `Tool use  2 of 5`): the agent stays `blocked`, so `since` does not change. After an Enter, while the same state lasts, the mod looks again: not before 1.5 s after the Enter, at most every 2 s, never while a previous read is still running. `afterPress(verdict, fingerprint, lastFingerprint)` decides: a different dialog that `classify` accepts -> `press` (through the same re-check and rate limit); the same dialog still open, or a screen with no menu yet -> `wait`; any other screen (a real choice, no No) -> `report` once per reason. At most 10 Enters per blocked state, then one `note`. A follow-up that finds the state over (not blocked, a new `since`, unwatched) ends quietly.
- `fingerprint(screen)`: the text from the last full-width rule line (`────`) above the `1.` option down to the end, blank lines and trailing spaces ignored; without a rule, the last 30 non-blank lines. The header (`2 of 5`) and the tool arguments are inside it, so each dialog of a batch differs.
- Diagnostics (record only, never press anything): `note` = an attempt ended without pressing (re-check found it no longer blocked/watched, the rate limit, or the 10-press cap). `hung` = an attempt has not finished after 5 s (e.g. `hc read` never returned). `error` = an attempt threw.
- `init()` starts no timer and sends no key while `checking()` is true.

## Built from

- `main.js` (the `View`), `detect.js` (`classify(screen)`), `limiter.js` (`RateLimiter`), `state.js` (`normalize`, `effectiveMode`, `wants`, `forStorage`), `mod.json` (`place: "none"`, popup overlay 8×8, three `palette` entries). `detect.js`, `limiter.js` and `state.js` import nothing from the app so `node --test` can run them.
- `herdr` functions: `agents`, `focused`, `hc`, `notify`, `openOverlay`, `closeOverlay`, `props`, `nextCommand`, `shared`, `setShared`, `theme`, `checking`. Commands: `mod.open`, `agent.focus`.
- Programs it runs: `hc read <t> --json`, `hc keys <t> enter`. Network: none. Files: none (state goes through `setShared`).
- The accept rule (`classify`): after anchoring on the last `1.` line, the numbered lines `1.`, `2.`, … (gap ≤ 4 rows) must be the last numbered lines on screen and within 6 non-blank lines of the bottom; at least 2 options; option 1 is a bare `Yes`; every option starts with `Yes` or `No` (whole word); at least one `No`; if a cursor glyph (`❯ › ▶ ► » → >`) is on an option it must be option 1.

## Watch out

- The folder must be named `autoaccept`: the launcher opens itself by that name.
- Shipped layouts are read-only, so the mod cannot live in a layout; that is why it is a kept window. Closing the window stops auto-accept by design.
- `render()` re-runs on any live-data change; do not put the scan in `render()`. A timer plus a per-`since` guard keeps the FIRST attempt to one per blocked state; later dialogs of the same state go through `maybeFollow` (never the same dialog twice, at most 10 Enters per state).
- Do not call `hc keys` in `init()` during `herdr-app check`: `exec`/`hc` really run in a check.
- `hc send` refuses to type into a blocked program without `--force`; use `hc keys <t> enter`.
- It presses Enter without understanding the question. Only watch agents you trust.

## Done when

- `node --test test/` passes, including: the network-sandbox prompt is accepted; `1. Yesterday's backup` and a `src/index.ts` / `src/app.ts` menu are skipped; a menu with the cursor on `2.` is skipped; a menu with no `No` is skipped; a numbered list above a real dialog does not break acceptance.
- `herdr-app check mods/autoaccept` prints `check passed`.
- In the app, with one throwaway agent watched, a plain approval prompt is accepted within about 2 s and logged as `accepted`; with the agent not watched, or the window closed, nothing is pressed.

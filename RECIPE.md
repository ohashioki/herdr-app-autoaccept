# Auto-accept

A floating window in the Herdr desktop app that presses Enter, on its own, on plain Yes/No approval prompts of the agents you chose to watch. Nothing is accepted until you click an agent in the panel.

Two separate things:

- **What it does** is set by the mode in the panel: **Off / Watchlist / All**. Nothing else turns it on or off.
- **How it shows** is set by two header buttons: **"–"** minimizes to a small window docked at the right edge, **"×"** hides the window. They change the look only; the scan keeps running in every display.

## What you see

One window at a time, in one of three displays. Each display is its own window `key`, so each remembers where it was dropped. Always the theme's `popover` background.

**Panel** (400 px wide, 10 px padding, 8 px gaps), top to bottom:

1. Header row: "Auto-accept" (13 px, semibold) with an 11 px status line under it, and two buttons on the right: "–" (minimize to the mini window) and "×" (hide the window). Neither changes the mode.
   Status line: `Off: nothing is accepted`, `Watching N of M agents`, or `ALL agents (N) until the app restarts` in the `blocked` color.
2. Three equal buttons: **Off**, **Watchlist**, **All**. The active one uses `solid` / `solid_foreground`, the others `raised` / `muted`.
3. One row per agent from `agents()`: an 8 px status dot (theme color named after the status), `<space> / <tab>` (12 px, truncated), and on the right `watching` (`accent`), `click to watch` (`dim`) or `auto` in All mode.
4. "Recent" (10 px, `dim`) and the newest 5 log entries (memory holds 10), two 11 px lines each:
   - `HH:MM accepted|skipped|paused|note|hung|error <space> / <tab>[: reason]` — `done` color for accepted, `blocked` for the rest. A further accept inside the same blocked state reads `accepted ...: #2 in this blocked state`.
   - what the dialog was about, in `dim`: `Tool use 1 of 3 · Google Drive — Search files Tool: (MCP) · query: ...` / `Bash command · Fetch latest main ... · cd repo && git fetch ...` (truncated to the width). See `summarize` below.
   `note`, `hung` and `error` are diagnostics; each also raises a toast with the full text, because the log line is truncated.
5. An 11 px `dim` footer: "The mode above is the on/off switch. – minimizes, × hides: it keeps running either way."

**Mini window** (240 px wide, 8 px padding, 6 px gaps), docked at the right edge (see Behaviour): a header (title, a one-line status — `Off`, `Watching N/M`, `ALL (N)` — and the buttons `Panel` and `×`), the same Off / **Watch** / All buttons ("Again: ALL" while armed), and the newest 3 log entries, one line each: `HH:MM <space> / <tab>: <what the dialog was about>` (non-accepted entries add their kind in front).

**Hidden**: a frameless 2 × 2 px window that draws nothing (`render()` returns an empty `div()`), placed at the bottom-right corner when the app window size is known.

## How it behaves

- Palette entry **Auto-accept: open panel** runs `mod.open {name: "autoaccept"}`. That opens the mod as a tiny throwaway popup (`mod.json` overlay 8×8); in that mode (no `role` prop) the mod opens the panel spec and closes whichever display is running (its `{id, key}` is kept in module state; a window with the same key is replaced in place, so it is not closed), then closes the popup.
- **Displays.** Specs (all `kind: "window"`, `keep: true`, `mod: "autoaccept"`):
  - panel: `key: "autoaccept"`, `width: 400`, `props: {role: "panel", view: "panel", key}`
  - mini: `key: "autoaccept-mini"`, `width: 240`, `at: {x: viewW - 240 - 12, y: 56}`, `props: {role: "panel", view: "mini", key}`
  - hidden: `key: "autoaccept-hidden"`, `frame: "none"`, `width: 2`, `height: 2`, `at: {x: viewW - 2, y: viewH - 2}`, `props: {role: "panel", view: "hidden", key}`

  Switching (`goto`): open the new spec, then `closeOverlay` the old window (skipped when the key is the same). `at` is only added when the app window size is known; `render()` measures it with `window.viewport_size()` (guarded: it never throws) and keeps it in module state, so a size exists by the time "–" or "×" is pressed. Without it the window opens centered and can be dragged. `key` remembers where the user dropped each display. Older versions stored `{role: "panel"}` (panel) and `{role: "panel", hidden: true}` (hidden, key `autoaccept`): both are still understood.
- **Why a window at all.** A mod's timers only run while one of its windows is open, and the shipped layouts are read-only. So exactly one window is always open, and the scan lives in it. Closing it for good (`autoaccept.stop`) is the only way scanning ends other than the mode being Off. A layout switch closes windows (the app's rule); they reopen when the layout shows again.
- **Module-level state (`core`).** Copies of a mod share module scope, so everything the scan knows lives there: handled blocked states (`seen`), what was pressed (`pressed`), attempts in flight, the rate limiter, the log, `allOn`, the measured size, and which copy is `owner`. A display swap therefore forgets nothing: no dialog is pressed twice, and the 10-per-minute limit carries over.
- **One scanner.** Whichever copy ran `init()` last is the `owner`; an older copy does not scan, ignores palette commands, and an attempt of an older copy that is still reading stops right before pressing. A first attempt dropped this way is handed back (its `seen` entry is removed) so the new owner starts it afresh. Without this, a replaced window's in-flight attempt plus its replacement's would press twice when the agent's status lags behind the Enter.
- Clicking an agent row toggles it in the watchlist (disabled in All mode). Toggling while Off switches to Watchlist.
- **All** needs a second click between 0.3 s and 4 s after the first ("Click again: ALL"). It is held in memory only: never written to storage, never restored by a restart. It does survive display changes (module state). Hiding the window while it is on raises a warning toast; the mode does not change.
- Palette also has `autoaccept.toggle` (watch / unwatch the focused agent), `autoaccept.off`, `autoaccept.mini`, `autoaccept.hide` and `autoaccept.stop`; `autoaccept.show` (panel) exists as a command too. `stop` turns the mode Off (saved) and closes the window for good, so reopening shows Off.
- State is `shared("autoaccept") = {mode: "off"|"list", watch: [terminal addresses]}`. Default `{mode: "list", watch: []}`. A stored `"all"` (or anything unknown) is read back as `"list"`. Watched addresses that stop being agents for 15 scans are dropped. The log is never stored.
- Every second, for each agent that is `blocked` and wanted, as a FIRST attempt once per blocked state (`since`): read the screen with `hc read <t> --json` (`.text`), classify it, re-check it is still blocked and wanted, rate-limit (10 per terminal per minute), then `hc keys <t> enter`.
- Accepted: toast "Auto-accepted" (4 s) whose body is `<space> / <tab>`, then the dialog summary. Skipped: warning toast "needs a look" with the reason and the summary, whose click runs `agent.focus {terminal}`. Rate limit tripped: error toast, once.
- Dialogs in a row inside ONE blocked state (a batch of tool calls: `Tool use  2 of 5`): the agent stays `blocked`, so `since` does not change. After an Enter, while the same state lasts, the mod looks again: not before 1.5 s after the Enter, at most every 2 s, never while a previous read is still running. `afterPress(verdict, fingerprint, lastFingerprint)` decides: a different dialog that `classify` accepts -> `press` (through the same re-check and rate limit); the same dialog still open, or a screen with no menu yet -> `wait`; any other screen (a real choice, no No) -> `report` once per reason. At most 10 Enters per blocked state, then one `note`. A follow-up that finds the state over (not blocked, a new `since`, unwatched) ends quietly.
- `fingerprint(screen)`: the text from the last full-width rule line (`────`) above the `1.` option down to the end, blank lines and trailing spaces ignored; without a rule, the last 30 non-blank lines. The header (`2 of 5`) and the tool arguments are inside it, so each dialog of a batch differs.
- `summarize(screen)` (display only, never part of a decision): the lines between that same rule line and the question above the menu (a line ending in `?`), with box borders (`│`) and separator lines (`───`, `╌╌╌`) dropped, runs of spaces collapsed and control characters removed. `head` is the first line (`Tool use 1 of 3`, `Bash command`); `detail` joins the next lines (at most 8 read) with ` · `. Limits 80 and 160 characters, cut with `…`. Null (nothing shown) when there is no menu, no rule line above it, or no text.
- Diagnostics (record only, never press anything): `note` = an attempt ended without pressing (re-check found it no longer blocked/watched, the rate limit, or the 10-press cap). `hung` = an attempt has not finished after 5 s (e.g. `hc read` never returned). `error` = an attempt threw.
- `init()` starts no timer and sends no key while `checking()` is true.

## Built from

- `main.js` (the `View`, three displays), `detect.js` (`classify`, `fingerprint`, `afterPress`, `summarize`, `REASONS`), `limiter.js` (`RateLimiter`), `state.js` (`normalize`, `effectiveMode`, `wants`, `forStorage`), `mod.json` (`place: "none"`, popup overlay 8×8, six `palette` entries). `detect.js`, `limiter.js` and `state.js` import nothing from the app so `node --test` can run them.
- `herdr` functions: `agents`, `focused`, `hc`, `notify`, `openOverlay`, `closeOverlay`, `props`, `nextCommand`, `shared`, `setShared`, `theme`, `checking`. The app window's size comes from the global `window.viewport_size()` (gpui `Window`), read while rendering. Commands: `mod.open`, `agent.focus`. Window options used: `kind: "window"`, `key`, `keep`, `frame: "none"`, `width`, `height`, `at`.
- Programs it runs: `hc read <t> --json`, `hc keys <t> enter`. Network: none. Files: none (state goes through `setShared`).
- The accept rule (`classify`): after anchoring on the last `1.` line, the numbered lines `1.`, `2.`, … (gap ≤ 4 rows) must be the last numbered lines on screen and within 6 non-blank lines of the bottom; at least 2 options; option 1 is a bare `Yes`; every option starts with `Yes` or `No` (whole word); at least one `No`; if a cursor glyph (`❯ › ▶ ► » → >`) is on an option it must be option 1.

## Watch out

- The folder must be named `autoaccept`: the launcher opens itself by that name.
- Shipped layouts are read-only, so the mod cannot live in a layout; that is why it is a kept window. Exactly one window must stay open for anything to run; "×" hides it, it does not close it.
- Keep the scan's state at module level (`core`), not on the `View`: a display swap creates a new `View`.
- `render()` re-runs on any live-data change; do not put the scan in `render()`. A timer plus a per-`since` guard keeps the FIRST attempt to one per blocked state; later dialogs of the same state go through `maybeFollow` (never the same dialog twice, at most 10 Enters per state).
- Do not call `hc keys` in `init()` during `herdr-app check`: `exec`/`hc` really run in a check.
- `hc send` refuses to type into a blocked program without `--force`; use `hc keys <t> enter`.
- It presses Enter without understanding the question. Only watch agents you trust. The summary in the log is for you to read; nothing is decided from it.

## Done when

- `node --test test/` passes, including: the network-sandbox prompt is accepted; `1. Yesterday's backup` and a `src/index.ts` / `src/app.ts` menu are skipped; a menu with the cursor on `2.` is skipped; a menu with no `No` is skipped; a numbered list above a real dialog does not break acceptance; `summarize` gives the header and the command of a tool-use and a bash dialog and nothing from above the rule line.
- `herdr-app check mods/autoaccept` prints `check passed`.
- In the app, with one throwaway agent watched, a plain approval prompt is accepted within about 2 s and logged as `accepted` with what it was; with the agent not watched, or the mode Off, nothing is pressed.
- In the app (reported working by the user on 2026-12-22, no per-item record; the click-through of the hidden window was not checked separately): "–" turns the panel into the 240 px mini window at the right edge; "Panel" brings the panel back; "×" leaves nothing on screen and nothing under it blocked from clicks; in every display a watched agent's prompt is still accepted; "Auto-accept: open panel" brings the panel back from any display; "Auto-accept: stop" ends it. After an app restart the window comes back in the same display and still accepts.

// Auto-accept: press Enter on plain Yes/No approval prompts of agents you opted in to watch.
//
// Two separate things, never mixed up:
//
//   1. WHAT IT DOES is set by the mode in the panel: Off / Watchlist / All. Nothing else turns the
//      function on or off. (Off is saved. "All" is kept in memory only and never saved: restarting
//      the app always comes back safe.)
//   2. HOW IT SHOWS is set by the two buttons in the window's header. They change the display only;
//      the scan keeps running whichever display is up:
//        "–"  minimizes the panel into a small window docked at the right edge (the mini window),
//        "×"  hides the window (an invisible 2 px window: nothing drawn, still running).
//      Getting the panel back: command palette -> "Auto-accept: open panel".
//
// Why a window at all. The shipped layouts are read-only, so this mod does not live in a layout. A
// "kept" window stays open and comes back after a restart, and a mod's timers only run while one of
// its windows is open. So the scan lives in ONE window, always, and only its look is swapped: each
// display has its own `key` (so each remembers its own spot), and opening one closes the other.
// Everything the scan knows (see `core`) lives at module level, so a swap loses nothing.
//
// How it decides (every step must pass, otherwise a person decides):
//   1. the agent reports `blocked` and is on the watchlist (or the mode is All),
//   2. `hc read` shows a numbered Yes/No menu (see detect.js),
//   3. it is still blocked right before we act (a person may have answered meanwhile),
//   4. the per-terminal rate limit is not exceeded (see limiter.js),
//   then `hc keys <terminal> enter`.
//
// The mod folder must stay named `autoaccept`: the launcher opens itself by that name.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, closeOverlay, focused, hc, nextCommand, notify, openOverlay, props, setShared, shared, theme } from "herdr";
import { afterPress, classify, fingerprint, REASONS, summarize } from "./detect.js";
import { RateLimiter } from "./limiter.js";
import { effectiveMode, forStorage, normalize, wants } from "./state.js";

const MOD = "autoaccept";
const STATE_KEY = "autoaccept"; // shared.json: { mode: "off" | "list", watch: ["t3", ...] }. Never "all".

// ---- the three displays --------------------------------------------------------------------
// One window at a time. Each display has its own key, so each remembers where it was dropped.
const PANEL_W = 400;
const MINI_W = 240;
const DOCK_MARGIN = 12; // gap between the mini window and the right edge
const DOCK_TOP = 56; // ...and the top edge (clear of the title bar)
const KEY = { panel: MOD, mini: `${MOD}-mini`, hidden: `${MOD}-hidden` };

// `at` is the window's top-left in window pixels, so docking right needs the window's width. A mod
// can only read it while rendering (window.viewport_size), so render() keeps the last value in
// `core.view`. Without it the mini window opens centered and can be dragged; the spot is remembered.
const SPECS = {
  panel: () => ({
    mod: MOD, kind: "window", key: KEY.panel, keep: true, width: PANEL_W,
    props: { role: "panel", view: "panel", key: KEY.panel },
  }),
  mini: () => ({
    mod: MOD, kind: "window", key: KEY.mini, keep: true, width: MINI_W,
    ...(core.view ? { at: { x: Math.max(0, Math.round(core.view.w - MINI_W - DOCK_MARGIN)), y: DOCK_TOP } } : {}),
    props: { role: "panel", view: "mini", key: KEY.mini },
  }),
  hidden: () => ({
    mod: MOD, kind: "window", key: KEY.hidden, keep: true, frame: "none", width: 2, height: 2,
    ...(core.view ? { at: { x: Math.max(0, Math.round(core.view.w - 2)), y: Math.max(0, Math.round(core.view.h - 2)) } } : {}),
    props: { role: "panel", view: "hidden", key: KEY.hidden },
  }),
};

// ---- timing and limits -----------------------------------------------------------------------
const SCAN_MS = 1000; // an in-memory read of agents(); hc is only called for a new blocked state
const ARM_MS = 4000; // "All" needs a second click inside this time...
const CONFIRM_MIN_MS = 300; // ...but not a duplicate event of the first click
const PRUNE_AFTER = 15; // scans an address may be missing before it leaves the watchlist
const LOG_KEEP = 10; // entries remembered (memory only, never saved)
const LOG_PANEL = 5; // shown in the panel
const LOG_MINI = 3; // shown in the mini window
// A batch of tool calls shows its dialogs one after another while the agent stays `blocked` (the
// `since` of the state does not change). After pressing Enter we keep looking, within these limits.
const MAX_PRESSES = 10; // Enters in ONE blocked state, the first one included
const SETTLE_MS = 1500; // after an Enter, wait this long before looking at the screen again
const FOLLOW_MS = 2000; // while such a state lasts, look at most this often
// Diagnostics only: they record what happened and never press anything.
const HANG_MS = 5000; // an attempt (its `hc read`) that began this long ago and has not finished

// ---- what the scan knows -----------------------------------------------------------------------
// Module level on purpose: every copy of the mod shares it, so swapping the window (a display
// change, or a replaced window overlapping its successor for a moment) neither forgets which blocked
// states were handled nor resets the rate limit.
const core = {
  owner: null, // the one copy that scans. The newest copy that ran init() takes over.
  live: null, // { id, key } of the window that copy lives in (what the launcher has to replace)
  view: null, // { w, h } the app window as last measured while rendering
  log: [], // newest first: { at, name, kind, detail, head, more }
  logRev: 0, // bumps on every change, so a freshly opened window repaints for entries older copies wrote
  seen: new Map(), // terminal -> `since` of the blocked state already handled
  absent: new Map(), // watched terminal -> consecutive scans it was not an agent
  // terminal -> what we pressed in its current blocked state:
  // { stamp, at, polledAt, fp (of the dialog pressed), count, said (reasons already shown), capped, stopped }
  pressed: new Map(),
  inflight: new Map(), // terminal -> { a, at }: attempts started and not finished
  hung: new Set(), // "terminal@at" of attempts already reported as slow (watchdog)
  armedAt: 0,
  allOn: false, // "All": memory only, survives display changes, never a restart
  limiter: new RateLimiter({ max: 10, windowMs: 60_000 }),
};

// ---- persisted state (default: opt-in list, empty, so installing does nothing) ----------
const load = () => normalize(shared(STATE_KEY)); // a stored "all" comes back as "list"
const save = (state) => setShared(STATE_KEY, forStorage(state)); // "all" can never be written

const labelOf = (a) => `${a.space_name || a.space} / ${a.tab_name || a.tab}`;
const clock = (at) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
// "Tool use 1 of 3 · Google Drive — Search files · query: ..." : what a dialog was about.
const describe = (sum) => (sum ? [sum.head, sum.detail].filter(Boolean).join(" · ") : "");
// A press that a control handles must not start dragging the window.
const press = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

// The app window's size, only legal while rendering. Never throws: if it is not there, windows that
// want an `at` just open centered.
const measure = () => {
  try {
    const s = globalThis.window?.viewport_size?.();
    if (s && s.width > 0 && s.height > 0) core.view = { w: s.width, h: s.height };
  } catch {
    // keep the last value
  }
};

export default class AutoAccept extends View {
  init(_props, cx) {
    const p = props() ?? {};
    // No role = opened by `mod.open` (palette) -> a launcher. `herdr-app check` passes no props
    // either, so check renders the panel to exercise the real UI.
    this.panel = checking() || p.role === "panel";
    if (!this.panel) {
      cx.spawn(async () => this.launch());
      return;
    }

    this.overlayId = p.overlay;
    this.key = p.key ?? MOD; // the key this window was opened with (older versions stored none)
    // `view` says which display this is. Older versions stored `hidden: true` for the invisible one.
    this.display = checking() ? "panel" : (p.view ?? (p.hidden === true ? "hidden" : "panel"));
    this.rev = core.logRev;

    if (checking()) return; // a check must not start watchers or press keys
    // Clean up an "all" an earlier version may have stored, so nothing can resume from it.
    if (shared(STATE_KEY)?.mode === "all") save(load());
    core.owner = this;
    core.live = { id: this.overlayId, key: this.key };
    cx.timer.every(SCAN_MS, (cx) => this.scan(cx));
    cx.spawn(async (cx) => {
      for (;;) this.onCommand(String(await nextCommand()), cx);
    });
    this.scan(cx);
    // Nothing is on screen, so say that it is running and how to get the panel back.
    if (this.display === "hidden") this.announceHidden();
  }

  // Only the newest copy scans; an older one that is still around must not keep pressing.
  async close() {
    if (core.owner === this) core.owner = null;
    if (core.live && core.live.id === this.overlayId) core.live = null;
  }

  // The palette entry opens this mod as a throwaway overlay; it opens the panel (replacing whichever
  // display is up) and leaves.
  launch() {
    const { overlay } = props() ?? {};
    const prev = core.live;
    openOverlay(SPECS.panel());
    // Same key = replaced in place; another key = a different window that has to be closed.
    if (prev && prev.id && prev.key !== KEY.panel) closeOverlay(prev.id);
    if (overlay) closeOverlay(overlay);
  }

  // ---- display (look only: never touches the mode) -----------------------------------------

  // Swap this window for another display. Opening a window under a new key leaves the old one open,
  // so close it ourselves. The scan (and everything it knows) carries over: see `core`.
  goto(display) {
    if (core.owner !== this || display === this.display) return;
    if (display === "hidden" && core.allOn) {
      notify({
        title: "Auto-accept: ALL is still on",
        body: 'Hiding the window does not change the mode. Switch it in the panel ("Off" or "Watchlist").',
        level: "warning",
        timeout: 8000,
      });
    }
    measure();
    const spec = SPECS[display]();
    const prev = this.overlayId;
    openOverlay(spec);
    if (prev && this.key !== spec.key) closeOverlay(prev);
  }

  announceHidden() {
    const st = this.current();
    const what = st.mode === "off" ? "Mode: Off (nothing is accepted)" : st.mode === "all" ? "Mode: ALL agents" : `Mode: Watchlist (${st.watch.length} watched)`;
    notify({
      title: "Auto-accept is running (window hidden)",
      body: `${what}. Show it again: command palette -> "Auto-accept: open panel".`,
      level: st.mode === "all" ? "warning" : "info",
      timeout: 8000,
    });
  }

  // ---- watching ------------------------------------------------------------------------

  // Persisted state plus the session-only "All".
  current() {
    const st = load();
    return { mode: effectiveMode(st, core.allOn), watch: st.watch };
  }

  scan(cx) {
    if (core.owner !== this) return; // an older copy that is being replaced
    if (core.armedAt && Date.now() - core.armedAt >= ARM_MS) {
      core.armedAt = 0;
      cx.notify();
    }
    // Entries written through an older copy's context may not have repainted this window.
    if (this.rev !== core.logRev) {
      this.rev = core.logRev;
      cx.notify();
    }
    const st = this.current();
    const list = agents();
    this.prune(st, new Set(list.map((a) => a.address)));
    this.watchdog(cx);
    if (st.mode === "off") return;

    for (const a of list) {
      if (a.status !== "blocked") {
        core.seen.delete(a.address); // a later blocked state is a new prompt
        core.pressed.delete(a.address);
        continue;
      }
      if (!wants(st.mode, st.watch, a.address)) continue;
      // One first attempt per blocked state. After an Enter, the same state may show a further
      // dialog (a batch of tool calls): maybeFollow() handles that, and never presses the same
      // dialog twice.
      const stamp = String(a.since ?? "?");
      if (core.seen.get(a.address) === stamp) {
        this.maybeFollow(a, stamp, cx);
        continue;
      }
      core.seen.set(a.address, stamp);
      cx.spawn(async (cx) => this.consider(a, cx));
    }
  }

  // Watched terminals that stopped existing leave the list, so a recycled address is never
  // watched by accident. Only after a grace period (machines may still be loading at start).
  prune(st, live) {
    if (live.size === 0) return;
    let changed = false;
    const watch = st.watch.filter((address) => {
      if (live.has(address)) {
        core.absent.delete(address);
        return true;
      }
      const n = (core.absent.get(address) ?? 0) + 1;
      core.absent.set(address, n);
      if (n < PRUNE_AFTER) return true;
      core.absent.delete(address);
      core.limiter.forget(address);
      changed = true;
      return false;
    });
    if (changed) save({ ...load(), watch });
  }

  // We pressed Enter in this blocked state and the agent is still blocked in the very same state.
  // That is what the next dialog of a batch ("2 of 5") looks like. Look again, a bounded number of
  // times, and let attempt() decide: it presses only for a dialog different from the one we pressed.
  maybeFollow(a, stamp, cx) {
    const chain = core.pressed.get(a.address);
    if (!chain || chain.stamp !== stamp || chain.stopped) return;
    if (chain.count >= MAX_PRESSES) {
      if (!chain.capped) {
        chain.capped = true;
        this.note(cx, a, "note", `stopped after ${MAX_PRESSES} presses in one blocked state. Needs a look.`, "warning");
      }
      return;
    }
    const now = Date.now();
    // Never two reads at once (hc can be slow), and never in a hurry.
    if (core.inflight.has(a.address) || now - chain.at < SETTLE_MS || now - chain.polledAt < FOLLOW_MS) return;
    chain.polledAt = now;
    cx.spawn(async (cx) => this.consider(a, cx, chain));
  }

  // Wraps attempt() so that a hang or a thrown error leaves a trace instead of silence.
  async consider(a, cx, prior = null) {
    const started = Date.now();
    core.inflight.set(a.address, { a, at: started });
    try {
      await this.attempt(a, cx, prior);
    } catch (e) {
      this.note(cx, a, "error", `error: ${e?.message ?? e}`, "error");
    } finally {
      core.inflight.delete(a.address);
      core.hung.delete(`${a.address}@${started}`);
    }
  }

  // `prior` is null for the first attempt in a blocked state. For a follow-up it is what we already
  // pressed in this same state (see maybeFollow); a follow-up is quiet unless a person is needed.
  async attempt(a, cx, prior = null) {
    let text;
    try {
      const r = await hc(["read", a.address, "--json"]);
      if (r.code !== 0) throw new Error(r.stderr);
      text = JSON.parse(r.stdout).text;
    } catch {
      return prior ? undefined : this.skip(a, "read-failed", cx); // a follow-up just looks again later
    }

    const verdict = classify(text);
    const fp = fingerprint(text);
    const sum = summarize(text); // for the log only
    if (prior) {
      const next = afterPress(verdict, fp, prior.fp);
      if (next === "wait") return; // same dialog still open, or between dialogs
      if (next === "report") return this.skipOnce(a, verdict.reason, cx, prior, sum);
    } else if (!verdict.ok) {
      return this.skip(a, verdict.reason, cx, sum);
    }

    // Re-check right before acting: it may have been answered, unwatched or switched off.
    const now = agents().find((x) => x.address === a.address);
    const cur = this.current();
    // A newer copy took over (the window was swapped or closed) while we were reading: it decides
    // now. A first attempt we drop here is handed back, so that copy starts a fresh one.
    if (core.owner !== this) {
      if (!prior && core.seen.get(a.address) === String(a.since ?? "?")) core.seen.delete(a.address);
      return;
    }
    if (prior && prior.count >= MAX_PRESSES) return;
    if (!now || now.status !== "blocked" || !wants(cur.mode, cur.watch, a.address)) {
      if (prior) return; // a follow-up that finds the state over has nothing to report
      const why = !now ? "agent is gone" : now.status !== "blocked" ? `status is ${now.status}` : "no longer watched";
      return this.note(cx, a, "note", `not pressed: ${why} at re-check`);
    }
    // A follow-up also stops if the state moved on: scan() then starts a fresh first attempt.
    if (prior && String(now.since ?? "?") !== prior.stamp) return;

    const gate = core.limiter.hit(a.address);
    if (gate !== "ok") {
      if (prior) prior.stopped = true; // at the limit: stop following this state, leave it to a person
      if (gate === "tripped") {
        this.record(cx, a, "paused", "too many accepts in a minute", sum);
        notify({
          title: "Auto-accept paused",
          body: `${labelOf(a)}: 10 accepts in a minute. Needs a look.`,
          level: "error",
          action: { name: "agent.focus", args: { terminal: a.address } },
        });
      } else {
        this.note(cx, a, "note", "not pressed: rate limit (10 per minute)");
      }
      return;
    }

    try {
      const r = await hc(["keys", a.address, "enter"]);
      if (r.code !== 0) throw new Error(r.stderr);
    } catch {
      return this.skipOnce(a, "send-failed", cx, prior, sum);
    }
    const at = Date.now();
    const count = (prior?.count ?? 0) + 1;
    core.pressed.set(a.address, { stamp: String(a.since ?? "?"), at, polledAt: at, fp, count, said: prior?.said ?? new Set(), capped: false, stopped: false });
    this.record(cx, a, "accepted", count > 1 ? `#${count} in this blocked state` : undefined, sum);
    const what = describe(sum);
    notify({
      title: "Auto-accepted",
      body: `${labelOf(a)}${count > 1 ? ` (#${count})` : ""}${what ? `\n${what.length > 200 ? `${what.slice(0, 199)}…` : what}` : ""}`,
      level: "success",
      timeout: 4000,
    });
  }

  // A follow-up repeats every few seconds, so it shows each reason once per blocked state.
  skipOnce(a, reason, cx, prior, sum) {
    if (prior) {
      if (prior.said.has(reason)) return;
      prior.said.add(reason);
    }
    this.skip(a, reason, cx, sum);
  }

  skip(a, reason, cx, sum) {
    const why = REASONS[reason] ?? reason;
    this.record(cx, a, "skipped", why, sum);
    const what = describe(sum);
    notify({
      title: "Auto-accept skipped: needs a look",
      body: `${labelOf(a)}: ${why}${what ? `\n${what.length > 200 ? `${what.slice(0, 199)}…` : what}` : ""}`,
      level: "warning",
      action: { name: "agent.focus", args: { terminal: a.address } },
    });
  }

  // `sum` is what the dialog was about (see summarize); the log shows it under the entry.
  record(cx, a, kind, detail, sum) {
    core.log.unshift({ at: Date.now(), name: labelOf(a), kind, detail, head: sum?.head, more: sum?.detail });
    core.log.length = Math.min(core.log.length, LOG_KEEP);
    core.logRev++;
    try {
      cx.notify();
    } catch {
      // the context of a window that was swapped away: scan() repaints the live one from logRev
    }
  }

  // ---- diagnostics: they only record, they never press anything ------------------------------

  // A log line (the window truncates it) plus a toast with the whole text.
  note(cx, a, kind, text, level = "info") {
    this.record(cx, a, kind, text);
    notify({ title: "Auto-accept note", body: `${labelOf(a)}: ${text}`, level, timeout: 10000 });
  }

  // An attempt that began a while ago and has not finished (e.g. `hc read` that never returns).
  watchdog(cx) {
    const now = Date.now();
    for (const [address, { a, at }] of core.inflight) {
      const key = `${address}@${at}`;
      if (now - at < HANG_MS || core.hung.has(key)) continue;
      core.hung.add(key);
      this.note(cx, a, "hung", `no answer from hc after ${Math.round((now - at) / 1000)}s`);
    }
  }

  // ---- commands (palette / keys.json deliver them through nextCommand) ------------------

  onCommand(command, cx) {
    if (core.owner !== this) return; // an older copy must not act twice
    // AGENTS.md writes `<mod>.<command>`, herdr.d.ts writes `<mod>:<command>`: take the tail of either.
    const name = command.split(/[.:]/).pop();
    if (name === "toggle") this.toggleFocused(cx);
    else if (name === "off" || name === "list") this.setMode(name, cx);
    else if (name === "show") this.goto("panel");
    else if (name === "mini") this.goto("mini");
    else if (name === "hide") this.goto("hidden");
    else if (name === "stop") this.stop(cx);
    // "all" is deliberately not a key command: it is only reachable from the panel, with a confirm.
  }

  // The one way to take the window away completely. Nothing runs without a window, so this also
  // turns the mode Off (saved): reopening the panel then shows Off, not a silent Watchlist.
  stop(cx) {
    this.setMode("off", cx);
    if (this.overlayId) closeOverlay(this.overlayId);
  }

  toggleFocused(cx) {
    const f = focused();
    const address = f?.agent ?? f?.terminal;
    const a = address ? agents().find((x) => x.address === address) : null;
    if (!a) {
      notify({ title: "Auto-accept", body: "The focused terminal is not an agent.", level: "info", timeout: 3000 });
      return;
    }
    this.toggle(a.address, cx);
  }

  toggle(address, cx) {
    const st = load();
    const on = st.watch.includes(address);
    const watch = on ? st.watch.filter((x) => x !== address) : [...st.watch, address];
    core.absent.delete(address);
    // Watching something while Off would silently do nothing; switch to the list instead.
    save({ mode: !on && st.mode === "off" ? "list" : st.mode, watch });
    cx.notify();
  }

  // "all" lives in memory only (core.allOn); off/list are the only modes that are saved.
  setMode(mode, cx) {
    core.armedAt = 0;
    core.allOn = mode === "all";
    if (mode !== "all") save({ ...load(), mode });
    cx.notify();
  }

  // "All" takes a second click, so a stray press cannot switch it on.
  clickAll(cx) {
    if (core.allOn) return;
    // Second click: inside ARM_MS, and not a duplicate event of the first click.
    const waited = Date.now() - core.armedAt;
    if (core.armedAt && waited >= CONFIRM_MIN_MS && waited < ARM_MS) return this.setMode("all", cx);
    core.armedAt = Date.now();
    cx.notify();
  }

  // ---- UI --------------------------------------------------------------------------------

  // A small header button. It changes the display only.
  headerButton(t, id, label, onClick) {
    return press(
      div()
        .id(id)
        .px(8)
        .py(2)
        .rounded(4)
        .cursor_pointer()
        .text_size(12)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click(() => onClick())
        .child(label),
    );
  }

  modeButton(t, st, mode, text, onClick) {
    const on = st.mode === mode;
    return press(
      h_flex()
        .id(`aa-mode-${mode}`)
        .flex_1()
        .py(5)
        .justify_center()
        .items_center()
        .rounded(4)
        .cursor_pointer()
        .text_size(12)
        .bg(on ? t.solid : t.raised)
        .text_color(on ? t.solid_foreground : t.muted)
        .hover((s) => s.bg(on ? t.solid : t.hover))
        .on_click((_e, cx) => onClick(cx))
        .child(text),
    );
  }

  // Off / Watchlist / All: the function's own switch. The same in the panel and the mini window.
  modeRow(t, st, mini) {
    const armed = core.armedAt && Date.now() - core.armedAt < ARM_MS;
    return h_flex()
      .gap(4)
      .child(this.modeButton(t, st, "off", "Off", (cx) => this.setMode("off", cx)))
      .child(this.modeButton(t, st, "list", mini ? "Watch" : "Watchlist", (cx) => this.setMode("list", cx)))
      .child(this.modeButton(t, st, "all", armed ? (mini ? "Again: ALL" : "Click again: ALL") : "All", (cx) => this.clickAll(cx)));
  }

  // The newest entries. The panel gives each two lines (what happened, then what the dialog was
  // about); the mini window one.
  logRows(t, count, twoLines) {
    const rows = core.log.slice(0, count).map((e) => {
      const color = e.kind === "accepted" ? t.done : t.blocked;
      const what = [e.head, e.more].filter(Boolean).join(" · ");
      if (!twoLines) {
        const head = e.kind === "accepted" ? e.name : `${e.kind} ${e.name}`;
        return div().truncate().text_size(11).text_color(color).child(`${clock(e.at)} ${head}${what ? `: ${what}` : e.detail ? `: ${e.detail}` : ""}`);
      }
      return v_flex()
        .gap(1)
        .child(div().truncate().text_size(11).text_color(color).child(`${clock(e.at)} ${e.kind} ${e.name}${e.detail ? `: ${e.detail}` : ""}`))
        .when(what !== "", (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(what)));
    });
    return v_flex().gap(twoLines ? 4 : 2).children(rows);
  }

  render(cx) {
    measure(); // every display renders, so the size is known when "–" or "×" is pressed
    if (!this.panel || this.display === "hidden") return div(); // the launcher and the hidden window draw nothing
    const t = theme();
    const st = this.current();
    const list = agents();
    const watching = list.filter((a) => wants(st.mode, st.watch, a.address)).length;
    return this.display === "mini" ? this.renderMini(t, st, list, watching) : this.renderPanel(t, st, list, watching);
  }

  renderPanel(t, st, list, watching) {
    const status =
      st.mode === "off"
        ? "Off: nothing is accepted"
        : st.mode === "all"
          ? `ALL agents (${watching}) until the app restarts`
          : `Watching ${watching} of ${list.length} agents`;

    return v_flex()
      .id("aa-root")
      .w_full()
      .bg(t.popover)
      .p(10)
      .gap(8)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(
            v_flex()
              .child(div().font_semibold().text_size(13).text_color(t.foreground).child("Auto-accept"))
              .child(div().text_size(11).text_color(st.mode === "all" ? t.blocked : t.muted).child(status)),
          )
          .child(
            h_flex()
              .items_center()
              .child(this.headerButton(t, "aa-mini", "–", () => this.goto("mini")))
              .child(this.headerButton(t, "aa-hide", "×", () => this.goto("hidden"))),
          ),
      )
      .child(this.modeRow(t, st, false))
      .child(
        v_flex()
          .gap(2)
          .children(
            list.length === 0
              ? [div().text_size(12).text_color(t.dim).child("No agents running")]
              : list.map((a) => {
                  const on = wants(st.mode, st.watch, a.address);
                  return press(
                    h_flex()
                      .id(`aa-agent-${a.address}`)
                      .items_center()
                      .gap(8)
                      .px(6)
                      .py(4)
                      .rounded(4)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => {
                        if (!core.allOn) this.toggle(a.address, cx);
                      })
                      .child(div().size(8).rounded(4).flex_none().bg(t[a.status] ?? t.idle))
                      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(labelOf(a)))
                      .child(
                        div()
                          .flex_none()
                          .text_size(11)
                          .text_color(on && st.mode !== "off" ? t.accent : t.dim)
                          .child(st.mode === "all" ? "auto" : on ? "watching" : "click to watch"),
                      ),
                  );
                }),
          ),
      )
      .when(core.log.length > 0, (el) =>
        el.child(
          v_flex()
            .gap(4)
            .pt(4)
            .child(div().text_size(10).text_color(t.dim).child("Recent"))
            .child(this.logRows(t, LOG_PANEL, true)),
        ),
      )
      .child(div().text_size(11).text_color(t.dim).child("The mode above is the on/off switch. – minimizes, × hides: it keeps running either way."));
  }

  renderMini(t, st, list, watching) {
    const short = st.mode === "off" ? "Off" : st.mode === "all" ? `ALL (${watching})` : `Watching ${watching}/${list.length}`;
    return v_flex()
      .id("aa-root")
      .w_full()
      .bg(t.popover)
      .p(8)
      .gap(6)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().font_semibold().text_size(12).text_color(t.foreground).child("Auto-accept"))
              .child(div().truncate().text_size(11).text_color(st.mode === "all" ? t.blocked : st.mode === "off" ? t.dim : t.accent).child(short)),
          )
          .child(
            h_flex()
              .items_center()
              .flex_none()
              .child(this.headerButton(t, "aa-expand", "Panel", () => this.goto("panel")))
              .child(this.headerButton(t, "aa-hide", "×", () => this.goto("hidden"))),
          ),
      )
      .child(this.modeRow(t, st, true))
      .when(core.log.length > 0, (el) => el.child(this.logRows(t, LOG_MINI, false)));
  }
}

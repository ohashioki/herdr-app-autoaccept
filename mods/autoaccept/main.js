// Auto-accept: press Enter on plain Yes/No approval prompts of agents you opted in to watch.
//
// How it runs. The shipped layouts are read-only, so this mod does not live in a layout.
// It opens ONE small floating window (a "kept" window: it comes back after a restart until
// you close it) and does its work from there. Window open = auto-accept active; close it
// and nothing is ever accepted. Opening it: command palette -> "Auto-accept: open panel".
//
// How it decides (every step must pass, otherwise a person decides):
//   1. the agent reports `blocked` and is on the watchlist (or "All" was confirmed in THIS panel;
//      "All" is never saved: reopening the panel or restarting the app always starts safe),
//   2. `hc read` shows a numbered Yes/No menu (see detect.js),
//   3. it is still blocked right before we act (a person may have answered meanwhile),
//   4. the per-terminal rate limit is not exceeded (see limiter.js),
//   then `hc keys <terminal> enter`.
//
// The mod folder must stay named `autoaccept`: the launcher opens itself by that name.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, closeOverlay, focused, hc, nextCommand, notify, openOverlay, props, setShared, shared, theme } from "herdr";
import { afterPress, classify, fingerprint, REASONS } from "./detect.js";
import { RateLimiter } from "./limiter.js";
import { effectiveMode, forStorage, normalize, wants } from "./state.js";

const MOD = "autoaccept";
const STATE_KEY = "autoaccept"; // shared.json: { mode: "off" | "list", watch: ["t3", ...] }. Never "all".
const SCAN_MS = 1000; // an in-memory read of agents(); hc is only called for a new blocked state
const ARM_MS = 4000; // "All" needs a second click inside this time...
const CONFIRM_MIN_MS = 300; // ...but not a duplicate event of the first click
const PRUNE_AFTER = 15; // scans an address may be missing before it leaves the watchlist
const LOG_MAX = 6;
// A batch of tool calls shows its dialogs one after another while the agent stays `blocked` (the
// `since` of the state does not change). After pressing Enter we keep looking, within these limits.
const MAX_PRESSES = 10; // Enters in ONE blocked state, the first one included
const SETTLE_MS = 1500; // after an Enter, wait this long before looking at the screen again
const FOLLOW_MS = 2000; // while such a state lasts, look at most this often
// Diagnostics only: they record what happened and never press anything.
const HANG_MS = 5000; // an attempt (its `hc read`) that began this long ago and has not finished

// ---- persisted state (default: opt-in list, empty, so installing does nothing) ----------

const load = () => normalize(shared(STATE_KEY)); // a stored "all" comes back as "list"
const save = (state) => setShared(STATE_KEY, forStorage(state)); // "all" can never be written

const labelOf = (a) => `${a.space_name || a.space} / ${a.tab_name || a.tab}`;
const clock = (at) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
// A press that a control handles must not start dragging the window.
const press = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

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
    this.log = [];
    this.seen = new Map(); // terminal -> `since` of the blocked state already handled
    this.absent = new Map(); // watched terminal -> consecutive scans it was not an agent
    // terminal -> what we pressed in its current blocked state:
    // { stamp, at, polledAt, fp (of the dialog pressed), count, said (reasons already shown), capped, stopped }
    this.pressed = new Map();
    this.inflight = new Map(); // terminal -> { a, at }: attempts started and not finished
    this.hung = new Set(); // "terminal@at" of attempts already reported as slow (watchdog)
    this.armedAt = 0;
    this.allOn = false; // session-only: starts off every time this panel opens
    this.limiter = new RateLimiter({ max: 10, windowMs: 60_000 });

    if (checking()) return; // a check must not start watchers or press keys
    // Clean up an "all" an earlier version may have stored, so nothing can resume from it.
    if (shared(STATE_KEY)?.mode === "all") save(load());
    cx.timer.every(SCAN_MS, (cx) => this.scan(cx));
    cx.spawn(async (cx) => {
      for (;;) this.onCommand(String(await nextCommand()), cx);
    });
    this.scan(cx);
  }

  // The palette entry opens this mod as a throwaway overlay; it opens the real window and leaves.
  launch() {
    const { overlay } = props() ?? {};
    openOverlay({ mod: MOD, kind: "window", key: MOD, keep: true, width: 300, props: { role: "panel" } });
    if (overlay) closeOverlay(overlay);
  }

  // ---- watching ------------------------------------------------------------------------

  // Persisted state plus the session-only "All".
  current() {
    const st = load();
    return { mode: effectiveMode(st, this.allOn), watch: st.watch };
  }

  scan(cx) {
    if (this.armedAt && Date.now() - this.armedAt >= ARM_MS) {
      this.armedAt = 0;
      cx.notify();
    }
    const st = this.current();
    const list = agents();
    this.prune(st, new Set(list.map((a) => a.address)));
    this.watchdog(cx);
    if (st.mode === "off") return;

    for (const a of list) {
      if (a.status !== "blocked") {
        this.seen.delete(a.address); // a later blocked state is a new prompt
        this.pressed.delete(a.address);
        continue;
      }
      if (!wants(st.mode, st.watch, a.address)) continue;
      // One first attempt per blocked state. After an Enter, the same state may show a further
      // dialog (a batch of tool calls): maybeFollow() handles that, and never presses the same
      // dialog twice.
      const stamp = String(a.since ?? "?");
      if (this.seen.get(a.address) === stamp) {
        this.maybeFollow(a, stamp, cx);
        continue;
      }
      this.seen.set(a.address, stamp);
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
        this.absent.delete(address);
        return true;
      }
      const n = (this.absent.get(address) ?? 0) + 1;
      this.absent.set(address, n);
      if (n < PRUNE_AFTER) return true;
      this.absent.delete(address);
      this.limiter.forget(address);
      changed = true;
      return false;
    });
    if (changed) save({ ...load(), watch });
  }

  // We pressed Enter in this blocked state and the agent is still blocked in the very same state.
  // That is what the next dialog of a batch ("2 of 5") looks like. Look again, a bounded number of
  // times, and let attempt() decide: it presses only for a dialog different from the one we pressed.
  maybeFollow(a, stamp, cx) {
    const chain = this.pressed.get(a.address);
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
    if (this.inflight.has(a.address) || now - chain.at < SETTLE_MS || now - chain.polledAt < FOLLOW_MS) return;
    chain.polledAt = now;
    cx.spawn(async (cx) => this.consider(a, cx, chain));
  }

  // Wraps attempt() so that a hang or a thrown error leaves a trace instead of silence.
  async consider(a, cx, prior = null) {
    const started = Date.now();
    this.inflight.set(a.address, { a, at: started });
    try {
      await this.attempt(a, cx, prior);
    } catch (e) {
      this.note(cx, a, "error", `error: ${e?.message ?? e}`, "error");
    } finally {
      this.inflight.delete(a.address);
      this.hung.delete(`${a.address}@${started}`);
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
    if (prior) {
      const next = afterPress(verdict, fp, prior.fp);
      if (next === "wait") return; // same dialog still open, or between dialogs
      if (next === "report") return this.skipOnce(a, verdict.reason, cx, prior);
    } else if (!verdict.ok) {
      return this.skip(a, verdict.reason, cx);
    }

    // Re-check right before acting: it may have been answered, unwatched or switched off.
    const now = agents().find((x) => x.address === a.address);
    const cur = this.current();
    if (prior && prior.count >= MAX_PRESSES) return;
    if (!now || now.status !== "blocked" || !wants(cur.mode, cur.watch, a.address)) {
      if (prior) return; // a follow-up that finds the state over has nothing to report
      const why = !now ? "agent is gone" : now.status !== "blocked" ? `status is ${now.status}` : "no longer watched";
      return this.note(cx, a, "note", `not pressed: ${why} at re-check`);
    }
    // A follow-up also stops if the state moved on: scan() then starts a fresh first attempt.
    if (prior && String(now.since ?? "?") !== prior.stamp) return;

    const gate = this.limiter.hit(a.address);
    if (gate !== "ok") {
      if (prior) prior.stopped = true; // at the limit: stop following this state, leave it to a person
      if (gate === "tripped") {
        this.record(cx, a, "paused", "too many accepts in a minute");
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
      return this.skipOnce(a, "send-failed", cx, prior);
    }
    const at = Date.now();
    const count = (prior?.count ?? 0) + 1;
    this.pressed.set(a.address, { stamp: String(a.since ?? "?"), at, polledAt: at, fp, count, said: prior?.said ?? new Set(), capped: false, stopped: false });
    this.record(cx, a, "accepted", count > 1 ? `#${count} in this blocked state` : undefined);
    notify({ title: "Auto-accepted", body: count > 1 ? `${labelOf(a)} (#${count})` : labelOf(a), level: "success", timeout: 3000 });
  }

  // A follow-up repeats every few seconds, so it shows each reason once per blocked state.
  skipOnce(a, reason, cx, prior) {
    if (prior) {
      if (prior.said.has(reason)) return;
      prior.said.add(reason);
    }
    this.skip(a, reason, cx);
  }

  skip(a, reason, cx) {
    const why = REASONS[reason] ?? reason;
    this.record(cx, a, "skipped", why);
    notify({
      title: "Auto-accept skipped: needs a look",
      body: `${labelOf(a)}: ${why}`,
      level: "warning",
      action: { name: "agent.focus", args: { terminal: a.address } },
    });
  }

  record(cx, a, kind, detail) {
    this.log.unshift({ at: Date.now(), name: labelOf(a), kind, detail });
    this.log.length = Math.min(this.log.length, LOG_MAX);
    cx.notify();
  }

  // ---- diagnostics: they only record, they never press anything ------------------------------

  // A log line (the panel truncates it) plus a toast with the whole text.
  note(cx, a, kind, text, level = "info") {
    this.record(cx, a, kind, text);
    notify({ title: "Auto-accept note", body: `${labelOf(a)}: ${text}`, level, timeout: 10000 });
  }

  // An attempt that began a while ago and has not finished (e.g. `hc read` that never returns).
  watchdog(cx) {
    const now = Date.now();
    for (const [address, { a, at }] of this.inflight) {
      const key = `${address}@${at}`;
      if (now - at < HANG_MS || this.hung.has(key)) continue;
      this.hung.add(key);
      this.note(cx, a, "hung", `no answer from hc after ${Math.round((now - at) / 1000)}s`);
    }
  }

  // ---- commands (palette / keys.json deliver them through nextCommand) ------------------

  onCommand(command, cx) {
    // AGENTS.md writes `<mod>.<command>`, herdr.d.ts writes `<mod>:<command>`: take the tail of either.
    const name = command.split(/[.:]/).pop();
    if (name === "toggle") this.toggleFocused(cx);
    else if (name === "off" || name === "list") this.setMode(name, cx);
    // "all" is deliberately not a key command: it is only reachable from the panel, with a confirm.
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
    this.absent.delete(address);
    // Watching something while Off would silently do nothing; switch to the list instead.
    save({ mode: !on && st.mode === "off" ? "list" : st.mode, watch });
    cx.notify();
  }

  // "all" lives in memory only (this.allOn); off/list are the only modes that are saved.
  setMode(mode, cx) {
    this.armedAt = 0;
    this.allOn = mode === "all";
    if (mode !== "all") save({ ...load(), mode });
    cx.notify();
  }

  // ---- UI --------------------------------------------------------------------------------

  modeButton(t, st, mode, text, cx, onClick) {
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

  render(cx) {
    if (!this.panel) return div();

    const t = theme();
    const st = this.current();
    const list = agents();
    const armed = this.armedAt && Date.now() - this.armedAt < ARM_MS;
    const watching = list.filter((a) => wants(st.mode, st.watch, a.address)).length;
    const status =
      st.mode === "off"
        ? "Off: nothing is accepted"
        : st.mode === "all"
          ? `ALL agents (${watching}), this session only`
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
            press(
              div()
                .id("aa-close")
                .px(8)
                .py(2)
                .rounded(4)
                .cursor_pointer()
                .text_color(t.muted)
                .hover((s) => s.bg(t.hover))
                .on_click(() => this.overlayId && closeOverlay(this.overlayId))
                .child("×"),
            ),
          ),
      )
      .child(
        h_flex()
          .gap(4)
          .child(this.modeButton(t, st, "off", "Off", cx, (cx) => this.setMode("off", cx)))
          .child(this.modeButton(t, st, "list", "Watchlist", cx, (cx) => this.setMode("list", cx)))
          .child(
            this.modeButton(t, st, "all", armed ? "Click again: ALL" : "All", cx, (cx) => {
              if (this.allOn) return;
              // Second click: inside ARM_MS, and not a duplicate event of the first click.
              const waited = Date.now() - this.armedAt;
              if (this.armedAt && waited >= CONFIRM_MIN_MS && waited < ARM_MS) return this.setMode("all", cx);
              this.armedAt = Date.now();
              cx.notify();
            }),
          ),
      )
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
                        if (!this.allOn) this.toggle(a.address, cx);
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
      .when(this.log.length > 0, (el) =>
        el.child(
          v_flex()
            .gap(2)
            .pt(6)
            .border_color(t.border)
            .children(
              this.log.slice(0, 5).map((e) =>
                div()
                  .truncate()
                  .text_size(11)
                  .text_color(e.kind === "accepted" ? t.done : t.muted)
                  .child(`${clock(e.at)} ${e.kind} ${e.name}${e.detail ? `: ${e.detail}` : ""}`),
              ),
            ),
        ),
      )
      .child(div().text_size(11).text_color(t.dim).child("Active only while this window is open."));
  }
}

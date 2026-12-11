import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveMode, forStorage, normalize, wants } from "../mods/autoaccept/state.js";

test("a stored 'all' is never read back: it becomes 'list'", () => {
  assert.deepEqual(normalize({ mode: "all", watch: ["t3"] }), { mode: "list", watch: ["t3"] });
});

test("defaults are the safe opt-in: list mode, empty watchlist", () => {
  assert.deepEqual(normalize(undefined), { mode: "list", watch: [] });
  assert.deepEqual(normalize(null), { mode: "list", watch: [] });
  assert.deepEqual(normalize({}), { mode: "list", watch: [] });
  assert.deepEqual(normalize("garbage"), { mode: "list", watch: [] });
});

test("'off' is kept, unknown modes fall back to list", () => {
  assert.equal(normalize({ mode: "off" }).mode, "off");
  assert.equal(normalize({ mode: "yolo" }).mode, "list");
});

test("watch is sanitised: strings only, no duplicates", () => {
  assert.deepEqual(normalize({ watch: ["t1", 5, null, "t1", "vps/t2"] }).watch, ["t1", "vps/t2"]);
  assert.deepEqual(normalize({ watch: "t1" }).watch, []);
});

test("session-only 'all' wins over the persisted mode, and only while it is on", () => {
  const stored = normalize({ mode: "off", watch: [] });
  assert.equal(effectiveMode(stored, true), "all");
  assert.equal(effectiveMode(stored, false), "off");
});

test("forStorage never writes 'all'", () => {
  assert.equal(forStorage({ mode: "all", watch: ["t1"] }).mode, "list");
  assert.equal(forStorage({ mode: "off", watch: [] }).mode, "off");
  assert.deepEqual(forStorage({ mode: "all", watch: ["t1", "t1"] }), { mode: "list", watch: ["t1"] });
});

test("wants: off accepts nothing, list only watched, all everything", () => {
  assert.equal(wants("off", ["t1"], "t1"), false);
  assert.equal(wants("list", ["t1"], "t1"), true);
  assert.equal(wants("list", ["t1"], "t2"), false);
  assert.equal(wants("list", [], "t1"), false);
  assert.equal(wants("all", [], "t9"), true);
});

test("a full cycle: all is clicked, 'restart' re-reads storage, everything is back to opt-in", () => {
  let stored = { mode: "list", watch: [] };
  let allOn = true; // person confirmed "All" in this session
  stored = forStorage({ ...stored, mode: effectiveMode(stored, allOn) }); // anything that persists
  allOn = false; // panel reopened / app restarted: memory is gone
  const st = normalize(stored);
  assert.equal(effectiveMode(st, allOn), "list");
  assert.equal(wants(effectiveMode(st, allOn), st.watch, "t1"), false);
});

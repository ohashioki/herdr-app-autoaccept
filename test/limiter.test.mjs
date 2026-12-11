import { test } from "node:test";
import assert from "node:assert/strict";
import { RateLimiter } from "../mods/autoaccept/limiter.js";

const clock = (start = 0) => {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
};

test("allows up to max inside the window, reports the first refusal once", () => {
  const c = clock();
  const l = new RateLimiter({ max: 3, windowMs: 1000, now: c.now });
  assert.deepEqual([l.hit("t1"), l.hit("t1"), l.hit("t1")], ["ok", "ok", "ok"]);
  assert.equal(l.hit("t1"), "tripped");
  assert.equal(l.hit("t1"), "blocked");
  assert.equal(l.hit("t1"), "blocked");
});

test("keys are independent", () => {
  const c = clock();
  const l = new RateLimiter({ max: 1, windowMs: 1000, now: c.now });
  assert.equal(l.hit("t1"), "ok");
  assert.equal(l.hit("t1"), "tripped");
  assert.equal(l.hit("t2"), "ok");
});

test("recovers once the window slides past, and can trip (and report) again", () => {
  const c = clock();
  const l = new RateLimiter({ max: 2, windowMs: 1000, now: c.now });
  l.hit("t1");
  l.hit("t1");
  assert.equal(l.hit("t1"), "tripped");
  c.advance(1001);
  assert.equal(l.hit("t1"), "ok");
  l.hit("t1");
  assert.equal(l.hit("t1"), "tripped");
});

test("forget clears a key", () => {
  const c = clock();
  const l = new RateLimiter({ max: 1, windowMs: 1000, now: c.now });
  l.hit("t1");
  l.forget("t1");
  assert.equal(l.hit("t1"), "ok");
});

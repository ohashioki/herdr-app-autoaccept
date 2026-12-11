// Sliding-window rate limiter, pure so it can be tested with an injected clock.
//
// Why it exists: auto-accept presses Enter on its own. If a prompt keeps coming back
// (an agent stuck in a loop, a prompt Enter does not resolve) nobody is watching, so
// after `max` accepts inside `windowMs` for one terminal we stop and tell the person once.

export class RateLimiter {
  /**
   * @param {{ max?: number, windowMs?: number, now?: () => number }} [opts]
   */
  constructor({ max = 10, windowMs = 60_000, now = Date.now } = {}) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map(); // key -> timestamps inside the window
    this.tripped = new Set(); // keys already reported as over the limit
  }

  /**
   * Records an accept for `key` if allowed.
   * @returns {"ok" | "tripped" | "blocked"} "tripped" is the first refusal (report it),
   *   "blocked" is every further refusal until the window clears.
   */
  hit(key) {
    const t = this.now();
    const live = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (live.length >= this.max) {
      this.hits.set(key, live);
      if (this.tripped.has(key)) return "blocked";
      this.tripped.add(key);
      return "tripped";
    }
    live.push(t);
    this.hits.set(key, live);
    this.tripped.delete(key);
    return "ok";
  }

  forget(key) {
    this.hits.delete(key);
    this.tripped.delete(key);
  }
}
